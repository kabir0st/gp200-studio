import { useCallback, useEffect, useRef, useState } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { USER_IR_NAME_MAX, irNameFromFileName, sanitizeIrName } from '@/core/userIr';
import { SNAPTONE_SLOTS, snapToneBank, type ToneSlot } from '@/core/toneSlots';
import type { SnapToneUploadOptions, SnapToneUploadResult } from '@/core/snaptoneDevice';
import { describeNamFile, type NamDescription } from '@/core/namImport/pipeline';
import { importNam, type ImportResult } from '@/core/namImport/client';
import { decodeUserAudio } from '@/core/namImport/guitarSample';
import { createAbPlayer, type AbPlayer, type AbSource } from '@/core/namImport/player';

export interface NamImportDialogProps {
  open: boolean;
  onClose: () => void;
  connected: boolean;
  readSlots: () => Promise<ToneSlot[]>;
  upload: (
    slot: number,
    name: string,
    blob: Uint8Array,
    options: SnapToneUploadOptions,
  ) => Promise<SnapToneUploadResult>;
  /** The text of a .nam file handed in by another part of the app; read as if the player had chosen it. */
  initialNamText?: string;
}

type SlotsState =
  | { status: 'loading' }
  | { status: 'ready'; slots: ToneSlot[] }
  | { status: 'error' };

type Prep =
  | { status: 'idle' }
  | { status: 'preparing'; stage: string; fraction: number }
  | { status: 'ready'; result: ImportResult }
  | { status: 'error'; message: string };

const muted = { color: 'var(--text-muted)' } as const;
const secondary = { color: 'var(--text-secondary)' } as const;
const warnStyle = { color: 'var(--accent-red)' } as const;

const SECTION_LABEL = 'font-mono-display text-label uppercase tracking-wider';
const INPUT_CLASS =
  'w-full min-h-10 bg-bg-primary border border-border-active rounded px-2 py-1.5 font-mono-display text-sm ' +
  'text-text-secondary disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1';

const SOURCE_LABEL: Record<AbSource, string> = {
  nam: 'Original NAM',
  pedal: 'What the pedal will get',
  dry: 'Dry guitar',
};
const SOURCE_ORDER: AbSource[] = ['nam', 'pedal', 'dry'];

const slotLabel = (slot: number) => String(slot + 1).padStart(2, '0');

function filterName(raw: string): string {
  let out = '';
  for (const ch of raw) {
    const c = ch.charCodeAt(0);
    if (ch.length === 1 && c >= 0x20 && c <= 0x7E) out += ch;
  }
  return out.slice(0, USER_IR_NAME_MAX);
}

const asLines = (v: string | string[]): string[] => (Array.isArray(v) ? v : [v]);

function describe(text: string): NamDescription {
  try {
    return describeNamFile(text);
  } catch {
    const reason = "This isn't a NAM file I can read.";
    return {
      name: 'Unreadable file', architecture: 'unknown', summary: reason, sampleRate: 48000,
      usable: false, reasonIfNot: reason, notes: [],
    };
  }
}

function defaultName(fileName: string | null, d: NamDescription): string {
  if (fileName) return irNameFromFileName(fileName).replace(/^My IR$/, 'My NAM');
  return sanitizeIrName(d.name) || 'My NAM';
}

/**
 * Turn a Neural Amp Modeler (.nam) file into a SnapTone and send it to one of
 * the pedal's 10 SnapTone slots. One scrolling dialog: pick a file, see what it
 * is, listen to the original and to what the pedal will get, choose a slot, send.
 */
export function NamImportDialog(props: NamImportDialogProps) {
  const [busy, setBusy] = useState(false);
  // Dialog moves focus whenever onClose changes, so it gets a fixed function.
  const closeRef = useRef<() => void>(() => {});
  useEffect(() => {
    closeRef.current = () => {
      if (!busy) props.onClose();
    };
  });
  const handleClose = useCallback(() => closeRef.current(), []);

  return (
    <Dialog
      open={props.open}
      onClose={handleClose}
      title="Import a NAM model"
      maxWidth="max-w-xl"
      padding="p-4 sm:p-5"
      closeOnOverlayClick={!busy}
    >
      {props.open && <NamBody {...props} onClose={handleClose} sending={busy} setSending={setBusy} />}
    </Dialog>
  );
}

