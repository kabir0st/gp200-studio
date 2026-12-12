import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { eqScaleOf } from '@/components/globalEqScale';
import type { EqScale } from '@/components/globalEqScale';
import {
  EQ_SECTIONS,
  GLOBAL_EQ_LEVEL,
  clampEqValue,
  eqCutIsOff,
  eqIsOn,
  eqSpecOf,
  eqValueName,
  formatEqFreq,
  formatEqGain,
  formatEqQ,
} from '@/core/globalEq';
import type { EqSection, GlobalEqState } from '@/core/globalEq';
import type { UseGlobalEqReturn } from '@/hooks/useGlobalEq';

export interface GlobalEqPanelProps {
  connected: boolean;
  eq: UseGlobalEqReturn;
}

const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';
const SMALL_BTN =
  `min-h-10 min-w-10 rounded border border-border-active text-text-secondary font-bold
   hover:border-accent hover:text-accent disabled:opacity-40 ${FOCUS}`;

/** The value as the pedal shows it. */
function valueText(index: number, state: GlobalEqState, section?: EqSection): string {
  const v = state.values[index];
  if (section && index === section.freq && eqCutIsOff(state, section)) return 'Off';
  switch (eqSpecOf(index)?.kind) {
    case 'freq':
      return formatEqFreq(v);
    case 'gain':
      return formatEqGain(v);
    case 'q':
      return formatEqQ(v);
    default:
      return String(Math.round(v));
  }
}

interface NumberEntryProps {
  index: number;
  name: string;
  value: number;
  isOff: boolean;
  /** The value that means OFF for a cut filter; undefined for everything else. */
  offValue?: number;
  onCommit: (value: number) => void;
}

/** Exact entry: typing is held back until Enter or leaving the box, so half a number is never sent. */
function NumberEntry({ index, name, value, isOff, offValue, onCommit }: NumberEntryProps) {
  const spec = eqSpecOf(index);
  const [draft, setDraft] = useState<string | null>(null);
  const shown = isOff ? '' : String(Number(value.toFixed(2)));

  const commit = () => {
    if (draft === null) return;
    const text = draft.trim();
    setDraft(null);
    if (text === '') return;
    if (offValue !== undefined && /^off$/i.test(text)) {
      onCommit(offValue);
      return;
    }
    const parsed = Number(text.replace(',', '.'));
    if (!Number.isFinite(parsed)) return;
    onCommit(clampEqValue(index, parsed));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') commit();
    if (event.key === 'Escape') setDraft(null);
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={`${name}, exact value${spec?.unit ? ` in ${spec.unit}` : ''}`}
      placeholder={isOff ? 'Off' : undefined}
      value={draft ?? shown}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={onKeyDown}
      className={`w-20 min-h-10 rounded border border-border-active bg-bg-input px-2 text-sm text-center
        text-text-primary tabular-nums ${FOCUS}`}
    />
  );
}

interface EqControlProps {
  index: number;
  label: string;
  state: GlobalEqState;
  section?: EqSection;
  setValue: (index: number, value: number) => void;
}

/** One value: its name and reading, a slider, and buttons plus a box for exact steps. */
function EqControl({ index, label, state, section, setValue }: EqControlProps) {
  const scale = eqScaleOf(index) as EqScale;
  const spec = eqSpecOf(index);
  const id = useId();
  const name = eqValueName(index);
  const value = state.values[index];
  const text = valueText(index, state, section);
  const isCut = section !== undefined && index === section.freq && section.kind !== 'peak';
  const isOff = isCut && text === 'Off';
  const position = scale.toPosition(value);

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-label uppercase tracking-wider text-text-muted">
          {label}
        </label>
        <b className="text-sm text-text-primary tabular-nums" data-testid={`value-${index}`}>
          {text}
        </b>
      </div>
      <div className="relative flex items-center">
        <input
          id={id}
          type="range"
          aria-label={name}
          aria-valuetext={text}
          min={scale.min}
          max={scale.max}
          step={scale.step}
          value={position}
          onChange={(event) => setValue(index, scale.toValue(Number(event.target.value)))}
          className={`w-full h-10 accent-accent ${FOCUS}`}
        />
        {scale.kind === 'gain' && (
          // the 0 dB mark
          <span aria-hidden="true" className="pointer-events-none absolute left-1/2 top-1/2 h-4 w-px -translate-y-1/2 bg-text-muted opacity-60" />
        )}
      </div>
      <div className="flex items-center justify-center gap-1">
        <button
          type="button"
          aria-label={`${name}, lower`}
          className={SMALL_BTN}
          onClick={() => setValue(index, scale.nudge(value, -1))}
        >
          −
        </button>
        <NumberEntry
          index={index}
          name={name}
          value={value}
          isOff={isOff}
          offValue={isCut ? (section?.kind === 'low-cut' ? spec?.min : spec?.max) : undefined}
          onCommit={(v) => setValue(index, v)}
        />
        <button
          type="button"
          aria-label={`${name}, higher`}
          className={SMALL_BTN}
          onClick={() => setValue(index, scale.nudge(value, 1))}
        >
          +
        </button>
        {spec?.unit && <span className="text-caption text-text-muted w-6">{spec.unit}</span>}
      </div>
    </div>
  );
}

interface OnOffProps {
  label: string;
  on: boolean;
  onToggle: () => void;
}

