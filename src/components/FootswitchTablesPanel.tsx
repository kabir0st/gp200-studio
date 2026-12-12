import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { fsActionLabel } from '@/core/deviceSettings';
import {
  FS_MODE_NAMES,
  describeFsRecord,
  diffFsTables,
  fsMenuFor,
} from '@/core/footswitchTables';
import type {
  FsEdit,
  FsModeIndex,
  FsTables,
  FsWriteResult,
} from '@/core/footswitchTables';

export interface FootswitchTablesPanelProps {
  connected: boolean;
  read: () => Promise<FsTables>;
  write: (edits: FsEdit[], activeMode?: FsModeIndex | null) => Promise<FsWriteResult>;
  /** Told how many changes are unapplied, and 0 when the panel goes away. */
  onPendingChange?: (count: number) => void;
}

type Draft = Record<FsModeIndex, number[]>;
type Load = 'loading' | 'ready' | 'error';

const MODES: readonly FsModeIndex[] = [0, 1, 2];

/** Rows 0..15 are FS1..FS8 tap/hold pairs; 16..19 are the four combos. */
const FS_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8];
const COMBO_RECORDS = [16, 17, 18, 19];

function draftFrom(tables: FsTables): Draft {
  return {
    0: [...tables.tables[0].codes],
    1: [...tables.tables[1].codes],
    2: [...tables.tables[2].codes],
  };
}

/** A code as the player would read it; unknown codes keep their hex value. */
function codeName(code: number): string {
  const label = fsActionLabel(code);
  if (label.startsWith('0x')) return `Unknown (${label})`;
  return label;
}

function recordName(record: number): string {
  const info = describeFsRecord(record);
  if (info.kind === 'combo') return info.label;
  return `FS${info.fs} ${info.kind === 'tap' ? 'TAP' : 'HOLD'}`;
}