interface BodyProps extends NamImportDialogProps {
  sending: boolean;
  setSending: (v: boolean) => void;
}

function NamBody({ onClose, connected, readSlots, upload, initialNamText, sending, setSending }: BodyProps) {
  // ---- file
  const [namText, setNamText] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [desc, setDesc] = useState<NamDescription | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const audioInput = useRef<HTMLInputElement>(null);

  // ---- preparing
  const [prep, setPrep] = useState<Prep>({ status: 'idle' });
  const [audioName, setAudioName] = useState<string | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);
  const prepAbort = useRef<AbortController | null>(null);
  const prepToken = useRef(0);

  // ---- listening
  const ctxRef = useRef<AudioContext | null>(null);
  const playerRef = useRef<AbPlayer | null>(null);
  const [nowPlaying, setNowPlaying] = useState<AbSource | null>(null);
  const [matchLoudness, setMatchLoudness] = useState(true);
  const [volume, setVolume] = useState(0.5);
  const [hearError, setHearError] = useState<string | null>(null);
  const canHear = typeof AudioContext !== 'undefined';

  // ---- slots
  const [slotsState, setSlotsState] = useState<SlotsState>({ status: 'loading' });
  const [selected, setSelected] = useState<number | null>(null);
  const [understood, setUnderstood] = useState(false);
  const [name, setName] = useState('');
  const slotToken = useRef(0);
  const slotRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // ---- sending
  const [progress, setProgress] = useState({ sent: 0, total: 0 });
  const [cancelling, setCancelling] = useState(false);
  const [result, setResult] = useState<SnapToneUploadResult | null>(null);
  const sendAbort = useRef<AbortController | null>(null);

  const getContext = (): AudioContext => (ctxRef.current ??= new AudioContext());

  const loadSlots = useCallback(async (preselect: boolean) => {
    const token = ++slotToken.current;
    if (preselect) setSlotsState({ status: 'loading' });
    try {
      const slots = await readSlots();
      if (token !== slotToken.current) return;
      setSlotsState({ status: 'ready', slots });
      setSelected((cur) => {
        if (cur !== null && slots.some((s) => s.slot === cur)) return cur;
        return slots.find((s) => !s.filled)?.slot ?? null;
      });
    } catch {
      if (token !== slotToken.current) return;
      if (preselect) setSlotsState({ status: 'error' });
    }
  }, [readSlots]);

  const stopPlayer = () => {
    playerRef.current?.stop();
    setNowPlaying(null);
  };

  // Plain values, not DOM nodes: reading them at cleanup time is intended.
  function releaseEverything() {
    slotToken.current++;
    prepToken.current++;
    prepAbort.current?.abort();
    sendAbort.current?.abort();
    playerRef.current?.dispose();
    playerRef.current = null;
    void ctxRef.current?.close?.();
    ctxRef.current = null;
  }

  useEffect(() => {
    if (connected) void loadSlots(true);
    else setSlotsState({ status: 'error' });
    if (initialNamText) void takeText(initialNamText, null);
    return () => releaseEverything();
    // opened once per mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The player's own end of a clip is not announced, so look now and then.
  useEffect(() => {
    if (nowPlaying === null) return;
    const timer = setInterval(() => {
      if (playerRef.current && !playerRef.current.playing) setNowPlaying(null);
    }, 250);
    return () => clearInterval(timer);
  }, [nowPlaying]);

  async function prepare(text: string, dryPcm: Float32Array | undefined, dryRate: number | undefined) {
    const token = ++prepToken.current;
    prepAbort.current?.abort();
    const controller = new AbortController();
    prepAbort.current = controller;
    stopPlayer();
    setPrep({ status: 'preparing', stage: 'starting', fraction: 0 });
    try {
      const out = await importNam(
        text,
        dryPcm,
        (stage, fraction) => {
          if (token === prepToken.current) setPrep({ status: 'preparing', stage, fraction });
        },
        { signal: controller.signal, dryRate },
      );
      if (token !== prepToken.current) return;
      setPrep({ status: 'ready', result: out });
      setHearError(null);
      try {
        if (canHear) {
          playerRef.current ??= createAbPlayer(getContext());
          playerRef.current.setSignals(out.previews, out.previews.rate);
          playerRef.current.setLoudnessMatch(matchLoudness);
          playerRef.current.setVolume(volume);
        }
      } catch {
        setHearError('Could not set up playback in this browser.');
      }
    } catch (e) {
      if (token !== prepToken.current) return;
      if (e instanceof Error && e.name === 'AbortError') {
        setPrep({ status: 'idle' });
        return;
      }
      setPrep({
        status: 'error',
        message: e instanceof Error && e.message ? e.message : 'The file could not be prepared. Pick another file.',
      });
    }
  }

  async function takeText(text: string, file: string | null) {
    const d = describe(text);
    setNamText(text);
    setFileName(file);
    setDesc(d);
    setFileError(null);
    setName(defaultName(file, d));
    setAudioName(null);
    setAudioError(null);
    stopPlayer();
    if (d.usable) await prepare(text, undefined, undefined);
    else {
      prepToken.current++;
      prepAbort.current?.abort();
      setPrep({ status: 'idle' });
    }
  }

  async function takeFile(file: File | undefined) {
    if (!file || sending) return;
    try {
      await takeText(await file.text(), file.name);
    } catch {
      setFileError('That file could not be read. Pick another file.');
    }
  }

  async function takeAudio(file: File | undefined) {
    if (!file || sending || !namText || !desc?.usable) return;
    setAudioError(null);
    try {
      const ctx = getContext();
      const pcm = await decodeUserAudio(file, ctx);
      setAudioName(file.name);
      await prepare(namText, pcm, ctx.sampleRate);
    } catch (e) {
      setAudioError(e instanceof Error && e.message ? e.message : 'That audio file could not be read.');
    }
  }

  function useBuiltInSample() {
    if (!namText) return;
    setAudioName(null);
    setAudioError(null);
    void prepare(namText, undefined, undefined);
  }

  function cancelPrepare() {
    prepToken.current++;
    prepAbort.current?.abort();
    setPrep({ status: 'idle' });
  }

  function toggleSource(source: AbSource) {
    const player = playerRef.current;
    if (!player) return;
    setHearError(null);
    try {
      if (nowPlaying === source) {
        stopPlayer();
      } else {
        player.play(source);
        setNowPlaying(source);
      }
    } catch {
      setNowPlaying(null);
      setHearError('Could not play the sound in this browser.');
    }
  }

  const slots = slotsState.status === 'ready' ? slotsState.slots : [];
  const chosen = slots.find((s) => s.slot === selected) ?? null;
  const occupied = chosen !== null && chosen.filled;
  const cleanName = sanitizeIrName(name);
  const ready = prep.status === 'ready' ? prep.result : null;

  function pickSlot(slot: number) {
    if (sending) return;
    setSelected(slot);
    setUnderstood(false);
  }

  function onSlotKey(e: React.KeyboardEvent, index: number) {
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1
      : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (index + step + slots.length) % slots.length;
    pickSlot(slots[next].slot);
    slotRefs.current[next]?.focus();
  }

  let blocker: string | null = null;
  if (!connected) blocker = 'The pedal is not connected. Connect it to send the SnapTone.';
  else if (!namText) blocker = 'Choose a .nam file first.';
  else if (desc && !desc.usable) blocker = 'This NAM file cannot be used, so there is nothing to send.';
  else if (prep.status === 'preparing') blocker = 'Still preparing the SnapTone...';
  else if (!ready) blocker = 'The SnapTone is not ready yet.';
  else if (!cleanName) blocker = 'Give the SnapTone a name.';
  else if (slotsState.status === 'loading') blocker = "Reading the pedal's SnapTone names...";
  else if (slotsState.status === 'error') blocker = "The pedal's SnapTone names could not be read, so a slot cannot be chosen.";
  else if (chosen === null) blocker = 'Choose a slot to send to.';
  else if (occupied && !understood) blocker = `Tick the box above to confirm replacing slot ${chosen.slot + 1}.`;

  async function startSend() {
    if (blocker || !ready || chosen === null) return;
    const controller = new AbortController();
    sendAbort.current = controller;
    setSending(true);
    setCancelling(false);
    setProgress({ sent: 0, total: 0 });
    stopPlayer();
    let outcome: SnapToneUploadResult;
    try {
      outcome = await upload(chosen.slot, cleanName, ready.blob, {
        signal: controller.signal,
        onProgress: (sent, total) => setProgress({ sent, total }),
      });
    } catch {
      outcome = {
        status: 'failed',
        message: 'Sending stopped because of an unexpected problem. Check the pedal, then try again.',
        nameNow: null,
        nameBefore: null,
      };
    }
    sendAbort.current = null;
    setResult(outcome);
    setSending(false);
    void loadSlots(false);
  }

  function cancelSend() {
    setCancelling(true);
    sendAbort.current?.abort();
  }

  function importAnother() {
    setResult(null);
    setNamText(null);
    setFileName(null);
    setDesc(null);
    setFileError(null);
    setAudioName(null);
    setAudioError(null);
    setName('');
    setUnderstood(false);
    setPrep({ status: 'idle' });
    stopPlayer();
    setSelected((cur) => {
      const current = slots.find((s) => s.slot === cur);
      if (current && !current.filled) return cur;
      return slots.find((s) => !s.filled)?.slot ?? null;
    });
  }

  const pct = progress.total > 0 ? Math.round((progress.sent / progress.total) * 100) : 0;
  const lastFrameSent = progress.total > 0 && progress.sent >= progress.total;
  const prepPct = prep.status === 'preparing' ? Math.round(prep.fraction * 100) : 0;

  return (
    <div className="flex flex-col gap-4 min-w-0">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="font-mono-display text-sm font-bold tracking-wider uppercase" style={{ color: 'var(--text-primary)' }}>
            Import a NAM model
          </h2>
          <p className="text-caption mt-1" style={secondary}>
            Pick a Neural Amp Modeler (.nam) file, listen to what the pedal will get, then choose which of the
            pedal&apos;s {SNAPTONE_SLOTS} SnapTone slots it goes into. Checked on a real pedal with six NAM files:
            clean and crunch amps come out close, high-gain ones do not.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={sending}
          aria-label="Close"
          title={sending ? 'Press Cancel to stop sending first, then close' : undefined}
          className="min-w-10 min-h-10 shrink-0 disabled:opacity-40"
          style={muted}
        >
          ✕
        </button>
      </div>

      {result ? (
        <ResultBox result={result} onAnother={importAnother} onClose={onClose} />
      ) : (
        <>
          {/* 1. file */}
          <section aria-label="Choose a file" className="flex flex-col gap-2 rounded p-3" style={{ border: '1px dashed var(--border-active)' }}>
            <h3 className={SECTION_LABEL} style={muted}>1. Choose a NAM file</h3>
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="secondary" className="min-h-10" disabled={sending} onClick={() => fileInput.current?.click()}>
                Choose NAM file
              </Button>
              <span className="text-caption min-w-0 break-words" style={secondary}>
                {fileName ?? (namText ? 'A NAM file handed in by the app' : 'a .nam file from your computer')}
              </span>
            </div>
            <input
              ref={fileInput}
              type="file"
              accept=".nam,application/json"
              aria-label="NAM file"
              className="hidden"
              tabIndex={-1}
              onChange={(e) => {
                void takeFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            {fileError && <Alert>{fileError}</Alert>}
          </section>

          {/* 2. what it is */}
          {desc && (
            <section aria-label="What this file is" className="flex flex-col gap-2">
              <h3 className={SECTION_LABEL} style={muted}>2. What it is</h3>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-caption min-w-0" style={secondary}>
                <dt style={muted}>Name</dt>
                <dd className="min-w-0 break-words">{desc.name}</dd>
                <dt style={muted}>Type</dt>
                <dd className="min-w-0 break-words">{desc.architecture}</dd>
                <dt style={muted}>Sample rate</dt>
                <dd className="min-w-0 break-words">{desc.sampleRate} Hz</dd>
                <dt style={muted}>Can it be used?</dt>
                <dd className="min-w-0 break-words" style={desc.usable ? undefined : warnStyle}>
                  {desc.usable ? 'Yes' : `No: ${desc.reasonIfNot ?? 'This file cannot be converted.'}`}
                </dd>
              </dl>
              {desc.usable && desc.notes.length > 0 && (
                <ul className="list-disc pl-5 text-caption flex flex-col gap-0.5" style={secondary}>
                  {desc.notes.flatMap(asLines).map((n) => <li key={n}>{n}</li>)}
                </ul>
              )}
            </section>
          )}

          {/* 3. preparing */}
          {desc?.usable && prep.status === 'preparing' && (
            <section aria-label="Preparing" className="flex flex-col gap-2">
              <h3 className={SECTION_LABEL} style={muted}>3. Preparing</h3>
              <div
                role="progressbar"
                aria-label="Preparing progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={prepPct}
                className="h-2 rounded-full overflow-hidden"
                style={{ background: 'var(--border-subtle)' }}
              >
                <div className="h-full rounded-full transition-all" style={{ width: `${prepPct}%`, background: 'var(--accent)' }} />
              </div>
              <p className="text-caption" role="status" style={secondary}>
                Preparing: {prep.stage}... {prepPct}%. This can take a little while.
              </p>
              <Button variant="danger" className="min-h-10 self-start" onClick={cancelPrepare}>
                Cancel preparing
              </Button>
            </section>
          )}
          {prep.status === 'error' && <Alert>{prep.message}</Alert>}

          {/* 4. listening */}
          {ready && (
            <section aria-label="Listen" className="flex flex-col gap-3">
              <h3 className={SECTION_LABEL} style={muted}>3. Listen and compare</h3>
              <p className="text-caption" style={secondary}>
                The pedal does not run NAM files. It runs a simpler SnapTone, so this is an approximation of your NAM.
                The same guitar is played three ways: through the original NAM, through what the pedal will get
                (worked out here in your browser, not by the pedal), and as the plain dry guitar. Nothing is sent to
                the pedal while you listen.
              </p>
              {canHear ? (
                <>
                  <div role="group" aria-label="What to listen to" className="flex flex-wrap gap-2">
                    {SOURCE_ORDER.map((source) => (
                      <Button
                        key={source}
                        variant="secondary"
                        className="min-h-10"
                        aria-pressed={nowPlaying === source}
                        disabled={sending}
                        onClick={() => toggleSource(source)}
                      >
                        {SOURCE_LABEL[source]}
                      </Button>
                    ))}
                    <Button variant="ghost" className="min-h-10" disabled={nowPlaying === null} onClick={stopPlayer}>
                      Stop
                    </Button>
                  </div>
                  <label className="flex items-start gap-2 min-h-10 py-1 text-caption" style={secondary}>
                    <input
                      type="checkbox"
                      className="mt-0.5 w-5 h-5 shrink-0"
                      checked={matchLoudness}
                      onChange={(e) => {
                        setMatchLoudness(e.target.checked);
                        playerRef.current?.setLoudnessMatch(e.target.checked);
                      }}
                    />
                    <span>Match the loudness, so a louder version does not just sound better</span>
                  </label>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="nam-volume" className="text-caption" style={secondary}>Volume (starts at a safe level)</label>
                    <input
                      id="nam-volume"
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={volume}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setVolume(v);
                        playerRef.current?.setVolume(v);
                      }}
                    />
                  </div>
                </>
              ) : (
                <p className="text-caption" style={warnStyle}>This browser cannot play sound here, so listening is not available.</p>
              )}
              {hearError && <span className="text-caption" role="alert" style={warnStyle}>{hearError}</span>}

              <div className="flex flex-col gap-1">
                <span className="text-caption" style={secondary}>
                  Guitar used: {audioName ?? 'a built-in guitar sample'}
                </span>
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" className="min-h-10" disabled={sending} onClick={() => audioInput.current?.click()}>
                    Use my own audio file
                  </Button>
                  {audioName && (
                    <Button variant="ghost" className="min-h-10" disabled={sending} onClick={useBuiltInSample}>
                      Use the built-in sample
                    </Button>
                  )}
                </div>
                <input
                  ref={audioInput}
                  type="file"
                  accept="audio/*"
                  aria-label="Your own audio file"
                  className="hidden"
                  tabIndex={-1}
                  onChange={(e) => {
                    void takeAudio(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                {audioError && <Alert>{audioError}</Alert>}
              </div>

              <div className="flex flex-col gap-2">
                <p className="text-caption" style={secondary}>{ready.quality.sentence}</p>
                <div className="overflow-x-auto">
                  <table className="w-full text-caption text-left min-w-[28rem]" style={secondary}>
                    <caption className="sr-only">How close the fitted SnapTone is to the NAM, at three input levels</caption>
                    <thead>
                      <tr style={muted}>
                        <th scope="col" className="pr-2 font-normal">Setting</th>
                        <th scope="col" className="pr-2 font-normal">Input peak</th>
                        <th scope="col" className="pr-2 font-normal">Error</th>
                        <th scope="col" className="pr-2 font-normal">Level difference</th>
                        <th scope="col" className="font-normal">Verdict</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ready.quality.levels.map((row) => (
                        <tr key={row.name}>
                          <th scope="row" className="pr-2 font-normal capitalize">{row.name}</th>
                          <td className="pr-2">{row.peakDb} dB</td>
                          <td className="pr-2">{row.esrDb.toFixed(1)} dB</td>
                          <td className="pr-2">{row.levelDb >= 0 ? '+' : ''}{row.levelDb.toFixed(1)} dB</td>
                          <td>{row.verdict}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {ready.warnings.length > 0 && (
                <ul aria-label="Warnings" className="list-disc pl-5 text-caption flex flex-col gap-0.5" style={warnStyle}>
                  {ready.warnings.map((w) => <li key={w}>{w}</li>)}
                </ul>
              )}
            </section>
          )}

          {/* 5. slot */}
          <section aria-label="Choose the slot" className="flex flex-col gap-2">
            <h3 className={SECTION_LABEL} style={muted}>{ready ? '4' : '3'}. Choose the SnapTone slot</h3>
            {!connected && (
              <p className="text-caption" style={warnStyle}>
                The pedal is not connected, so you can listen but not send. Connect it to choose a slot.
              </p>
            )}
            {connected && slotsState.status === 'loading' && (
              <p className="text-caption" role="status" style={secondary}>Reading the pedal&apos;s SnapTone names...</p>
            )}
            {connected && slotsState.status === 'error' && (
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-caption" role="alert" style={warnStyle}>
                  The pedal did not answer, so its SnapTone names could not be read.
                </p>
                <Button variant="secondary" className="min-h-10" onClick={() => void loadSlots(true)}>
                  Try again
                </Button>
              </div>
            )}
            {slotsState.status === 'ready' && (
              <div role="radiogroup" aria-label="SnapTone slot" className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {slots.map((s, i) => {
                  const isSel = s.slot === selected;
                  const tabbable = isSel || (selected === null && i === 0);
                  const bank = snapToneBank(s.slot);
                  return (
                    <button
                      key={s.slot}
                      ref={(el) => { slotRefs.current[i] = el; }}
                      type="button"
                      role="radio"
                      aria-checked={isSel}
                      aria-label={`Slot ${s.slot + 1}, ${bank} bank, ${s.name}, ${s.filled ? 'in use' : 'empty'}`}
                      tabIndex={tabbable ? 0 : -1}
                      disabled={sending}
                      onClick={() => pickSlot(s.slot)}
                      onKeyDown={(e) => onSlotKey(e, i)}
                      className="flex items-center gap-2 min-h-10 px-2 rounded text-left font-mono-display text-caption min-w-0
                        disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1"
                      style={{
                        border: `${isSel ? 2 : 1}px solid ${isSel ? 'var(--accent)' : 'var(--border-subtle)'}`,
                        background: isSel ? 'var(--glow-accent)' : undefined,
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <span aria-hidden="true" className="w-4 shrink-0" style={{ color: 'var(--accent)' }}>{isSel ? '✓' : ''}</span>
                      <span style={muted}>{slotLabel(s.slot)}</span>
                      <span className="shrink-0" style={muted}>{bank}</span>
                      <span className="truncate flex-1">{s.name || '—'}</span>
                      <span className="shrink-0" style={muted}>{s.filled ? 'in use' : 'empty'}</span>
                    </button>
                  );
                })}
              </div>
            )}
            {chosen && (
              <div
                role="note"
                aria-live="polite"
                className="text-caption rounded p-2 break-words"
                style={occupied
                  ? { border: '1px solid var(--accent-red)', background: 'var(--glow-red)', color: 'var(--text-primary)' }
                  : { border: '1px solid var(--border-active)', color: 'var(--text-secondary)' }}
              >
                {occupied ? (
                  <>
                    <span style={warnStyle} aria-hidden="true">⚠ </span>
                    Slot {chosen.slot + 1} ({snapToneBank(chosen.slot)} bank) holds a SnapTone called &quot;{chosen.name}&quot;.
                    Sending replaces it. The old SnapTone is lost and cannot be restored, because a SnapTone cannot be
                    read back from the pedal.
                  </>
                ) : (
                  <>The pedal says slot {chosen.slot + 1} ({snapToneBank(chosen.slot)} bank) has never been loaded.</>
                )}
              </div>
            )}
            {occupied && (
              <label className="flex items-start gap-2 min-h-10 py-1 text-caption" style={secondary}>
                <input
                  type="checkbox"
                  className="mt-0.5 w-5 h-5 shrink-0"
                  checked={understood}
                  disabled={sending}
                  onChange={(e) => setUnderstood(e.target.checked)}
                />
                <span>I understand &quot;{chosen.name}&quot; in slot {chosen.slot + 1} is gone for good</span>
              </label>
            )}
            {namText && (
              <div className="flex flex-col gap-1">
                <label htmlFor="nam-name" className="text-caption" style={secondary}>
                  Name: the pedal shows this name
                </label>
                <input
                  id="nam-name"
                  type="text"
                  className={INPUT_CLASS}
                  value={name}
                  maxLength={USER_IR_NAME_MAX}
                  disabled={sending}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setName(filterName(e.target.value))}
                />
                <span className="text-caption" style={muted}>
                  {cleanName.length}/{USER_IR_NAME_MAX} characters, plain letters, numbers and symbols only
                </span>
              </div>
            )}
          </section>

          {/* 6. send */}
          <section aria-label="Send" className="flex flex-col gap-2">
            {sending ? (
              <>
                <div
                  role="progressbar"
                  aria-label="Sending progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={pct}
                  className="h-2 rounded-full overflow-hidden"
                  style={{ background: 'var(--border-subtle)' }}
                >
                  <div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, background: 'var(--accent)' }} />
                </div>
                <p className="text-caption" style={secondary}>
                  {cancelling ? 'Cancelling...' : `Sending to the pedal... ${pct}%`} Close is switched off until this
                  finishes or you press Cancel.
                </p>
                <Button variant="danger" className="min-h-10 self-start" disabled={cancelling || lastFrameSent} onClick={cancelSend}>
                  Cancel
                </Button>
              </>
            ) : (
              <>
                <Button
                  className="min-h-10 w-full sm:w-auto sm:self-start break-words"
                  disabled={blocker !== null}
                  onClick={() => void startSend()}
                >
                  Send to pedal
                </Button>
                {blocker && <p className="text-caption" style={connected ? muted : warnStyle}>{blocker}</p>}
                <div>
                  <Button variant="ghost" size="sm" className="min-h-10" onClick={onClose}>
                    Close
                  </Button>
                </div>
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function Alert({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="alert"
      className="text-caption rounded p-2 break-words"
      style={{ border: '1px solid var(--accent-red)', background: 'var(--glow-red)', color: 'var(--text-primary)' }}
    >
      <span style={warnStyle} aria-hidden="true">⚠ </span>
      {children}
    </div>
  );
}

function ResultBox({ result, onAnother, onClose }: {
  result: SnapToneUploadResult;
  onAnother: () => void;
  onClose: () => void;
}) {
  const ok = result.status === 'done';
  const bad = result.status === 'failed' || result.status === 'cancelled';
  const icon = ok ? '✓' : bad ? '✕' : 'ℹ';
  const color = ok ? 'var(--accent-green)' : bad ? 'var(--accent-red)' : 'var(--text-secondary)';
  const heading = {
    done: 'Sent',
    'done-unchecked': 'Sent, not double-checked',
    failed: 'Not sent',
    cancelled: 'Cancelled',
  }[result.status];
  return (
    <div className="flex flex-col gap-3">
      <div
        role={bad ? 'alert' : 'status'}
        className="rounded p-3 text-caption break-words"
        style={{
          border: `1px solid ${color}`,
          background: ok ? 'var(--glow-green)' : bad ? 'var(--glow-red)' : undefined,
          color: 'var(--text-primary)',
        }}
      >
        <p className="font-mono-display font-bold" style={{ color }}>
          <span aria-hidden="true">{icon} </span>
          {heading}
        </p>
        <p className="mt-1">{result.message}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button className="min-h-10" onClick={onAnother}>Import another</Button>
        <Button variant="ghost" className="min-h-10" onClick={onClose}>Close</Button>
      </div>
    </div>
  );
}
