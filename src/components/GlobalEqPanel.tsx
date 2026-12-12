import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { EqDial } from '@/components/eq/EqDial';
import { EqGraph } from '@/components/eq/EqGraph';
import { EQ_LOOK, EQ_RANGES, fitRange } from '@/components/eq/eqGeometry';
import type { EqRange, EqSectionId } from '@/components/eq/eqGeometry';
import {
  EQ_SECTIONS,
  GLOBAL_EQ_LEVEL,
  eqCutIsOff,
  eqIsOn,
  eqValueName,
  formatEqFreq,
  formatEqGain,
  formatEqQ,
} from '@/core/globalEq';
import type { EqSection, GlobalEqState } from '@/core/globalEq';
import type { UseGlobalEqReturn } from '@/hooks/useGlobalEq';
import '@/components/eq/eq.css';

export interface GlobalEqPanelProps {
  connected: boolean;
  eq: UseGlobalEqReturn;
}

/** On/off of the two shelves that only the maker's editor shows. The app never writes them. */
const HIDDEN_SHELVES = [
  { on: 3, label: 'low shelf' },
  { on: 23, label: 'high shelf' },
];

function PowerIcon() {
  return (
    <svg viewBox="0 0 16 16" width={14} height={14} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden="true">
      <path d="M8 1.8v5.4M4.6 3.9a5.2 5.2 0 1 0 6.8 0" />
    </svg>
  );
}

interface ChipProps {
  section: EqSection;
  state: GlobalEqState;
  selected: boolean;
  onSelect: () => void;
  setValue: UseGlobalEqReturn['setValue'];
}

/** One section under the graph: what it is set to, its on/off, and a press to bring up its dials. */
function SectionChip({ section, state, selected, onSelect, setValue }: ChipProps) {
  const on = eqIsOn(state, section);
  const { color, mark } = EQ_LOOK[section.id];
  const freq = eqCutIsOff(state, section) ? 'Off' : formatEqFreq(state.values[section.freq]);
  return (
    <div
      className={`eq-chip ${on && !eqCutIsOff(state, section) ? '' : 'off'} ${selected ? 'selected' : ''}`}
      style={{ color }}
      role="group"
      aria-label={section.label}
    >
      <button type="button" className="eq-chip-select" aria-pressed={selected} onClick={onSelect}>
        <span className="eq-chip-mark" aria-hidden="true"><span>{mark}</span></span>
        <span className="eq-chip-text">
          {section.label}
          <span>{freq}</span>
          {section.gain !== undefined && <span>{formatEqGain(state.values[section.gain])}</span>}
        </span>
      </button>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={eqValueName(section.on)}
        title={on ? `Switch ${section.label} off` : `Switch ${section.label} on`}
        className="eq-power"
        onClick={() => setValue(section.on, on ? 0 : 1)}
      >
        <PowerIcon />
      </button>
    </div>
  );
}

const STATUS_STYLE: Record<UseGlobalEqReturn['status'], string> = {
  idle: 'text-text-muted',
  reading: 'text-text-secondary',
  writing: 'text-text-secondary',
  confirmed: 'text-accent-green',
  differs: 'text-accent-red',
  error: 'text-accent-red',
};

