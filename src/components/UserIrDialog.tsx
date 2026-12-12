import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { IrPreview } from './IrPreview';
import { decodeWav, WavError, type DecodedWav } from '@/core/wavDecode';
import {
  DEFAULT_IR_OPTIONS,
  USER_IR_NAME_MAX,
  USER_IR_RATE,
  USER_IR_SAMPLES,
  describeIrPlan,
  irNameFromFileName,
  prepareUserIr,
  sanitizeIrName,
  type IrChannel,
  type IrOptions,
  type PreparedIr,
} from '@/core/userIr';
import type { UserIrSlotInfo, UserIrUploadOptions, UserIrUploadResult } from '@/core/userIrDevice';
import { canPlayPreview, createPreviewPlayer, renderIrPreview, type PreviewPlayer } from '@/lib/irPreview';

export interface UserIrDialogProps {
  open: boolean;
  onClose: () => void;
  connected: boolean;
  readSlots: () => Promise<UserIrSlotInfo[]>;
  upload: (
    slot: number,
    name: string,
    samples: Int32Array,
    options: UserIrUploadOptions,
  ) => Promise<UserIrUploadResult>;
}

interface LoadedFile {
  fileName: string;
  wav: DecodedWav;
}

type SlotsState =
  | { status: 'loading' }
  | { status: 'ready'; slots: UserIrSlotInfo[] }
  | { status: 'error' };

const muted = { color: 'var(--text-muted)' } as const;
const secondary = { color: 'var(--text-secondary)' } as const;
const warnStyle = { color: 'var(--accent-red)' } as const;

const SECTION_LABEL = 'font-mono-display text-label uppercase tracking-wider';
const INPUT_CLASS =
  'w-full min-h-10 bg-bg-primary border border-border-active rounded px-2 py-1.5 font-mono-display text-sm ' +
  'text-text-secondary disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1';

function slotLabel(slot: number): string {
  return String(slot + 1).padStart(2, '0');
}

function bitsText(wav: DecodedWav): string {
  return wav.format === 'float' ? `${wav.bits}-bit float` : `${wav.bits}-bit`;
}

function msText(v: number): string {
  return `${v.toFixed(1)} ms`;
}

function filterName(raw: string): string {
  let out = '';
  for (const ch of raw) {
    const c = ch.charCodeAt(0);
    if (ch.length === 1 && c >= 0x20 && c <= 0x7E) out += ch;
  }
  return out.slice(0, USER_IR_NAME_MAX);
}

async function readFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') return new Uint8Array(await file.arrayBuffer());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsArrayBuffer(file);
  });
}

/**
 * Load an impulse response (IR, the recorded sound of a speaker cabinet) from a
 * WAV file into one of the pedal's 20 User IR slots. One scrolling dialog:
 * pick a file, check what will be written, choose a slot, load.
 */
export function UserIrDialog({ open, onClose, connected, readSlots, upload }: UserIrDialogProps) {
  const [uploading, setUploading] = useState(false);
  // Dialog moves focus whenever onClose changes, so it gets a fixed function.
  const closeRef = useRef<() => void>(() => {});
  useEffect(() => {
    closeRef.current = () => {
      if (!uploading) onClose();
    };
  });
  const handleClose = useCallback(() => closeRef.current(), []);

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title="Load IR from WAV"
      maxWidth="max-w-xl"
      padding="p-4 sm:p-5"
      closeOnOverlayClick={!uploading}
    >
      {open && (
        <UserIrBody
          onClose={handleClose}
          connected={connected}
          readSlots={readSlots}
          upload={upload}
          uploading={uploading}
          setUploading={setUploading}
        />
      )}
    </Dialog>
  );
}

interface BodyProps {
  onClose: () => void;
  connected: boolean;
  readSlots: UserIrDialogProps['readSlots'];
  upload: UserIrDialogProps['upload'];
  uploading: boolean;
  setUploading: (v: boolean) => void;
}

