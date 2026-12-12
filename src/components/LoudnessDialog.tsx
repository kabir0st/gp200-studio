import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import {
  LISTEN_CHOICES,
  useLoudnessMatch,
  type CurrentStep,
  type LoudnessCapture,
  type LoudnessMatchApi,
  type MeasuredSlot,
  type UseLoudnessMatchOptions,
  type WriteReport,
} from '@/hooks/useLoudnessMatch';
import type { MeasurementFlag } from '@/core/loudness';
import type { SlotWrite } from '@/core/patchBackup';
import type { SlotBatchProgress } from '@/core/slotBatch';
import type { GP200Preset } from '@/core/types';
import { SysExCodec } from '@/core/SysExCodec';

export interface LoudnessDialogProps {
  open: boolean;
  onClose: () => void;
  connected: boolean;
  slots: number[];
  /** Name of each slot's patch, for the list before anything is measured. */
  names: (string | null)[];
  currentSlot: number | null;
  activate: (slot: number) => Promise<void>;
  readPatch: (slot: number) => Promise<GP200Preset>;
  writeSlots: (writes: SlotWrite[], backup: boolean) => Promise<WriteReport | void>;
  capture: LoudnessCapture;
  /** The batch's own progress, shown while the new volumes are written. */
  bulkProgress: SlotBatchProgress | null;
  onCancelBulk: () => void;
  /** Pauses between steps; replaced by tests. */
  timing?: UseLoudnessMatchOptions['timing'];
  wait?: UseLoudnessMatchOptions['wait'];
}

const muted = { color: 'var(--text-muted)' } as const;
const secondary = { color: 'var(--text-secondary)' } as const;
const primary = { color: 'var(--text-primary)' } as const;
const warn = { color: 'var(--accent-red)' } as const;

const SECTION_LABEL = 'font-mono-display text-label uppercase tracking-wider';
const INPUT_CLASS =
  'min-h-10 bg-bg-primary border border-border-active rounded px-2 py-1.5 font-mono-display text-sm ' +
  'text-text-secondary disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1';
const BTN = 'min-h-10';

const slotLabel = (slot: number) => SysExCodec.slotToLabel(slot);
const lufs = (v: number | null) => (v === null || !Number.isFinite(v) ? '-' : `${v.toFixed(1)} LUFS`);
const dbText = (v: number) => `${v >= 0 ? '+' : '-'}${Math.abs(v).toFixed(1)} dB`;
const patchWord = (n: number) => (n === 1 ? '1 patch' : `${n} patches`);

const FLAG_TEXT: Record<MeasurementFlag, string> = {
  silent: 'Nothing was heard',
  'too-quiet': 'Too quiet',
  'too-short': 'Short recording',
  clipped: 'Clipped',
};

function flagsText(flags: MeasurementFlag[]): string {
  return flags.map((f) => FLAG_TEXT[f]).join(', ');
}

/** Meter reading, refreshed a few times a second. */
function useLevel(getLevel: () => number, on: boolean): number {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    if (!on) {
      setLevel(0);
      return;
    }
    const timer = setInterval(() => setLevel(getLevel()), 80);
    return () => clearInterval(timer);
  }, [getLevel, on]);
  return level;
}

function Meter({ level, label }: { level: number; label: string }) {
  const pct = Math.round(level * 100);
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      className="h-3 w-full rounded overflow-hidden"
      style={{ background: 'var(--bg-primary)', border: '1px solid var(--border-subtle)' }}
    >
      <div
        className="h-full"
        style={{ width: `${pct}%`, background: level > 0.95 ? 'var(--accent-red)' : 'var(--accent-green)' }}
      />
    </div>
  );
}

/**
 * Match the loudness of several patches by listening to the pedal's USB return
 * while the player plays the same thing on each one, then moving each patch's
 * own Volume. The patches' volumes are the only thing that is written.
 */
export function LoudnessDialog(props: LoudnessDialogProps) {
  const closeRef = useRef<() => void>(() => {});
  const handleClose = useCallback(() => closeRef.current(), []);
  return (
    <Dialog
      open={props.open}
      onClose={handleClose}
      title="Match loudness"
      maxWidth="max-w-3xl"
      padding="p-3 sm:p-5"
      closeOnOverlayClick={false}
    >
      {props.open && <LoudnessBody {...props} closeRef={closeRef} />}
    </Dialog>
  );
}