function OnOffSwitch({ label, on, onToggle }: OnOffProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onToggle}
      className={`min-h-10 min-w-16 rounded border px-3 text-label font-bold uppercase tracking-wider ${FOCUS}
        ${on ? 'border-accent bg-accent text-bg-primary' : 'border-border-active text-text-secondary hover:border-accent'}`}
    >
      {on ? 'On' : 'Off'}
    </button>
  );
}

function SectionCard({ section, state, setValue }: { section: EqSection; state: GlobalEqState; setValue: EqControlProps['setValue'] }) {
  const on = eqIsOn(state, section);
  return (
    <section
      aria-label={section.label}
      className="flex flex-col gap-3 rounded border border-border-subtle p-3 min-w-0"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-bold tracking-wider uppercase text-text-primary">{section.label}</h3>
        <OnOffSwitch label={eqValueName(section.on)} on={on} onToggle={() => setValue(section.on, on ? 0 : 1)} />
      </div>
      {/* A section that is off keeps working controls: dimmed, not locked. */}
      <div className={`flex flex-col gap-3 ${on ? '' : 'opacity-60'}`} data-dimmed={on ? undefined : 'true'}>
        <EqControl index={section.freq} label="Frequency" state={state} section={section} setValue={setValue} />
        {section.q !== undefined && (
          <EqControl index={section.q} label="Q" state={state} section={section} setValue={setValue} />
        )}
        {section.gain !== undefined && (
          <EqControl index={section.gain} label="Gain" state={state} section={section} setValue={setValue} />
        )}
      </div>
    </section>
  );
}

const STATUS_STYLE: Record<UseGlobalEqReturn['status'], string> = {
  idle: 'border-border-subtle text-text-muted',
  reading: 'border-border-subtle text-text-secondary',
  writing: 'border-border-active text-text-secondary',
  confirmed: 'border-accent-green text-accent-green',
  differs: 'border-accent-red text-accent-red',
  error: 'border-accent-red text-accent-red',
};

export function GlobalEqPanel({ connected, eq }: GlobalEqPanelProps) {
  const { state, status, message, read } = eq;
  const asked = useRef(false);

  // Ask the pedal once when this first shows connected with nothing loaded.
  useEffect(() => {
    if (!connected) {
      asked.current = false;
      return;
    }
    if (state === null && !asked.current) {
      asked.current = true;
      void read();
    }
  }, [connected, state, read]);

  const intro = (
    <div className="flex flex-col gap-1">
      <p className="font-bold tracking-wider uppercase text-text-primary text-sm">Global EQ · whole pedal</p>
      <p className="text-caption text-text-secondary">
        Applies to every patch. Not saved in a patch. It is the pedal&apos;s own Global EQ menu: it does not
        change the open patch and it does not affect the USB audio output.
      </p>
      <p className="text-caption text-text-secondary">
        Take care with big boosts: protect your hearing.
      </p>
    </div>
  );

  if (!connected) {
    return (
      <div className="font-mono-display flex flex-col gap-3">
        {intro}
        <p className="text-sm text-text-muted">
          The GP-200 is not connected. Connect it to read and change its Global EQ.
        </p>
      </div>
    );
  }

  if (state === null) {
    return (
      <div className="font-mono-display flex flex-col gap-3" aria-busy={status === 'reading'}>
        {intro}
        <p role="status" aria-live="polite" className="text-sm text-text-secondary">
          {status === 'reading' ? 'Reading…' : message || 'The Global EQ has not been read yet.'}
        </p>
        <div>
          <Button variant="secondary" size="sm" className="min-h-10" disabled={status === 'reading'} onClick={() => void read()}>
            Read from the pedal
          </Button>
        </div>
      </div>
    );
  }

  const masterOn = state.masterOn;
  const busy = status === 'reading';

  return (
    <div className="font-mono-display flex flex-col gap-4" aria-busy={busy}>
      {intro}

      <div
        className={`flex flex-wrap items-center gap-2 rounded border px-3 py-2 text-sm ${STATUS_STYLE[status]}`}
        data-status={status}
      >
        {status === 'confirmed' && <b>Confirmed on the pedal</b>}
        {status === 'writing' && <b>Sending to the pedal…</b>}
        <p role="status" aria-live="polite" className="m-0">
          {message}
        </p>
      </div>

      <div className="flex flex-col gap-3 rounded border border-border-subtle p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold tracking-wider uppercase text-text-primary">Global EQ</h3>
          {masterOn !== null && (
            <OnOffSwitch label="Global EQ on/off" on={masterOn} onToggle={() => eq.setMaster(!masterOn)} />
          )}
        </div>
        <EqControl index={GLOBAL_EQ_LEVEL} label="Level" state={state} setValue={eq.setValue} />
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
        {EQ_SECTIONS.map((section) => (
          <SectionCard key={section.id} section={section} state={state} setValue={eq.setValue} />
        ))}
      </div>

      <div className="flex flex-col gap-2 items-start">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" className="min-h-10" disabled={busy} onClick={() => void read()}>
            Read again
          </Button>
          <Button
            variant="secondary"
            size="sm"
            className="min-h-10"
            disabled={!eq.canRestore}
            onClick={() => void eq.restore()}
          >
            Put back the values from before
          </Button>
        </div>
        <p className="text-caption text-text-muted">
          &ldquo;Before&rdquo; means the values the pedal had before this app changed anything this time.
        </p>
      </div>
    </div>
  );
}