function modeName(mode: FsModeIndex): string {
  return FS_MODE_NAMES[mode];
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

interface Failure {
  message: string;
  lines: string[];
  rollback: string | null;
  /** The draft that failed, kept only so "Try again" can re-apply it. */
  retry: { draft: Draft; wantedMode: FsModeIndex | null } | null;
}

const SELECT_CLASSES =
  'w-full min-h-10 rounded px-2 py-1.5 text-sm bg-bg-input text-text-primary ' +
  'border border-border-active disabled:opacity-50';

interface ActionSelectProps {
  mode: FsModeIndex;
  record: number;
  base: number;
  value: number;
  ariaLabel: string;
  visibleLabel: string | null;
  onChange: (record: number, code: number) => void;
}

/** One action dropdown. Unknown codes stay in the list so they survive untouched. */
function ActionSelect({
  mode,
  record,
  base,
  value,
  ariaLabel,
  visibleLabel,
  onChange,
}: ActionSelectProps) {
  const items = fsMenuFor(record, base);
  const changed = value !== base;
  return (
    <div className="flex flex-col gap-1 min-w-0">
      {visibleLabel && (
        <span
          aria-hidden="true"
          className="sm:hidden text-label uppercase tracking-wider text-text-muted"
        >
          {visibleLabel}
        </span>
      )}
      <select
        aria-label={ariaLabel}
        value={value}
        data-mode={mode}
        data-record={record}
        onChange={(e) => onChange(record, Number(e.target.value))}
        className={SELECT_CLASSES}
      >
        {items.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </select>
      {changed && (
        <span className="text-caption text-accent">
          Changed (was {codeName(base)})
        </span>
      )}
    </div>
  );
}

interface RowShellProps {
  label: string;
  changed: boolean;
  children: React.ReactNode;
}

function RowShell({ label, changed, children }: RowShellProps) {
  // The left bar is the colour cue; the "Changed" text inside each select's
  // cell is the one that does not depend on colour.
  const edge = changed ? 'border-l-accent bg-bg-hover' : 'border-l-transparent';
  return (
    <div
      role="group"
      aria-label={label}
      data-changed={changed ? 'true' : 'false'}
      className={`grid grid-cols-1 sm:grid-cols-[5.5rem_1fr_1fr] gap-2 sm:gap-3 items-start
        rounded border border-border-subtle border-l-4 px-3 py-2.5 ${edge}`}
    >
      <span className="font-mono-display text-sm font-bold tracking-wider text-text-primary sm:pt-2">
        {label}
      </span>
      {children}
    </div>
  );
}

export function FootswitchTablesPanel({
  connected,
  read,
  write,
  onPendingChange,
}: FootswitchTablesPanelProps) {
  const [load, setLoad] = useState<Load>('loading');
  const [loadError, setLoadError] = useState('');
  const [tables, setTables] = useState<FsTables | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [wantedMode, setWantedMode] = useState<FsModeIndex | null>(null);
  const [selected, setSelected] = useState<FsModeIndex>(0);
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const radioRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // The host rebuilds `read` freely; only a connection change should re-read.
  const readRef = useRef(read);
  readRef.current = read;

  const adopt = useCallback((next: FsTables) => {
    setTables(next);
    setDraft(draftFrom(next));
    setWantedMode(null);
  }, []);

  const loadTables = useCallback(() => {
    let cancelled = false;
    setLoad('loading');
    setSuccess(false);
    setFailure(null);
    readRef
      .current()
      .then((next) => {
        if (cancelled) return;
        adopt(next);
        setSelected(next.activeMode ?? 0);
        setLoad('ready');
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(error instanceof Error ? error.message : 'The pedal did not answer.');
        setLoad('error');
      });
    return () => {
      cancelled = true;
    };
  }, [adopt]);

  useEffect(() => {
    if (!connected) return undefined;
    return loadTables();
  }, [connected, loadTables]);

  const pendingNow =
    tables && draft
      ? diffFsTables(tables, draft).length +
        (wantedMode !== null && wantedMode !== tables.activeMode ? 1 : 0)
      : 0;
  const reportRef = useRef(onPendingChange);
  reportRef.current = onPendingChange;
  useEffect(() => {
    reportRef.current?.(pendingNow);
  }, [pendingNow]);
  useEffect(() => () => reportRef.current?.(0), []);

  if (!connected) {
    return (
      <p className="font-mono-display text-sm text-text-secondary">
        Connect your GP-200 to see and edit its footswitches
      </p>
    );
  }

  if (load === 'loading' || !tables || !draft) {
    if (load === 'error') {
      return (
        <div role="alert" className="font-mono-display flex flex-col gap-3 items-start">
          <p className="text-sm text-accent-red">
            Could not read the footswitch tables from the pedal. {loadError}
          </p>
          <Button variant="secondary" size="sm" className="min-h-10" onClick={() => loadTables()}>
            Retry
          </Button>
        </div>
      );
    }
    return (
      <p role="status" className="font-mono-display text-sm text-text-secondary">
        Reading the footswitch tables from the pedal...
      </p>
    );
  }

  const edits = diffFsTables(tables, draft);
  const modePending = wantedMode !== null && wantedMode !== tables.activeMode;
  const pendingCount = edits.length + (modePending ? 1 : 0);
  const base = tables.tables[selected].codes;
  const current = draft[selected];

  function setCode(record: number, code: number) {
    setSuccess(false);
    setFailure(null);
    setDraft((prev) => {
      if (!prev) return prev;
      const next = [...prev[selected]];
      next[record] = code;
      return { ...prev, [selected]: next };
    });
  }

  function discard() {
    adopt(tables as FsTables);
    setSuccess(false);
    setFailure(null);
  }

  async function apply(baseTables: FsTables, wanted: Draft, mode: FsModeIndex | null) {
    const toWrite = diffFsTables(baseTables, wanted);
    const activeArg = mode !== null && mode !== baseTables.activeMode ? mode : undefined;
    setBusy(true);
    setSuccess(false);
    setFailure(null);
    let result: FsWriteResult;
    try {
      result = await write(toWrite, activeArg);
    } catch (error) {
      result = {
        ok: false,
        tables: null,
        notLanded: [],
        rolledBack: null,
        message: error instanceof Error ? error.message : 'The write did not complete.',
      };
    }
    setBusy(false);
    if (result.ok && result.tables) {
      adopt(result.tables);
      setSuccess(true);
      return;
    }
    const real = result.tables;
    if (real) adopt(real);
    const lines = result.notLanded.map((edit) => {
      const had = real ? `, pedal has ${codeName(real.tables[edit.mode].codes[edit.record])}` : '';
      return `${modeName(edit.mode)} ${recordName(edit.record)}: wanted ${codeName(edit.to)}${had}`;
    });
    let rollback: string | null = null;
    if (result.rolledBack === true) rollback = 'The pedal was put back as it was before the write.';
    if (result.rolledBack === false) {
      rollback =
        'The pedal could not be put back, so it may hold a mix of old and new settings.';
    }
    setFailure({
      message: result.message || 'The pedal did not accept the changes.',
      lines,
      rollback,
      // Retrying only makes sense when we can show what the pedal holds now.
      retry: real ? { draft: wanted, wantedMode: mode } : null,
    });
  }

  function onRadioKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let target = index;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') target = (index + 1) % 3;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') target = (index + 2) % 3;
    else if (event.key === 'Home') target = 0;
    else if (event.key === 'End') target = 2;
    else return;
    event.preventDefault();
    setSelected(MODES[target]);
    radioRefs.current[target]?.focus();
  }

  const activeMode = tables.activeMode;
  const showUseButton = selected !== activeMode && selected !== wantedMode;

  return (
    <div className="font-mono-display flex flex-col gap-4" aria-busy={busy}>
      <p className="text-caption text-text-muted">
        These settings belong to the whole pedal, not to this patch.
      </p>

      <fieldset disabled={busy} className="min-w-0 border-0 p-0 m-0 flex flex-col gap-4">
        <div
          role="radiogroup"
          aria-label="Footswitch table"
          className="grid grid-cols-3 gap-1 rounded border border-border-subtle p-1"
        >
          {MODES.map((mode, index) => {
            const on = mode === selected;
            return (
              <button
                key={mode}
                ref={(el) => {
                  radioRefs.current[index] = el;
                }}
                type="button"
                role="radio"
                aria-checked={on}
                tabIndex={on ? 0 : -1}
                onClick={() => setSelected(mode)}
                onKeyDown={(e) => onRadioKey(e, index)}
                className={`min-h-10 rounded text-label font-bold uppercase tracking-wider
                  ${on ? 'bg-accent text-bg-primary' : 'text-text-secondary hover:bg-bg-hover'}`}
              >
                {modeName(mode)}
              </button>
            );
          })}
        </div>

        <div className="flex flex-col gap-2 items-start">
          <p className="text-sm text-text-secondary">
            {activeMode === null
              ? 'The pedal did not say which mode it is in.'
              : `The pedal is in ${modeName(activeMode)} mode now`}
          </p>
          {modePending && wantedMode !== null && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-accent">
                Pending: switch the pedal to {modeName(wantedMode)} mode
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="min-h-10"
                onClick={() => setWantedMode(null)}
              >
                Cancel mode change
              </Button>
            </div>
          )}
          {showUseButton && (
            <Button
              variant="secondary"
              size="sm"
              className="min-h-10"
              onClick={() => setWantedMode(selected)}
            >
              Use {modeName(selected)} mode on the pedal
            </Button>
          )}
        </div>

        <div role="group" aria-label={`${modeName(selected)} footswitch actions`} className="flex flex-col gap-2">
          <div
            aria-hidden="true"
            className="hidden sm:grid grid-cols-[5.5rem_1fr_1fr] gap-3 px-3 text-label uppercase tracking-wider text-text-muted"
          >
            <span>Switch</span>
            <span>Tap</span>
            <span>Hold</span>
          </div>
          {FS_NUMBERS.map((fs) => {
            const tap = (fs - 1) * 2;
            const hold = tap + 1;
            return (
              <RowShell
                key={fs}
                label={`FS${fs}`}
                changed={current[tap] !== base[tap] || current[hold] !== base[hold]}
              >
                <ActionSelect
                  mode={selected}
                  record={tap}
                  base={base[tap]}
                  value={current[tap]}
                  ariaLabel={`FS${fs} tap action`}
                  visibleLabel="Tap"
                  onChange={setCode}
                />
                <ActionSelect
                  mode={selected}
                  record={hold}
                  base={base[hold]}
                  value={current[hold]}
                  ariaLabel={`FS${fs} hold action`}
                  visibleLabel="Hold"
                  onChange={setCode}
                />
              </RowShell>
            );
          })}
          <p className="text-label uppercase tracking-wider text-text-muted mt-2">
            Two switches together
          </p>
          {COMBO_RECORDS.map((record) => {
            const info = describeFsRecord(record);
            const label = info.kind === 'combo' ? info.label : `Combo ${record - 15}`;
            return (
              <RowShell key={record} label={label} changed={current[record] !== base[record]}>
                <ActionSelect
                  mode={selected}
                  record={record}
                  base={base[record]}
                  value={current[record]}
                  ariaLabel={`${label} action`}
                  visibleLabel={null}
                  onChange={setCode}
                />
              </RowShell>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            className="min-h-10"
            disabled={pendingCount === 0}
            onClick={() => void apply(tables, draft, wantedMode)}
          >
            {pendingCount === 0
              ? 'Apply'
              : `Apply ${pendingCount} ${plural(pendingCount, 'change', 'changes')}`}
          </Button>
          <Button
            variant="secondary"
            className="min-h-10"
            disabled={pendingCount === 0}
            onClick={discard}
          >
            Discard
          </Button>
        </div>
      </fieldset>

      {pendingCount > 0 && !busy && (
        <p className="text-caption text-text-muted">
          Unapplied changes are lost if you discard them when closing this.
        </p>
      )}
      {busy && (
        <p role="status" className="text-sm text-text-secondary">
          Writing to the pedal... then reading it back
        </p>
      )}
      {success && !busy && (
        <p role="status" className="text-sm text-accent-green">
          Written to the pedal and read back identical
        </p>
      )}
      {failure && !busy && (
        <div
          role="alert"
          className="rounded border border-accent-red p-3 flex flex-col gap-2 items-start text-sm text-text-primary"
        >
          <p className="font-bold">{failure.message}</p>
          {failure.lines.length > 0 && (
            <>
              <p>These did not land:</p>
              <ul className="list-disc pl-5">
                {failure.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </>
          )}
          {failure.rollback && <p>{failure.rollback}</p>}
          <p className="text-text-secondary">
            {failure.retry
              ? 'The tables above show what the pedal holds now. Your changes were cleared.'
              : 'The pedal could not be read back, so what it holds now is not known.'}
          </p>
          {failure.retry && (
            <Button
              variant="secondary"
              size="sm"
              className="min-h-10"
              onClick={() => {
                const retry = failure.retry;
                if (retry) void apply(tables, retry.draft, retry.wantedMode);
              }}
            >
              Try again
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