function LoudnessBody({
  onClose, connected, slots, names, currentSlot, activate, readPatch, writeSlots, capture,
  bulkProgress, onCancelBulk, closeRef, timing, wait,
}: LoudnessDialogProps & { closeRef: MutableRefObject<() => void> }) {
  const m = useLoudnessMatch({ slots, connected, activate, readPatch, currentSlot, writeSlots, capture, timing, wait });
  const { phase, verifying } = m;

  const finish = () => {
    m.release();
    onClose();
  };
  useEffect(() => {
    closeRef.current = () => {
      if (phase === 'applying') return;
      if (phase === 'measuring' || verifying) {
        m.cancel();
        return;
      }
      m.release();
      onClose();
    };
  });

  const stepNo = phase === 'setup' ? 1 : phase === 'measuring' ? 2 : phase === 'planned' || phase === 'applying' ? 3 : 4;

  return (
    <div className="flex flex-col gap-4 min-w-0">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="font-mono-display text-sm font-bold tracking-wider uppercase" style={primary}>
            Match loudness
          </h2>
          <p className="text-caption mt-1" style={secondary}>
            Step {stepNo} of 4: {['Set up', 'Listen', 'Check the plan', 'Done'][stepNo - 1]}
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="min-w-10 min-h-10 shrink-0 disabled:opacity-40"
          aria-label="Close"
          disabled={phase === 'applying'}
          onClick={() => closeRef.current()}
        >
          ✕
        </Button>
      </div>

      {phase === 'setup' && <SetupStep m={m} names={names} />}
      {phase === 'measuring' && <MeasuringStep m={m} />}
      {(phase === 'planned') && <PlanStep m={m} onApply={(backup) => void m.apply(backup)} />}
      {phase === 'applying' && <ApplyingStep progress={bulkProgress} onCancel={() => { m.cancel(); onCancelBulk(); }} />}
      {phase === 'done' && <DoneStep m={m} onClose={finish} />}
    </div>
  );
}

// ---- setup

function SetupStep({ m, names }: { m: LoudnessMatchApi; names: (string | null)[] }) {
  const level = useLevel(m.getLevel, m.audioLabel !== null);
  return (
    <div className="flex flex-col gap-4">
      <section aria-label="Patches to match" className="flex flex-col gap-1">
        <h3 className={SECTION_LABEL} style={muted}>Patches to match ({m.slotList.length})</h3>
        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 text-caption max-h-40 overflow-y-auto" style={secondary}>
          {m.slotList.map((slot) => (
            <li key={slot} className="truncate">
              <span style={muted}>{slotLabel(slot)}</span> {names[slot] ?? '(not read yet)'}
            </li>
          ))}
        </ul>
        {m.refusal && <p role="alert" className="text-caption" style={warn}>{m.refusal}</p>}
      </section>

      <section aria-label="Listening time" className="flex flex-col gap-1">
        <label htmlFor="loud-seconds" className={SECTION_LABEL} style={muted}>Listen to each patch for</label>
        <select
          id="loud-seconds"
          className={`${INPUT_CLASS} self-start`}
          value={m.listenSeconds}
          onChange={(e) => m.setListenSeconds(Number(e.target.value))}
        >
          {LISTEN_CHOICES.map((s) => <option key={s} value={s}>{s} seconds</option>)}
        </select>
      </section>

      <section aria-label="Audio" className="flex flex-col gap-2">
        <h3 className={SECTION_LABEL} style={muted}>Audio from the GP-200</h3>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="secondary"
            className={BTN}
            disabled={m.audioBusy || m.audioLabel !== null}
            onClick={() => void m.connectAudio()}
          >
            {m.audioBusy ? 'CONNECTING...' : m.audioLabel ? 'CONNECTED' : 'CONNECT AUDIO'}
          </Button>
          {m.audioLabel && (
            <span className="text-caption min-w-0 break-words" style={secondary} role="status">
              Listening to: {m.audioLabel}
            </span>
          )}
        </div>
        {m.audioError && <p role="alert" className="text-caption break-words" style={warn}>{m.audioError}</p>}
        {m.audioLabel && (
          <div className="flex flex-col gap-1">
            <Meter level={level} label="Input level" />
            <span className="text-caption" style={muted}>Play a few notes: the bar should move.</span>
          </div>
        )}
      </section>

      <section aria-label="How it works" className="flex flex-col gap-1 text-caption" style={secondary}>
        <h3 className={SECTION_LABEL} style={muted}>Before you start</h3>
        <ul className="list-disc pl-5 flex flex-col gap-1">
          <li>Play the same thing on every patch, for the whole recording: a chord strum, then a few notes.</li>
          <li>Do not touch the pedal&apos;s volume while this runs.</li>
          <li>
            The numbers are relative: they depend on the pedal&apos;s USB return and on how you play, not on your amp or speakers.
          </li>
          <li>LUFS is a loudness number: higher (closer to 0) is louder.</li>
          <li>Nothing is changed on the pedal until you press APPLY.</li>
        </ul>
      </section>

      <div className="flex flex-wrap gap-2">
        <Button className={BTN} disabled={m.refusal !== null || m.audioLabel === null} onClick={m.start}>
          START
        </Button>
      </div>
    </div>
  );
}

