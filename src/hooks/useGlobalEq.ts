// The pedal's Global EQ: read it, change one value at a time, and believe a change only after a fresh
// read of the pedal shows it. Nothing is written unless the caller asked for it.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { SysExCodec, type DeviceStateDump } from '@/core/SysExCodec';
import {
  EDITABLE_EQ_INDEXES,
  GLOBAL_EQ_FLOAT_COUNT,
  clampEqValue,
  diffGlobalEq,
  eqSpecOf,
  eqValueName,
  parseGlobalEq,
  type EqChange,
  type GlobalEqState,
} from '@/core/globalEq';

export type GlobalEqStatus = 'idle' | 'reading' | 'writing' | 'confirmed' | 'differs' | 'error';

export interface UseGlobalEqReturn {
  /** What the pedal holds, as last read or written. null until read. */
  state: GlobalEqState | null;
  /** The values from before this app changed anything this connection (first read, or the values just before the first write); null until read. */
  before: GlobalEqState | null;
  status: GlobalEqStatus;
  /** Plain-English line for the user. */
  message: string;
  /** Edits made and not yet confirmed by a read-back. */
  pending: boolean;
  /** Read the Global EQ from the pedal now (fresh state dump, retry once). Resolves, never throws. */
  read: () => Promise<void>;
  /** Set one float (clamped, rounded to a float32). Throttled while dragging, then read back and compared. */
  setValue: (index: number, value: number) => void;
  setMaster: (on: boolean) => void;
  /** Write back every editable value that differs from `before` (and the master), then read back and confirm. */
  restore: () => Promise<void>;
  /** There are differences between state and before. */
  canRestore: boolean;
}

// ── what survives a reload ─────────────────────────────────────────────────

const BEFORE_KEY = 'gp200:globalEqBefore';

export interface SavedEqBefore {
  savedAt: string;
  values: number[];
  masterOn: boolean | null;
}