function UserIrBody({ onClose, connected, readSlots, upload, uploading, setUploading }: BodyProps) {
  // ---- file
  const [loaded, setLoaded] = useState<LoadedFile | null>(null);
  const [reading, setReading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const readToken = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);

  // ---- options
  const [options, setOptions] = useState<IrOptions>(DEFAULT_IR_OPTIONS);
  const [name, setName] = useState('');

  // ---- slots
  const [slotsState, setSlotsState] = useState<SlotsState>({ status: 'loading' });
  const [selected, setSelected] = useState<number | null>(null);
  const [understood, setUnderstood] = useState(false);
  const slotToken = useRef(0);
  const slotRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // ---- upload
  const [progress, setProgress] = useState<{ sent: number; total: number }>({ sent: 0, total: 0 });
  const [cancelling, setCancelling] = useState(false);
  const [result, setResult] = useState<UserIrUploadResult | null>(null);
  const aborter = useRef<AbortController | null>(null);

  // ---- hear it
  const [canHear, setCanHear] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [hearError, setHearError] = useState<string | null>(null);
  const player = useRef<PreviewPlayer | null>(null);

  const loadSlots = useCallback(async (preselect: boolean) => {
    const token = ++slotToken.current;
    if (preselect) setSlotsState({ status: 'loading' });
    try {
      const slots = await readSlots();
      if (token !== slotToken.current) return;
      setSlotsState({ status: 'ready', slots });
      setSelected((cur) => {
        if (cur !== null && slots.some((s) => s.slot === cur)) return cur;
        return slots.find((s) => s.empty)?.slot ?? null;
      });
    } catch {
      if (token !== slotToken.current) return;
      if (preselect) setSlotsState({ status: 'error' });
    }
  }, [readSlots]);

  // These refs are plain values, not DOM nodes, so reading them at cleanup time is intended.
  function releaseEverything() {
    slotToken.current++;
    readToken.current++;
    aborter.current?.abort();
    player.current?.stop();
  }

  useEffect(() => {
    void loadSlots(true);
    setCanHear(canPlayPreview());
    return () => {
      releaseEverything();
    };
    // opened once per mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const prepared = useMemo<{ ir: PreparedIr | null; error: string | null }>(() => {
    if (!loaded) return { ir: null, error: null };
    try {
      return { ir: prepareUserIr(loaded.wav, options), error: null };
    } catch {
      return { ir: null, error: 'This file could not be turned into an IR. Pick another file.' };
    }
  }, [loaded, options]);
  const ir = prepared.ir;

  // A changed IR makes whatever is playing out of date.
  useEffect(() => {
    player.current?.stop();
  }, [ir]);

  async function takeFile(file: File | undefined) {
    if (!file || uploading) return;
    const token = ++readToken.current;
    setReading(true);
    setFileError(null);
    try {
      const wav = decodeWav(await readFileBytes(file));
      if (token !== readToken.current) return;
      setLoaded({ fileName: file.name, wav });
      setName(irNameFromFileName(file.name));
      setOptions(DEFAULT_IR_OPTIONS);
    } catch (e) {
      if (token !== readToken.current) return;
      setFileError(e instanceof WavError
        ? e.message
        : 'That file could not be read. Pick another file.');
    } finally {
      if (token === readToken.current) setReading(false);
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    void takeFile(e.dataTransfer?.files?.[0]);
  }

  async function toggleHear() {
    if (playing) {
      player.current?.stop();
      return;
    }
    if (!ir) return;
    setHearError(null);
    player.current ??= createPreviewPlayer();
    setPlaying(true);
    try {
      await player.current.play(renderIrPreview(ir.samples), () => setPlaying(false));
    } catch {
      setPlaying(false);
      setHearError('Could not play the sound in this browser.');
    }
  }

  const slots = slotsState.status === 'ready' ? slotsState.slots : [];
  const chosen = slots.find((s) => s.slot === selected) ?? null;
  const occupied = chosen !== null && !chosen.empty;
  const cleanName = sanitizeIrName(name);

  function pickSlot(slot: number) {
    if (uploading) return;
    setSelected(slot);
    setUnderstood(false);
  }

  function onSlotKey(e: KeyboardEvent, index: number) {
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1
      : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (index + step + slots.length) % slots.length;
    pickSlot(slots[next].slot);
    slotRefs.current[next]?.focus();
  }

  let blocker: string | null = null;
  if (!connected) blocker = 'The pedal is not connected. Connect it to load an IR.';
  else if (!ir) blocker = 'Choose a WAV file first.';
  else if (ir.silent) blocker = 'This file is silent, so there is nothing to load. Pick another file.';
  else if (!cleanName) blocker = 'Give the IR a name.';
  else if (slotsState.status === 'loading') blocker = "Reading the pedal's IR names...";
  else if (slotsState.status === 'error') blocker = "The pedal's IR names could not be read, so a slot cannot be chosen.";
  else if (chosen === null) blocker = 'Choose a slot to load into.';
  else if (occupied && !understood) blocker = `Tick the box above to confirm replacing slot ${chosen.slot + 1}.`;

  async function startUpload() {
    if (blocker || !ir || chosen === null) return;
    const controller = new AbortController();
    aborter.current = controller;
    setUploading(true);
    setCancelling(false);
    setProgress({ sent: 0, total: 0 });
    player.current?.stop();
    let outcome: UserIrUploadResult;
    try {
      outcome = await upload(chosen.slot, cleanName, ir.samples, {
        signal: controller.signal,
        onProgress: (sent, total) => setProgress({ sent, total }),
      });
    } catch {
      outcome = {
        status: 'failed',
        message: 'The upload stopped because of an unexpected problem. Check the pedal, then try again.',
        nameNow: null,
        nameBefore: null,
      };
    }
    aborter.current = null;
    setResult(outcome);
    setUploading(false);
    void loadSlots(false);
  }

  function cancelUpload() {
    setCancelling(true);
    aborter.current?.abort();
  }

  function loadAnother() {
    setResult(null);
    setLoaded(null);
    setFileError(null);
    setName('');
    setOptions(DEFAULT_IR_OPTIONS);
    setUnderstood(false);
    setSelected((cur) => {
      const current = slots.find((s) => s.slot === cur);
      if (current && current.empty) return cur;
      return slots.find((s) => s.empty)?.slot ?? null;
    });
  }

  const pct = progress.total > 0 ? Math.round((progress.sent / progress.total) * 100) : 0;
  const lastFrameSent = progress.total > 0 && progress.sent >= progress.total;

  return (
    <div className="flex flex-col gap-4 min-w-0">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="font-mono-display text-sm font-bold tracking-wider uppercase" style={{ color: 'var(--text-primary)' }}>
            Load IR from WAV
          </h2>
          <p className="text-caption mt-1" style={secondary}>
            An IR is a short recording of a speaker cabinet. Pick a WAV file, check it, then choose
            which of the pedal&apos;s 20 User IR slots it goes into.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={uploading}
          aria-label="Close"
          title={uploading ? 'Press Cancel to stop the upload first, then close' : undefined}
          className="min-w-10 min-h-10 shrink-0 disabled:opacity-40"
          style={muted}
        >
          ✕
        </button>
      </div>

      {result ? (
        <ResultBox result={result} onAnother={loadAnother} onClose={onClose} />
      ) : (
        <>
          {/* 1. file */}
          <section
            aria-label="Choose a file"
            className="flex flex-col gap-2 rounded p-3"
            style={{
              border: `1px dashed ${dragging ? 'var(--accent)' : 'var(--border-active)'}`,
              background: dragging ? 'var(--glow-accent)' : undefined,
            }}
            onDragOver={(e) => { e.preventDefault(); if (!uploading) setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <h3 className={SECTION_LABEL} style={muted}>1. Choose a file</h3>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="secondary"
                className="min-h-10"
                disabled={uploading}
                onClick={() => fileInput.current?.click()}
              >
                Choose WAV file
              </Button>
              <span className="text-caption min-w-0 break-words" style={secondary}>
                {reading ? 'Reading...' : loaded ? loaded.fileName : 'or drop a .wav file here'}
              </span>
            </div>
            <input
              ref={fileInput}
              type="file"
              accept=".wav,audio/wav,audio/x-wav"
              aria-label="WAV file"
              className="hidden"
              tabIndex={-1}
              onChange={(e) => {
                void takeFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            {fileError && (
              <div
                role="alert"
                className="text-caption rounded p-2 break-words"
                style={{ border: '1px solid var(--accent-red)', background: 'var(--glow-red)', color: 'var(--text-primary)' }}
              >
                <span style={warnStyle} aria-hidden="true">⚠ </span>
                {fileError}
                <span className="block mt-1" style={secondary}>Pick another file.</span>
              </div>
            )}
          </section>

          {loaded && ir && (
            <>
              {/* 2. options */}
              <section aria-label="Options" className="flex flex-col gap-3">
                <h3 className={SECTION_LABEL} style={muted}>2. Options</h3>
                <div className="flex flex-col gap-1">
                  <label htmlFor="ir-name" className="text-caption" style={secondary}>
                    Name: the pedal shows this name
                  </label>
                  <input
                    id="ir-name"
                    type="text"
                    className={INPUT_CLASS}
                    value={name}
                    maxLength={USER_IR_NAME_MAX}
                    disabled={uploading}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => setName(filterName(e.target.value))}
                  />
                  <span className="text-caption" style={muted}>
                    {cleanName.length}/{USER_IR_NAME_MAX} characters, plain letters, numbers and symbols only
                  </span>
                </div>

                {loaded.wav.channels.length >= 2 && (
                  <div className="flex flex-col gap-1">
                    <label htmlFor="ir-channel" className="text-caption" style={secondary}>
                      Channel: this file has {loaded.wav.channels.length} channels, the pedal takes one
                    </label>
                    <select
                      id="ir-channel"
                      className={INPUT_CLASS}
                      value={options.channel}
                      disabled={uploading}
                      onChange={(e) => setOptions({ ...options, channel: e.target.value as IrChannel })}
                    >
                      <option value="left">Left</option>
                      <option value="right">Right</option>
                      <option value="mix">Mix of both</option>
                    </select>
                  </div>
                )}

                <label className="flex items-start gap-2 min-h-10 py-1 text-caption" style={secondary}>
                  <input
                    type="checkbox"
                    className="mt-0.5 w-5 h-5 shrink-0"
                    checked={options.trimStart}
                    disabled={uploading}
                    onChange={(e) => setOptions({ ...options, trimStart: e.target.checked })}
                  />
                  <span>Cut silence at the start</span>
                </label>
                <label className="flex items-start gap-2 min-h-10 py-1 text-caption" style={secondary}>
                  <input
                    type="checkbox"
                    className="mt-0.5 w-5 h-5 shrink-0"
                    checked={options.fadeOnTruncate}
                    disabled={uploading}
                    onChange={(e) => setOptions({ ...options, fadeOnTruncate: e.target.checked })}
                  />
                  <span>Soft fade-out when the end is cut off</span>
                </label>
                {ir.quiet && !options.makeLouder && (
                  <p role="note" className="text-caption" style={secondary}>
                    <strong>This IR is quiet:</strong> its highest peak is{' '}
                    {Math.abs(20 * Math.log10(ir.sourcePeak)).toFixed(1)} dB below full level.
                    Tick &quot;Make it louder&quot; below to add {ir.headroomDb.toFixed(1)} dB.
                  </p>
                )}
                <label className="flex items-start gap-2 min-h-10 py-1 text-caption" style={secondary}>
                  <input
                    type="checkbox"
                    className="mt-0.5 w-5 h-5 shrink-0"
                    checked={options.makeLouder}
                    disabled={uploading || ir.headroomDb < 0.05}
                    onChange={(e) => setOptions({ ...options, makeLouder: e.target.checked })}
                  />
                  <span>
                    Make it louder
                    {ir.headroomDb >= 0.05
                      ? `: raise it by ${ir.headroomDb.toFixed(1)} dB so its highest peak just fits`
                      : ' (not needed: this IR already uses the full range)'}
                  </span>
                </label>
              </section>

              {/* 3. summary */}
              <section aria-label="What will be written" className="flex flex-col gap-2">
                <h3 className={SECTION_LABEL} style={muted}>3. What will be written</h3>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-caption min-w-0" style={secondary}>
                  <dt style={muted}>File</dt>
                  <dd className="min-w-0 break-words">{loaded.fileName}</dd>
                  <dt style={muted}>Source</dt>
                  <dd className="min-w-0 break-words">
                    {loaded.wav.rate} Hz, {bitsText(loaded.wav)}, {loaded.wav.channels.length === 1 ? '1 channel' : `${loaded.wav.channels.length} channels`}, {msText(ir.sourceMs)}
                  </dd>
                  <dt style={muted}>Result</dt>
                  <dd className="min-w-0 break-words">
                    {USER_IR_SAMPLES} samples at {USER_IR_RATE} Hz ({msText((USER_IR_SAMPLES / USER_IR_RATE) * 1000)})
                  </dd>
                </dl>
                <ul className="list-disc pl-5 text-caption flex flex-col gap-0.5" style={secondary}>
                  {describeIrPlan(ir).map((line) => {
                    const warn = /^The file is silent|clipped\.$/.test(line);
                    return (
                      <li key={line} style={warn ? { ...warnStyle, fontWeight: 600 } : undefined}>
                        {warn && <span aria-hidden="true">⚠ </span>}
                        {line}
                      </li>
                    );
                  })}
                </ul>
                <IrPreview samples={ir.samples} />
                {canHear && !ir.silent && (
                  <div className="flex flex-col gap-1">
                    <Button
                      variant="secondary"
                      className="min-h-10 self-start"
                      disabled={uploading}
                      aria-pressed={playing}
                      onClick={() => void toggleHear()}
                    >
                      {playing ? 'Stop' : 'Hear it'}
                    </Button>
                    <span className="text-caption" style={muted}>
                      Plays a short test chord through this IR, here in your browser. Nothing is sent to the pedal.
                    </span>
                    {hearError && <span className="text-caption" role="alert" style={warnStyle}>{hearError}</span>}
                  </div>
                )}
              </section>
            </>
          )}
          {prepared.error && (
            <div role="alert" className="text-caption" style={warnStyle}>{prepared.error}</div>
          )}

          {/* 5. slot */}
          <section aria-label="Choose the slot" className="flex flex-col gap-2">
            <h3 className={SECTION_LABEL} style={muted}>{loaded ? '4' : '2'}. Choose the slot</h3>
            {slotsState.status === 'loading' && (
              <p className="text-caption" role="status" style={secondary}>Reading the pedal&apos;s IR names...</p>
            )}
            {slotsState.status === 'error' && (
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-caption" role="alert" style={warnStyle}>
                  The pedal did not answer, so its IR names could not be read.
                </p>
                <Button variant="secondary" className="min-h-10" onClick={() => void loadSlots(true)}>
                  Try again
                </Button>
              </div>
            )}
            {slotsState.status === 'ready' && (
              <div role="radiogroup" aria-label="User IR slot" className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {slots.map((s, i) => {
                  const isSel = s.slot === selected;
                  const tabbable = isSel || (selected === null && i === 0);
                  return (
                    <button
                      key={s.slot}
                      ref={(el) => { slotRefs.current[i] = el; }}
                      type="button"
                      role="radio"
                      aria-checked={isSel}
                      aria-label={`Slot ${s.slot + 1}, ${s.name}${s.empty ? ', empty' : ''}`}
                      tabIndex={tabbable ? 0 : -1}
                      disabled={uploading}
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
                      <span className="truncate flex-1">{s.name || '—'}</span>
                      {s.empty && <span className="shrink-0" style={muted}>empty</span>}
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
                    Slot {chosen.slot + 1} &quot;{chosen.name}&quot; will be replaced. The pedal cannot give an old IR
                    back, so it cannot be recovered. Save it from its source file first.
                  </>
                ) : (
                  <>Slot {chosen.slot + 1} is free.</>
                )}
              </div>
            )}
            {occupied && (
              <label className="flex items-start gap-2 min-h-10 py-1 text-caption" style={secondary}>
                <input
                  type="checkbox"
                  className="mt-0.5 w-5 h-5 shrink-0"
                  checked={understood}
                  disabled={uploading}
                  onChange={(e) => setUnderstood(e.target.checked)}
                />
                <span>I understand the old IR in slot {chosen.slot + 1} is gone for good</span>
              </label>
            )}
          </section>

          {/* 6. upload */}
          <section aria-label="Load" className="flex flex-col gap-2">
            {uploading ? (
              <>
                <div
                  role="progressbar"
                  aria-label="Upload progress"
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
                <Button
                  variant="danger"
                  className="min-h-10 self-start"
                  disabled={cancelling || lastFrameSent}
                  onClick={cancelUpload}
                >
                  Cancel
                </Button>
              </>
            ) : (
              <>
                <Button
                  className="min-h-10 w-full sm:w-auto sm:self-start break-words"
                  disabled={blocker !== null}
                  onClick={() => void startUpload()}
                >
                  {chosen === null
                    ? 'Load into a slot'
                    : occupied
                      ? `Replace "${chosen.name}" in slot ${chosen.slot + 1}`
                      : `Load into slot ${chosen.slot + 1}`}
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

function ResultBox({ result, onAnother, onClose }: {
  result: UserIrUploadResult;
  onAnother: () => void;
  onClose: () => void;
}) {
  const ok = result.status === 'done';
  const bad = result.status === 'failed' || result.status === 'cancelled';
  const icon = ok ? '✓' : bad ? '✕' : 'ℹ';
  const color = ok ? 'var(--accent-green)' : bad ? 'var(--accent-red)' : 'var(--text-secondary)';
  const heading = {
    done: 'Loaded',
    'done-unchecked': 'Loaded, not double-checked',
    failed: 'Not loaded',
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
        <Button className="min-h-10" onClick={onAnother}>Load another</Button>
        <Button variant="ghost" className="min-h-10" onClick={onClose}>Close</Button>
      </div>
    </div>
  );
}