// ---- measuring

const STAGE_TEXT = {
  settling: 'Selecting the patch...',
  'get-ready': 'Get ready',
  recording: 'Play now',
} as const;

function StepPanel({ step, m }: { step: CurrentStep | null; m: LoudnessMatchApi }) {
  const level = useLevel(m.getLevel, step !== null);
  if (!step) return <p role="status" className="text-caption" style={secondary}>Finishing...</p>;
  return (
    <div className="flex flex-col gap-2 rounded p-3" style={{ border: '1px solid var(--border-active)' }}>
      <p className="font-mono-display text-sm" style={primary}>
        {slotLabel(step.slot)} {step.name ?? ''}
      </p>
      <p role="status" aria-live="polite" className="text-sm" style={primary}>
        {STAGE_TEXT[step.stage]}
        {step.stage !== 'settling' && `: ${step.secondsLeft} s`}
      </p>
      <progress className="w-full" max={step.total} value={step.index - 1} aria-label="Progress" />
      <span className="text-caption" style={muted}>Patch {step.index} of {step.total}</span>
      <Meter level={level} label="Input level" />
      <div className="flex flex-wrap gap-2">
        {!m.verifying && <Button variant="secondary" className={BTN} onClick={() => m.skip(step.slot)}>SKIP</Button>}
        {!m.verifying && <Button variant="secondary" className={BTN} onClick={() => m.redo(step.slot)}>REDO</Button>}
        <Button variant="danger" className={BTN} onClick={m.cancel}>CANCEL</Button>
      </div>
    </div>
  );
}

function resultText(r: MeasuredSlot, current: boolean): string {
  if (current) return 'Listening...';
  switch (r.state) {
    case 'pending': return 'Waiting';
    case 'skipped': return 'Skipped';
    case 'failed': return r.error ?? 'Failed';
    default: {
      const flags = flagsText(r.flags);
      return r.loudness === null ? flags || 'Nothing was heard' : `${lufs(r.loudness)}${flags ? ` (${flags})` : ''}`;
    }
  }
}