export function GlobalEqPanel({ connected, eq }: GlobalEqPanelProps) {
  const { state, status, message, read, setValue } = eq;
  const asked = useRef(false);
  const [selected, setSelected] = useState<EqSectionId>('band1');
  const [range, setRange] = useState<EqRange>(12);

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
    <p className="text-caption text-text-secondary">
      Applies to every patch. Not saved in a patch. It does not affect the USB audio output. Take care with big
      boosts: protect your hearing.
    </p>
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

  const { masterOn, values } = state;
  const busy = status === 'reading';
  const section = EQ_SECTIONS.find((s) => s.id === selected) ?? EQ_SECTIONS[0];
  const { color } = EQ_LOOK[section.id];
  const shownRange = fitRange(range, state);
  const shelves = HIDDEN_SHELVES.filter((s) => values[s.on] >= 0.5).map((s) => s.label);

  return (
    <div className="font-mono-display flex flex-col gap-3" aria-busy={busy}>
      {intro}

      <div className="theme-dark eq-unit">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
          {masterOn !== null && (
            <button
              type="button"
              role="switch"
              aria-checked={masterOn}
              aria-label="Global EQ on/off"
              onClick={() => eq.setMaster(!masterOn)}
              className={`min-h-9 rounded border px-3 flex items-center gap-2 text-label font-bold uppercase tracking-wider
                focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent
                ${masterOn ? 'border-accent bg-accent text-bg-primary' : 'border-border-active text-text-secondary hover:border-accent'}`}
            >
              <PowerIcon />
              {masterOn ? 'EQ is on' : 'EQ is off'}
            </button>
          )}
          {masterOn === false && (
            <p className="text-caption text-text-secondary">You can set it up now and switch it on when you&apos;re ready.</p>
          )}
          <div className="ml-auto flex items-center" role="group" aria-label="Graph range">
            {EQ_RANGES.map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={shownRange === r}
                onClick={() => setRange(r)}
                className={`min-h-9 px-2 text-label focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent
                  ${shownRange === r ? 'text-text-primary font-bold' : 'text-text-muted hover:text-text-primary'}`}
              >
                ±{r} dB
              </button>
            ))}
          </div>
        </div>

        <EqGraph
          state={state}
          before={eq.canRestore ? eq.before : null}
          range={range}
          selected={selected}
          onSelect={setSelected}
          setValue={setValue}
        />

        <div className="eq-strip">
          {EQ_SECTIONS.map((s) => (
            <SectionChip
              key={s.id}
              section={s}
              state={state}
              selected={s.id === selected}
              onSelect={() => setSelected(s.id)}
              setValue={setValue}
            />
          ))}
        </div>

        <div className="eq-values">
          <p className="eq-help for-mouse">
            {section.kind === 'peak'
              ? 'Drag a point to set frequency and gain. Turn the wheel over it, or drag the grips beside it, to set its width (Q). Double-click: 0 dB. Shift: slower.'
              : 'Drag the point left or right. Past the edge of the graph is Off. Shift: slower.'}
          </p>
          <p className="eq-help for-touch">
            {section.kind === 'peak'
              ? 'Drag a point to set frequency and gain. Drag the grips beside it to set its width (Q). Double tap: 0 dB.'
              : 'Drag the point left or right. Past the edge of the graph is Off.'}
          </p>
          <div role="group" aria-label={`${section.label} values`} className="eq-dials">
            <EqDial
              key={section.freq}
              index={section.freq}
              label="Freq"
              value={values[section.freq]}
              text={eqCutIsOff(state, section) ? 'Off' : formatEqFreq(values[section.freq])}
              color={color}
              setValue={setValue}
            />
            {section.gain !== undefined && (
              <EqDial
                key={section.gain}
                index={section.gain}
                label="Gain"
                value={values[section.gain]}
                text={formatEqGain(values[section.gain])}
                color={color}
                setValue={setValue}
              />
            )}
            {section.q !== undefined && (
              <EqDial
                key={section.q}
                index={section.q}
                label="Q"
                value={values[section.q]}
                text={formatEqQ(values[section.q])}
                color={color}
                setValue={setValue}
              />
            )}
          </div>
          <div className="eq-dials eq-level">
            <EqDial
              index={GLOBAL_EQ_LEVEL}
              label="Level"
              value={values[GLOBAL_EQ_LEVEL]}
              text={String(Math.round(values[GLOBAL_EQ_LEVEL]))}
              color="var(--accent)"
              setValue={setValue}
            />
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className={`flex-1 min-w-56 text-caption ${STATUS_STYLE[status]}`} data-status={status}>
          {status === 'confirmed' && <><b>Confirmed on the pedal</b>{' · '}</>}
          <span role="status" aria-live="polite">{message}</span>
        </div>
        <Button variant="ghost" size="sm" className="min-h-10" disabled={busy} onClick={() => void read()}>
          Read again
        </Button>
        <Button
          variant="secondary"
          size="sm"
          className="min-h-10"
          disabled={!eq.canRestore}
          title="The values the pedal had before this app changed anything this time"
          onClick={() => void eq.restore()}
        >
          Put back the values from before
        </Button>
      </div>

      <p className="text-caption text-text-muted">
        {eq.canRestore && 'Dashed line: the EQ before your changes. '}
        The curve is worked out from the values, not measured.
      </p>
      {shelves.length > 0 && (
        <p className="text-caption text-text-secondary">
          The pedal also has a {shelves.join(' and a ')} switched on, set in the maker&apos;s own editor. It isn&apos;t
          in this graph, and this app leaves it alone.
        </p>
      )}
    </div>
  );
}