export function loadSavedEqBefore(): SavedEqBefore | null {
  try {
    const raw = localStorage.getItem(BEFORE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedEqBefore>;
    if (!Array.isArray(parsed.values) || parsed.values.length !== GLOBAL_EQ_FLOAT_COUNT) return null;
    if (!parsed.values.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
    const masterOn = typeof parsed.masterOn === 'boolean' ? parsed.masterOn : null;
    return { savedAt: String(parsed.savedAt ?? ''), values: parsed.values, masterOn };
  } catch {
    return null;
  }
}

export function clearSavedEqBefore(): void {
  try {
    localStorage.removeItem(BEFORE_KEY);
  } catch {
    // storage unavailable: nothing to clear
  }
}

/** Keeps the oldest copy: the point is the values from before this app first changed anything. */
function saveEqBefore(state: GlobalEqState): void {
  try {
    if (loadSavedEqBefore()) return;
    const saved: SavedEqBefore = { savedAt: new Date().toISOString(), values: state.values, masterOn: state.masterOn };
    localStorage.setItem(BEFORE_KEY, JSON.stringify(saved));
  } catch {
    // storage unavailable or full: the in-memory copy still works
  }
}

// ── the hook ───────────────────────────────────────────────────────────────

const WRITE_GAP_MS = 60;
const QUIET_MS = 500;
const RESTORE_GAP_MS = 40;
const READ_ATTEMPTS = 2;
const READ_TIMEOUT_MS = 3000;
const READ_GAP_MS = 20;
const SUPPRESS_MS = 1000;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface MidiIn { name: string | null; onmidimessage: ((event: { data: unknown }) => void) | null }
interface MidiOut { send: (data: Uint8Array | number[]) => void }

export interface UseGlobalEqParams {
  /** The connect-time (and later) state dump; null while disconnected. */
  deviceState: DeviceStateDump | null;
  inputRef: MutableRefObject<MidiIn | null>;
  outputRef: MutableRefObject<MidiOut | null>;
  onMidiMessage: (event: { data: unknown }) => void;
  collectChunks: (
    input: MidiIn, cmd: number, sub: number, expectedCount: number, timeoutMs: number,
    baseHandler: (event: { data: unknown }) => void,
  ) => Promise<Uint8Array[]>;
  pauseNameLoading: () => Promise<void>;
  suppressFxFor: (ms: number) => void;
  patchWritesRef: MutableRefObject<number>;
  fsBusyRef: MutableRefObject<boolean>;
  irBusyRef: MutableRefObject<boolean>;
  setDeviceState: (dump: DeviceStateDump) => void;
  /** useMidiDevice calls this with a Global EQ frame from the pedal (echo of a write, or a knob turned on the pedal). */
  frameRef: MutableRefObject<((index: number, value: number) => void) | null>;
}

type Key = number | 'master';

function cloneState(s: GlobalEqState): GlobalEqState {
  return { values: [...s.values], masterOn: s.masterOn };
}

function describeNames(changes: EqChange[]): string {
  const names = changes.map((c) => eqValueName(c.index));
  const shown = names.slice(0, 3).join(', ');
  return names.length > 3 ? `${shown} and ${names.length - 3} more` : shown;
}

export function useGlobalEq(params: UseGlobalEqParams): UseGlobalEqReturn {
  // Everything the callbacks need is read through a ref, so they stay stable and never see old values.
  const p = useRef(params);
  p.current = params;

  const [state, setStateRaw] = useState<GlobalEqState | null>(null);
  const [before, setBeforeRaw] = useState<GlobalEqState | null>(null);
  const [status, setStatus] = useState<GlobalEqStatus>('idle');
  const [message, setMessage] = useState('');
  const [pending, setPendingRaw] = useState(false);

  const stateRef = useRef<GlobalEqState | null>(null);
  const beforeRef = useRef<GlobalEqState | null>(null);
  /** The last values the pedal itself reported. */
  const confirmedRef = useRef<GlobalEqState | null>(null);
  const pendingRef = useRef(false);
  const dirtyRef = useRef(new Map<Key, number>());
  const touchedRef = useRef(new Set<Key>());
  const editSeqRef = useRef(0);
  const throttleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const quietRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const verifyingRef = useRef(false);
  const readingRef = useRef(false);
  const holdingRef = useRef(false);
  const generationRef = useRef(0);

  const setState = useCallback((next: GlobalEqState | null) => {
    stateRef.current = next;
    setStateRaw(next);
  }, []);
  const setPending = useCallback((next: boolean) => {
    pendingRef.current = next;
    setPendingRaw(next);
  }, []);
  const setBefore = useCallback((next: GlobalEqState | null) => {
    beforeRef.current = next;
    setBeforeRaw(next);
    if (next) saveEqBefore(next);
  }, []);
  const report = useCallback((next: GlobalEqStatus, text: string) => {
    setStatus(next);
    setMessage(text);
  }, []);

  const clearTimers = useCallback(() => {
    if (throttleRef.current) clearTimeout(throttleRef.current);
    if (quietRef.current) clearTimeout(quietRef.current);
    throttleRef.current = null;
    quietRef.current = null;
  }, []);

  /** Why nothing may be written or read now, or null. */
  const refusal = useCallback((): string | null => {
    const q = p.current;
    if (!q.inputRef.current || !q.outputRef.current) return 'The pedal is not connected.';
    if (q.patchWritesRef.current > 0) return 'A patch is being written to the pedal. Try again once it has finished.';
    if (q.fsBusyRef.current && !holdingRef.current) return 'A footswitch change is in progress. Try again once it has finished.';
    if (q.irBusyRef.current) return 'A User IR is being read or loaded. Try again once it has finished.';
    return null;
  }, []);

  /** One fresh state-dump read, one retry. Holds the footswitch busy flag so no other read overlaps. */
  const readDump = useCallback(async (): Promise<DeviceStateDump | null> => {
    const q = p.current;
    await q.pauseNameLoading();
    const owned = !q.fsBusyRef.current;
    if (owned) q.fsBusyRef.current = true;
    holdingRef.current = true;
    try {
      for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
        const input = p.current.inputRef.current;
        const output = p.current.outputRef.current;
        if (!input || !output) return null;
        try {
          const collecting = p.current.collectChunks(input, 0x12, 0x4E, 5, READ_TIMEOUT_MS, p.current.onMidiMessage);
          collecting.catch(() => undefined); // a failed send must not leave this unhandled
          output.send(SysExCodec.buildStateDumpRequest());
          const dump = SysExCodec.parseStateDump(await collecting);
          if (parseGlobalEq(dump)) {
            p.current.setDeviceState(dump);
            return dump;
          }
        } catch {
          // fall through to the retry
        }
        await wait(READ_GAP_MS);
      }
      return null;
    } finally {
      holdingRef.current = false;
      if (owned) p.current.fsBusyRef.current = false;
    }
  }, []);

  const adopt = useCallback((actual: GlobalEqState) => {
    confirmedRef.current = cloneState(actual);
    setState(cloneState(actual));
    if (!beforeRef.current) setBefore(cloneState(actual));
  }, [setBefore, setState]);

  /** Send what is waiting, once. Refused while something else owns the pedal. */
  const sendDirty = useCallback(() => {
    const dirty = dirtyRef.current;
    if (dirty.size === 0) return;
    const why = refusal();
    const output = p.current.outputRef.current;
    if (why || !output) {
      dirty.clear();
      touchedRef.current.clear();
      clearTimers();
      setPending(false);
      if (confirmedRef.current) setState(cloneState(confirmedRef.current));
      report('error', `${why ?? 'The pedal is not connected.'} Nothing more was sent, and the values shown are the last ones read from the pedal.`);
      return;
    }
    for (const [key, value] of dirty) {
      p.current.suppressFxFor(SUPPRESS_MS);
      output.send(key === 'master' ? SysExCodec.buildGlobalEqMaster(value !== 0) : SysExCodec.buildGlobalEqWrite(key, value));
    }
    dirty.clear();
  }, [clearTimers, refusal, report, setPending, setState]);

  /** Leading-edge throttle: the first write goes at once, later ones wait for the gap, the last always goes. */
  const schedule = useCallback(() => {
    if (throttleRef.current) return;
    const tick = () => {
      throttleRef.current = null;
      if (dirtyRef.current.size === 0) return;
      sendDirty();
      throttleRef.current = setTimeout(tick, WRITE_GAP_MS);
    };
    tick();
  }, [sendDirty]);

  /** Read back and compare what was touched. Returns when done. */
  const verify = useCallback(async () => {
    if (verifyingRef.current) return;
    const generation = generationRef.current;
    verifyingRef.current = true;
    const seq = editSeqRef.current;
    try {
      sendDirty();
      const wanted = stateRef.current;
      const why = refusal();
      if (why) {
        if (pendingRef.current) report('error', `${why} The change can't be confirmed.`);
        return;
      }
      report('reading', 'Checking what the pedal holds...');
      const dump = await readDump();
      if (generation !== generationRef.current) return; // disconnected meanwhile
      if (seq !== editSeqRef.current) return; // edited again while reading: the next quiet period checks
      const actual = parseGlobalEq(dump);
      if (!actual || !wanted) {
        report('error', "The pedal didn't answer when asked what it holds, so this change can't be confirmed.");
        return;
      }
      const touched = touchedRef.current;
      const missed = diffGlobalEq(wanted, actual).filter((c) => touched.has(c.index));
      if (touched.has('master') && actual.masterOn === null && !missed.some((c) => c.index === 'master')) {
        missed.push({ index: 'master', from: wanted.masterOn ? 1 : 0, to: 0 });
      }
      adopt(actual);
      touched.clear();
      setPending(false);
      if (missed.length === 0) report('confirmed', 'The pedal now holds your change.');
      else report('differs', `The pedal did not keep your change to: ${describeNames(missed)}. It holds what is shown now.`);
    } finally {
      verifyingRef.current = false;
      if (seq !== editSeqRef.current && generation === generationRef.current && pendingRef.current) {
        if (quietRef.current) clearTimeout(quietRef.current);
        quietRef.current = setTimeout(() => { quietRef.current = null; void verify(); }, QUIET_MS);
      }
    }
  }, [adopt, readDump, refusal, report, sendDirty, setPending]);

  const armQuiet = useCallback(() => {
    if (quietRef.current) clearTimeout(quietRef.current);
    quietRef.current = setTimeout(() => { quietRef.current = null; void verify(); }, QUIET_MS);
  }, [verify]);

  const queue = useCallback((key: Key, value: number) => {
    const current = stateRef.current;
    if (!current) {
      report('error', 'The Global EQ has not been read from the pedal yet.');
      return;
    }
    const why = refusal();
    if (why) {
      report('error', `${why} Nothing was sent.`);
      return;
    }
    // A range input can report the same position twice for one key press: nothing to send then.
    const held = key === 'master' ? (current.masterOn === null ? null : current.masterOn ? 1 : 0) : current.values[key];
    if (held !== null && Math.fround(held) === Math.fround(value)) return;
    const next = cloneState(current);
    if (key === 'master') next.masterOn = value !== 0;
    else next.values[key] = value;
    // The first change fixes what "before" means, in case nothing was read yet.
    if (!beforeRef.current) setBefore(cloneState(current));
    setState(next);
    dirtyRef.current.set(key, value);
    touchedRef.current.add(key);
    editSeqRef.current += 1;
    setPending(true);
    report('writing', 'Sending to the pedal...');
    schedule();
    armQuiet();
  }, [armQuiet, refusal, report, schedule, setBefore, setPending, setState]);

  const setValue = useCallback((index: number, value: number) => {
    if (!EDITABLE_EQ_INDEXES.includes(index) || !eqSpecOf(index)) return;
    if (!Number.isFinite(value)) return;
    queue(index, Math.fround(clampEqValue(index, value)));
  }, [queue]);

  const setMaster = useCallback((on: boolean) => queue('master', on ? 1 : 0), [queue]);

  const read = useCallback(async () => {
    if (readingRef.current) return;
    const why = refusal();
    if (why) {
      report('error', why);
      return;
    }
    readingRef.current = true;
    const generation = generationRef.current;
    try {
      // Edits still waiting go out first, so reading never throws one away.
      if (throttleRef.current) { clearTimeout(throttleRef.current); throttleRef.current = null; }
      sendDirty();
      report('reading', 'Reading the Global EQ from the pedal...');
      const dump = await readDump();
      if (generation !== generationRef.current) return;
      const actual = parseGlobalEq(dump);
      if (!actual) {
        report('error', "The pedal didn't answer when asked for its Global EQ.");
        return;
      }
      adopt(actual);
      if (pendingRef.current) {
        // What was edited is checked by the read-back that is already due.
        report('writing', 'Checking your change...');
        return;
      }
      report('idle', 'Read from the pedal.');
    } finally {
      readingRef.current = false;
    }
  }, [adopt, readDump, refusal, report, sendDirty]);

  const restore = useCallback(async () => {
    const target = beforeRef.current;
    if (!target) {
      report('error', 'There is nothing to restore: the Global EQ has not been read yet.');
      return;
    }
    const why = refusal();
    if (why) {
      report('error', `${why} Nothing was sent.`);
      return;
    }
    while (verifyingRef.current) await wait(20);
    const generation = generationRef.current;
    clearTimers();
    sendDirty();
    report('reading', 'Reading the Global EQ before restoring...');
    const dump = await readDump();
    if (generation !== generationRef.current) return;
    const actual = parseGlobalEq(dump);
    if (!actual) {
      report('error', "The pedal didn't answer, so nothing was restored.");
      return;
    }
    adopt(actual);
    const changes = diffGlobalEq(actual, target);
    if (changes.length === 0) {
      setPending(false);
      touchedRef.current.clear();
      report('confirmed', 'The pedal already holds the values from before.');
      return;
    }
    report('writing', 'Restoring the values from before...');
    setPending(true);
    editSeqRef.current += 1;
    for (const change of changes) {
      if (generation !== generationRef.current) return;
      const again = refusal();
      if (again) {
        report('error', `${again} Restoring stopped part way; read the pedal to see what it holds.`);
        return;
      }
      touchedRef.current.add(change.index);
      const key = change.index;
      const value = key === 'master' ? change.to : Math.fround(change.to);
      const next = cloneState(stateRef.current ?? actual);
      if (key === 'master') next.masterOn = value !== 0;
      else next.values[key] = value;
      setState(next);
      dirtyRef.current.set(key, value);
      sendDirty();
      await wait(RESTORE_GAP_MS);
    }
    await verify();
  }, [adopt, clearTimers, readDump, refusal, report, sendDirty, setPending, setState, verify]);

  // The pedal reports a value: our own write coming back, or a knob turned on the pedal.
  useEffect(() => {
    p.current.frameRef.current = (index, value) => {
      const current = stateRef.current;
      if (!current || pendingRef.current) return; // our own edits are settled by the read-back
      if (Math.fround(current.values[index]) === Math.fround(value)) return;
      const next = cloneState(current);
      next.values[index] = value;
      setState(next);
      if (confirmedRef.current) confirmedRef.current.values[index] = value;
    };
    const frameRef = p.current.frameRef;
    return () => { frameRef.current = null; };
  }, [setState]);

  // First dump of a connection fills the panel; losing the dump (disconnect) empties it.
  const dump = params.deviceState;
  useEffect(() => {
    if (!dump) {
      generationRef.current += 1;
      clearTimers();
      dirtyRef.current.clear();
      touchedRef.current.clear();
      verifyingRef.current = false;
      readingRef.current = false;
      confirmedRef.current = null;
      beforeRef.current = null;
      setBeforeRaw(null);
      setState(null);
      setPending(false);
      setStatus('idle');
      setMessage('');
      return;
    }
    if (stateRef.current) return;
    const parsed = parseGlobalEq(dump);
    if (!parsed) return;
    adopt(parsed);
    setStatus('idle');
    setMessage('Read from the pedal.');
  }, [adopt, clearTimers, dump, setPending, setState]);

  useEffect(() => clearTimers, [clearTimers]);

  const canRestore = !!state && !!before && diffGlobalEq(state, before).length > 0;

  return { state, before, status, message, pending, read, setValue, setMaster, restore, canRestore };
}