function ResultsList({ m }: { m: LoudnessMatchApi }) {
  return (
    <ul aria-label="Results so far" className="flex flex-col gap-1">
      {m.rows.map((r) => {
        const current = m.step?.slot === r.slot;
        const icon = r.flags.length > 0 || r.state === 'failed' ? '⚠ ' : r.state === 'measured' ? '✓ ' : '';
        return (
          <li key={r.slot} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption min-h-10" style={secondary}>
            <span className="font-mono-display" style={muted}>{slotLabel(r.slot)}</span>
            <span className="min-w-0 flex-1 break-words">{r.name || '...'}</span>
            <span>{icon}{resultText(r, current)}</span>
            {!current && r.state === 'pending' && (
              <Button variant="ghost" size="sm" className={BTN} aria-label={`Skip ${slotLabel(r.slot)}`} onClick={() => m.skip(r.slot)}>SKIP</Button>
            )}
            {!current && r.state !== 'pending' && (
              <Button variant="ghost" size="sm" className={BTN} aria-label={`Redo ${slotLabel(r.slot)}`} onClick={() => m.redo(r.slot)}>REDO</Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function MeasuringStep({ m }: { m: LoudnessMatchApi }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-caption" style={secondary}>
        Play the same thing on every patch: a chord strum, then a few notes. Do not touch the pedal.
      </p>
      <StepPanel step={m.step} m={m} />
      <ResultsList m={m} />
    </div>
  );
}

// ---- plan

function TargetChooser({ m }: { m: LoudnessMatchApi }) {
  const usable = m.plan?.rows.filter((r) => r.loudness !== null && r.status !== 'skipped') ?? [];
  const [typed, setTyped] = useState('-23');
  const mode = m.mode;
  const pickKind = (kind: string) => {
    if (kind === 'median') m.setMode({ kind: 'median' });
    else if (kind === 'reference') {
      const first = usable[0];
      m.setMode({ kind: 'reference', slot: first ? first.slot : -1 });
    } else m.setMode({ kind: 'custom', lufs: Number(typed) });
  };
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className={SECTION_LABEL} style={muted}>Make every patch as loud as</legend>
      <div role="radiogroup" aria-label="Target loudness" className="flex flex-col gap-1">
        <label className="flex items-center gap-2 min-h-10 text-caption" style={secondary}>
          <input type="radio" name="loud-target" className="w-5 h-5" checked={mode.kind === 'median'} onChange={() => pickKind('median')} />
          The middle of the patches (median)
        </label>
        <label className="flex flex-wrap items-center gap-2 min-h-10 text-caption" style={secondary}>
          <input type="radio" name="loud-target" className="w-5 h-5" checked={mode.kind === 'reference'} onChange={() => pickKind('reference')} />
          One patch
          <select
            aria-label="Reference patch"
            className={INPUT_CLASS}
            disabled={mode.kind !== 'reference'}
            value={mode.kind === 'reference' ? mode.slot : ''}
            onChange={(e) => m.setMode({ kind: 'reference', slot: Number(e.target.value) })}
          >
            {usable.map((r) => <option key={r.slot} value={r.slot}>{slotLabel(r.slot)} {r.name}</option>)}
          </select>
        </label>
        <label className="flex flex-wrap items-center gap-2 min-h-10 text-caption" style={secondary}>
          <input type="radio" name="loud-target" className="w-5 h-5" checked={mode.kind === 'custom'} onChange={() => pickKind('custom')} />
          A number
          <input
            type="number"
            aria-label="Target in LUFS"
            className={`${INPUT_CLASS} w-24`}
            step="0.5"
            min={-60}
            max={-10}
            value={typed}
            disabled={mode.kind !== 'custom'}
            onChange={(e) => {
              setTyped(e.target.value);
              m.setMode({ kind: 'custom', lufs: e.target.value === '' ? NaN : Number(e.target.value) });
            }}
          />
          LUFS (-60 to -10)
        </label>
      </div>
    </fieldset>
  );
}

function PlanStep({ m, onApply }: { m: LoudnessMatchApi; onApply: (backup: boolean) => void }) {
  const [backup, setBackup] = useState(true);
  const plan = m.plan;
  if (!plan) return null;
  const canApply = plan.target !== null && plan.changeCount > 0;
  const failed = m.rows.filter((r) => r.state === 'failed' || r.state === 'skipped');
  return (
    <div className="flex flex-col gap-3">
      <TargetChooser m={m} />
      <p role="status" className="text-sm" style={primary}>
        {plan.target !== null ? `Target: ${lufs(plan.target)}. ` : ''}
        {plan.targetNote && <span style={warn}>{plan.targetNote}. </span>}
        {plan.target !== null && `${patchWord(plan.changeCount)} will change.`}
      </p>

      <div className="overflow-x-auto">
        <table className="w-full text-caption min-w-[34rem]" style={secondary}>
          <caption className="sr-only">Planned volume changes</caption>
          <thead>
            <tr className="text-left" style={muted}>
              <th scope="col" className="py-1 pr-2">Patch</th>
              <th scope="col" className="py-1 pr-2">Loudness</th>
              <th scope="col" className="py-1 pr-2">Volume</th>
              <th scope="col" className="py-1 pr-2">Change</th>
              <th scope="col" className="py-1 pr-2">Predicted</th>
              <th scope="col" className="py-1 pr-2">Notes</th>
              <th scope="col" className="py-1"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {plan.rows.map((r) => (
              <tr key={r.slot} style={{ opacity: r.status === 'skipped' ? 0.55 : 1, borderTop: '1px solid var(--border-subtle)' }}>
                <th scope="row" className="py-1 pr-2 text-left font-normal">
                  <span className="font-mono-display" style={muted}>{slotLabel(r.slot)}</span> {r.name}
                </th>
                <td className="py-1 pr-2">{lufs(r.loudness)}</td>
                <td className="py-1 pr-2">
                  {r.status === 'change' ? `${r.volume} → ${r.newVolume}` : r.volume}
                </td>
                <td className="py-1 pr-2">
                  {r.status === 'change' ? `${r.deltaDb >= 0 ? '▲' : '▼'} ${dbText(r.deltaDb)}` : r.status === 'skipped' ? 'Skipped' : 'No change'}
                </td>
                <td className="py-1 pr-2">{r.status === 'change' ? lufs(r.predicted) : '-'}</td>
                <td className="py-1 pr-2">
                  {r.notes.map((n) => <div key={n}><span aria-hidden="true">⚠ </span>{n}</div>)}
                  {r.flags.length > 0 && r.status !== 'skipped' && <div>{flagsText(r.flags)}</div>}
                </td>
                <td className="py-1">
                  <Button variant="ghost" size="sm" className={BTN} aria-label={`Measure ${slotLabel(r.slot)} again`} onClick={() => m.redo(r.slot)}>
                    MEASURE AGAIN
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {failed.length > 0 && (
        <ul className="text-caption flex flex-col gap-0.5" style={secondary}>
          {failed.map((r) => (
            <li key={r.slot}>
              <span aria-hidden="true">⚠ </span>{slotLabel(r.slot)}: {r.state === 'skipped' ? 'skipped, left alone' : r.error}
            </li>
          ))}
        </ul>
      )}

      <label className="flex items-start gap-2 min-h-10 py-1 text-caption" style={secondary}>
        <input type="checkbox" className="mt-0.5 w-5 h-5 shrink-0" checked={backup} onChange={(e) => setBackup(e.target.checked)} />
        DOWNLOAD A BACKUP FIRST
      </label>
      <p className="text-caption" style={muted}>
        Only each patch&apos;s Volume is changed. Writing takes about two seconds per patch.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button className={BTN} disabled={!canApply} onClick={() => onApply(backup)}>APPLY</Button>
      </div>
    </div>
  );
}

// ---- applying

function ApplyingStep({ progress, onCancel }: { progress: SlotBatchProgress | null; onCancel: () => void }) {
  return (
    <div className="flex flex-col gap-3">
      <p role="status" aria-live="polite" className="text-sm" style={primary}>
        {progress ? `${progress.phase} ${progress.done}/${progress.total}...` : 'Checking the patches...'}
      </p>
      {progress && <progress className="w-full" max={progress.total} value={progress.done} aria-label="Progress" />}
      <div>
        <Button variant="danger" className={BTN} onClick={onCancel}>CANCEL</Button>
      </div>
    </div>
  );
}

// ---- done

function DoneStep({ m, onClose }: { m: LoudnessMatchApi; onClose: () => void }) {
  const out = m.outcome;
  return (
    <div className="flex flex-col gap-3">
      {out && (
        <p
          role={out.complete ? 'status' : 'alert'}
          className="text-caption rounded p-2 break-words"
          style={{
            border: `1px solid ${out.complete ? 'var(--accent-green)' : 'var(--accent-red)'}`,
            ...primary,
          }}
        >
          <span aria-hidden="true">{out.complete ? '✓ ' : '⚠ '}</span>{out.message}
        </p>
      )}
      {m.verifying && <StepPanel step={m.step} m={m} />}
      {m.verifyRows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-caption min-w-[28rem]" style={secondary}>
            <caption className="sr-only">Loudness after the change</caption>
            <thead>
              <tr className="text-left" style={muted}>
                <th scope="col" className="py-1 pr-2">Patch</th>
                <th scope="col" className="py-1 pr-2">Before</th>
                <th scope="col" className="py-1 pr-2">Target</th>
                <th scope="col" className="py-1 pr-2">Now</th>
                <th scope="col" className="py-1">Off by</th>
              </tr>
            </thead>
            <tbody>
              {m.verifyRows.map((r) => (
                <tr key={r.slot} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                  <th scope="row" className="py-1 pr-2 text-left font-normal">
                    <span className="font-mono-display" style={muted}>{slotLabel(r.slot)}</span> {r.name}
                  </th>
                  <td className="py-1 pr-2">{lufs(r.before)}</td>
                  <td className="py-1 pr-2">{lufs(r.target)}</td>
                  <td className="py-1 pr-2">{lufs(r.after)}</td>
                  <td className="py-1">{r.residual === null ? '-' : `${Math.abs(r.residual) > 1 ? '⚠ ' : '✓ '}${dbText(r.residual)}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {m.canVerify && !m.verifying && (
        <p className="text-caption" style={muted}>
          To check, play the same thing on each patch again.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {m.canVerify && (
          <Button variant="secondary" className={BTN} disabled={m.verifying} onClick={m.verify}>CHECK THE RESULT</Button>
        )}
        <Button className={BTN} disabled={m.verifying} onClick={onClose}>DONE</Button>
      </div>
    </div>
  );
}
