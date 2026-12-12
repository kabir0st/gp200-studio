import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  flagsFor,
  measureLoudness,
  planMatching,
  type MatchPlan,
  type MatchRow,
  type MeasurementFlag,
  type TargetMode,
} from '@/core/loudness';
import type { SlotWrite } from '@/core/patchBackup';
import type { GP200Preset } from '@/core/types';
import { SysExCodec } from '@/core/SysExCodec';

export const MAX_MATCH_SLOTS = 64;
export const LISTEN_CHOICES = [6, 8, 12] as const;

export interface RecordedTake {
  samples: Float32Array;
  sampleRate: number;
}

/** What the loudness run needs from the audio side. See audio/loudness-capture. */
export interface LoudnessCapture {
  /** Open the GP-200's own audio input. Rejects with a plain-English reason. */
  start: () => Promise<{ label: string }>;
  /** Record exactly this many seconds. Rejects with an AbortError when aborted. */
  record: (seconds: number, signal: AbortSignal) => Promise<RecordedTake>;
  /** Live input level, 0..1. */
  getLevel: () => number;
  /** Release the input and everything built on it. */
  stop: () => void;
}

/** What a run of writes reported (the sheet's onWriteSlots may resolve to it). */
export interface WriteReport {
  complete: boolean;
  message: string;
}

export type LoudnessPhase = 'setup' | 'measuring' | 'planned' | 'applying' | 'done';
export type StepStage = 'settling' | 'get-ready' | 'recording';

export interface MeasuredSlot {
  slot: number;
  /** pending: not heard yet. measured: has a loudness (or flags saying why not). */
  state: 'pending' | 'measured' | 'skipped' | 'failed';
  name: string;
  volume: number;
  loudness: number | null;
  flags: MeasurementFlag[];
  peakDb: number;
  gatedSeconds: number;
  error: string | null;
}

export interface CurrentStep {
  slot: number;
  name: string | null;
  stage: StepStage;
  /** whole seconds left in the count-in or the recording */
  secondsLeft: number;
  /** 1-based position in this run */
  index: number;
  total: number;
}

export interface VerifyRow {
  slot: number;
  name: string;
  before: number | null;
  after: number | null;
  target: number | null;
  /** after minus target, in dB */
  residual: number | null;
  newVolume: number;
}

export interface LoudnessTiming {
  /** after selecting a patch, before reading it */
  settleMs: number;
  countInMs: number;
}

export const DEFAULT_TIMING: LoudnessTiming = { settleMs: 800, countInMs: 2000 };

export interface UseLoudnessMatchOptions {
  slots: number[];
  connected: boolean;
  activate: (slot: number) => Promise<void>;
  readPatch: (slot: number) => Promise<GP200Preset>;
  currentSlot: number | null;
  writeSlots: (writes: SlotWrite[], backup: boolean) => Promise<WriteReport | void>;
  capture: LoudnessCapture;
  timing?: Partial<LoudnessTiming>;
  /** Replaceable for tests. */
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface LoudnessMatchApi {
  phase: LoudnessPhase;
  slotList: number[];
  refusal: string | null;
  listenSeconds: number;
  setListenSeconds: (seconds: number) => void;
  audioLabel: string | null;
  audioBusy: boolean;
  audioError: string | null;
  connectAudio: () => Promise<boolean>;
  getLevel: () => number;
  step: CurrentStep | null;
  rows: MeasuredSlot[];
  error: string | null;
  start: () => void;
  cancel: () => void;
  skip: (slot: number) => void;
  redo: (slot: number) => void;
  mode: TargetMode;
  setMode: (mode: TargetMode) => void;
  plan: MatchPlan | null;
  apply: (backup: boolean) => Promise<void>;
  /** Patches left alone because they were edited after being measured. */
  changedSince: number[];
  outcome: WriteReport | null;
  verify: () => void;
  canVerify: boolean;
  verifying: boolean;
  verifyRows: VerifyRow[];
  /** Release the audio input. Call when the dialog closes. */
  release: () => void;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function abortError(): Error {
  const err = new Error('Stopped');
  err.name = 'AbortError';
  return err;
}

function defaultWait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

const label = (slot: number) => SysExCodec.slotToLabel(slot);

function blank(slot: number): MeasuredSlot {
  return {
    slot, state: 'pending', name: '', volume: 0, loudness: null, flags: [],
    peakDb: -Infinity, gatedSeconds: 0, error: null,
  };
}

type RunKind = 'measure' | 'redo' | 'verify';

/** The state machine behind the "Match loudness" dialog. Nothing is written
 *  while measuring: the only things sent to the pedal are program changes. */
export function useLoudnessMatch(options: UseLoudnessMatchOptions): LoudnessMatchApi {
  const { slots, connected } = options;
  const timing = { ...DEFAULT_TIMING, ...options.timing };
  const wait = options.wait ?? defaultWait;

  const slotList = useMemo(() => [...new Set(slots)].sort((a, b) => a - b), [slots]);

  const [phase, setPhase] = useState<LoudnessPhase>('setup');
  const [listenSeconds, setListenSeconds] = useState<number>(8);
  const [audioLabel, setAudioLabel] = useState<string | null>(null);
  const [audioBusy, setAudioBusy] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [step, setStep] = useState<CurrentStep | null>(null);
  const [results, setResults] = useState<Map<number, MeasuredSlot>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<TargetMode>({ kind: 'median' });
  const [changedSince, setChangedSince] = useState<number[]>([]);
  const [outcome, setOutcome] = useState<WriteReport | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [afterResults, setAfterResults] = useState<Map<number, MeasuredSlot>>(new Map());
  const [appliedPlan, setAppliedPlan] = useState<{ target: number | null; rows: MatchRow[] } | null>(null);

  // Latest values for callbacks that outlive a render.
  const live = useRef({ ...options, timing, wait, listenSeconds });
  live.current = { ...options, timing, wait, listenSeconds };
  const resultsRef = useRef(results);
  resultsRef.current = results;

  const runRef = useRef<AbortController | null>(null);
  const patchRef = useRef<AbortController | null>(null);
  const patchAction = useRef<'skip' | 'redo' | null>(null);
  const queueRef = useRef<number[]>([]);
  const applyingRef = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      runRef.current?.abort();
      applyingRef.current?.abort();
      live.current.capture.stop();
    };
  }, []);

  const refusal = useMemo(() => {
    if (slotList.length < 2) return 'Pick at least 2 patches to match.';
    if (slotList.length > MAX_MATCH_SLOTS) {
      return `Match up to ${MAX_MATCH_SLOTS} patches at a time. You picked ${slotList.length}.`;
    }
    if (!connected) return 'Connect the pedal first.';
    return null;
  }, [slotList, connected]);

  const connectAudio = useCallback(async (): Promise<boolean> => {
    setAudioBusy(true);
    setAudioError(null);
    try {
      const { label: deviceLabel } = await live.current.capture.start();
      if (mounted.current) setAudioLabel(deviceLabel);
      return true;
    } catch (err) {
      if (mounted.current) {
        setAudioLabel(null);
        setAudioError(errorText(err));
      }
      return false;
    } finally {
      if (mounted.current) setAudioBusy(false);
    }
  }, []);

  const release = useCallback(() => {
    runRef.current?.abort();
    live.current.capture.stop();
    setAudioLabel(null);
  }, []);

  const getLevel = useCallback(() => live.current.capture.getLevel(), []);

  /** Select one patch, let it settle, read it, count in, record, measure. */
  const measureOne = useCallback(async (
    slot: number,
    index: number,
    total: number,
    signal: AbortSignal,
  ): Promise<MeasuredSlot> => {
    const { activate: select, readPatch: read, capture: cap, timing: t, wait: pause } = live.current;
    const seconds = live.current.listenSeconds;
    const show = (stage: StepStage, secondsLeft: number, name: string | null) => {
      if (mounted.current) setStep({ slot, name, stage, secondsLeft, index, total });
    };
    show('settling', 0, null);
    await select(slot);
    await pause(t.settleMs, signal);
    const preset = await read(slot);
    if (signal.aborted) throw abortError();
    const name = preset.patchName;

    for (let left = t.countInMs; left > 0;) {
      show('get-ready', Math.ceil(left / 1000), name);
      const slice = Math.min(250, left);
      await pause(slice, signal);
      left -= slice;
    }

    show('recording', seconds, name);
    const startedAt = Date.now();
    const ticker = setInterval(() => {
      const gone = (Date.now() - startedAt) / 1000;
      show('recording', Math.max(0, Math.ceil(seconds - gone)), name);
    }, 250);
    let take: RecordedTake;
    try {
      take = await cap.record(seconds, signal);
    } finally {
      clearInterval(ticker);
    }
    if (signal.aborted) throw abortError();

    const result = measureLoudness([take.samples], take.sampleRate);
    return {
      slot,
      state: 'measured',
      name,
      volume: preset.patchVolume,
      loudness: result.integrated,
      flags: flagsFor(result),
      peakDb: result.samplePeakDb,
      gatedSeconds: result.gatedSeconds,
      error: null,
    };
  }, []);

  /** Work through a list of slots. The pedal goes back to where it was at the end. */
  const runQueue = useCallback(async (kind: RunKind, wanted: number[]): Promise<void> => {
    if (runRef.current) return;
    const run = new AbortController();
    runRef.current = run;
    queueRef.current = [...wanted];
    const startSlot = live.current.currentSlot;
    const total = wanted.length;
    let doneCount = 0;
    setError(null);
    if (kind !== 'verify') setPhase('measuring');
    else setVerifying(true);

    const store = (r: MeasuredSlot) => {
      if (!mounted.current) return;
      if (kind === 'verify') setAfterResults((prev) => new Map(prev).set(r.slot, r));
      else setResults((prev) => new Map(prev).set(r.slot, r));
    };

    try {
      while (queueRef.current.length > 0 && !run.signal.aborted) {
        const slot = queueRef.current.shift()!;
        const patch = new AbortController();
        patchRef.current = patch;
        patchAction.current = null;
        const onRunAbort = () => patch.abort();
        run.signal.addEventListener('abort', onRunAbort, { once: true });
        try {
          store(await measureOne(slot, doneCount + 1, Math.max(total, doneCount + 1 + queueRef.current.length), patch.signal));
          doneCount++;
        } catch (err) {
          if (run.signal.aborted) break;
          if (isAbort(err) && patchAction.current === 'redo') {
            queueRef.current.unshift(slot);
          } else if (isAbort(err) && patchAction.current === 'skip') {
            store({ ...(resultsRef.current.get(slot) ?? blank(slot)), slot, state: 'skipped', error: null });
            doneCount++;
          } else {
            store({
              ...(resultsRef.current.get(slot) ?? blank(slot)),
              slot, state: 'failed', error: `${label(slot)}: ${errorText(err)}`,
            });
            doneCount++;
          }
        } finally {
          run.signal.removeEventListener('abort', onRunAbort);
          patchRef.current = null;
        }
      }
    } finally {
      const cancelled = run.signal.aborted;
      runRef.current = null;
      queueRef.current = [];
      if (startSlot !== null) {
        try {
          await live.current.activate(startSlot);
        } catch {
          // The pedal stays on the last patch measured; nothing was changed.
        }
      }
      if (mounted.current) {
        setStep(null);
        setVerifying(false);
        if (kind === 'verify') {
          // stays on the result screen
        } else if (cancelled) {
          if (kind === 'measure') {
            setResults(new Map());
            setPhase('setup');
          } else {
            setPhase('planned');
          }
        } else {
          setPhase('planned');
        }
      }
    }
  }, [measureOne]);

  const start = useCallback(() => {
    if (refusal || runRef.current) return;
    if (!audioLabel) {
      setAudioError('Connect the GP-200 audio first.');
      return;
    }
    setResults(new Map(slotList.map((slot) => [slot, blank(slot)])));
    setAfterResults(new Map());
    setOutcome(null);
    setChangedSince([]);
    setAppliedPlan(null);
    void runQueue('measure', slotList);
  }, [refusal, audioLabel, slotList, runQueue]);

  const cancel = useCallback(() => {
    runRef.current?.abort();
    applyingRef.current?.abort();
  }, []);

  const skip = useCallback((slot: number) => {
    if (verifying) return;
    const queue = queueRef.current;
    const at = queue.indexOf(slot);
    if (at >= 0) {
      queue.splice(at, 1);
      setResults((prev) => new Map(prev).set(slot, { ...(prev.get(slot) ?? blank(slot)), slot, state: 'skipped' }));
      return;
    }
    if (patchRef.current && step?.slot === slot) {
      patchAction.current = 'skip';
      patchRef.current.abort();
    }
  }, [step, verifying]);

  const redo = useCallback((slot: number) => {
    if (verifying) return;
    if (runRef.current) {
      if (step?.slot === slot && patchRef.current) {
        patchAction.current = 'redo';
        patchRef.current.abort();
      } else if (!queueRef.current.includes(slot)) {
        queueRef.current.push(slot);
        setResults((prev) => new Map(prev).set(slot, { ...(prev.get(slot) ?? blank(slot)), slot, state: 'pending' }));
      }
      return;
    }
    if (phase === 'planned') void runQueue('redo', [slot]);
  }, [phase, runQueue, step, verifying]);

  const rows = useMemo(
    () => slotList.map((slot) => results.get(slot) ?? blank(slot)),
    [slotList, results],
  );

  const plan = useMemo<MatchPlan | null>(() => {
    if (phase !== 'planned' && phase !== 'done' && phase !== 'applying') return null;
    const measured = rows.filter((r) => r.state === 'measured');
    return planMatching(
      measured.map((r) => ({
        slot: r.slot, name: r.name, volume: r.volume, loudness: r.loudness, flags: r.flags, peakDb: r.peakDb,
      })),
      mode,
    );
  }, [phase, rows, mode]);

  const apply = useCallback(async (backup: boolean): Promise<void> => {
    if (!plan || phase !== 'planned') return;
    const frozen = { target: plan.target, rows: plan.rows };
    const control = new AbortController();
    applyingRef.current = control;
    setPhase('applying');
    setOutcome(null);
    setError(null);
    const { readPatch: read, writeSlots: write } = live.current;
    const writes: SlotWrite[] = [];
    const moved: number[] = [];
    let cancelled = false;
    try {
      for (const row of plan.rows) {
        if (row.status !== 'change') continue;
        if (control.signal.aborted) {
          cancelled = true;
          break;
        }
        let preset: GP200Preset;
        try {
          preset = await read(row.slot);
        } catch (err) {
          setOutcome({ complete: false, message: `Nothing was written: couldn't read ${label(row.slot)} (${errorText(err)}).` });
          setPhase('done');
          return;
        }
        if (preset.patchName !== row.name || preset.patchVolume !== row.volume) {
          moved.push(row.slot);
          continue;
        }
        writes.push({ slot: row.slot, preset: { ...preset, patchVolume: row.newVolume } });
      }
      setChangedSince(moved);
      const movedText = moved.length > 0
        ? ` ${moved.map(label).join(', ')} changed since measuring, so ${moved.length === 1 ? 'it was' : 'they were'} left alone.`
        : '';
      if (cancelled) {
        setOutcome({ complete: false, message: `Stopped before anything was written.${movedText}` });
      } else if (writes.length === 0) {
        setOutcome({ complete: moved.length === 0, message: `Nothing to write.${movedText}` });
      } else {
        try {
          const report = await write(writes, backup);
          const base = report ? report.message : `${writes.length === 1 ? '1 patch' : `${writes.length} patches`} written.`;
          setOutcome({ complete: (report ? report.complete : true) && moved.length === 0, message: `${base}${movedText}` });
          setAppliedPlan({
            target: frozen.target,
            rows: frozen.rows.filter((r) => writes.some((w) => w.slot === r.slot)),
          });
        } catch (err) {
          setOutcome({ complete: false, message: `Nothing was written: ${errorText(err)}.${movedText}` });
        }
      }
      setPhase('done');
    } finally {
      applyingRef.current = null;
    }
  }, [plan, phase]);

  const verify = useCallback(() => {
    if (!appliedPlan || runRef.current || phase !== 'done') return;
    setAfterResults(new Map());
    void runQueue('verify', appliedPlan.rows.map((r) => r.slot));
  }, [appliedPlan, phase, runQueue]);

  const verifyRows = useMemo<VerifyRow[]>(() => {
    if (!appliedPlan) return [];
    return appliedPlan.rows.flatMap((row) => {
      const after = afterResults.get(row.slot);
      if (!after || after.state !== 'measured') return [];
      const value = after.loudness;
      return [{
        slot: row.slot,
        name: row.name,
        before: row.loudness,
        after: value,
        target: appliedPlan.target,
        residual: value !== null && appliedPlan.target !== null ? value - appliedPlan.target : null,
        newVolume: row.newVolume,
      }];
    });
  }, [appliedPlan, afterResults]);

  return {
    phase, slotList, refusal, listenSeconds, setListenSeconds,
    audioLabel, audioBusy, audioError, connectAudio, getLevel,
    step, rows, error, start, cancel, skip, redo,
    mode, setMode, plan, apply, changedSince, outcome,
    verify, canVerify: appliedPlan !== null && appliedPlan.rows.length > 0, verifying, verifyRows, release,
  };
}
