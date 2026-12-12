import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { eqSpecOf, eqValueName } from '@/core/globalEq';
import { eqNudge, eqOffValue, eqTravelOf, eqValueAt, parseEqEntry } from './eqScale';
import { wheelNotches } from './wheel';

interface EqDialProps {
  index: number;
  label: string;
  value: number;
  /** The value as the pedal shows it. */
  text: string;
  color: string;
  setValue: (index: number, value: number) => void;
}

const SWEEP_DEG = 270;
const START_DEG = -135;
const RADIUS = 24;
/** Pixels of up and down drag for the whole travel, and how much slower Shift makes it. */
const DRAG_PX = 180;
const FINE_DRAG = 10;
/** A drag may run this far past the end of the travel: far enough to reach a cut's OFF. */
const OVERRUN = 0.06;

function at(travel: number, radius: number): [number, number] {
  const angle = ((START_DEG + SWEEP_DEG * travel) * Math.PI) / 180;
  return [32 + radius * Math.sin(angle), 32 - radius * Math.cos(angle)];
}

function arc(from: number, to: number): string {
  const [low, high] = from < to ? [from, to] : [to, from];
  const [x1, y1] = at(low, RADIUS);
  const [x2, y2] = at(high, RADIUS);
  const large = (high - low) * SWEEP_DEG > 180 ? 1 : 0;
  return `M${x1.toFixed(2)} ${y1.toFixed(2)}A${RADIUS} ${RADIUS} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

/** One value of the Global EQ: a dial to turn, and under it the value in a box to type in. */
export function EqDial({ index, label, value, text, color, setValue }: EqDialProps) {
  const spec = eqSpecOf(index);
  const name = eqValueName(index);
  const dialRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; y: number; travel: number } | null>(null);
  const [turning, setTurning] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);

  const travel = eqTravelOf(index, value);
  const origin = spec?.kind === 'gain' ? 0.5 : 0;
  const [px, py] = at(travel, RADIUS - 8);
  const [cx, cy] = at(travel, 5);

  const wheel = useRef<(event: WheelEvent) => void>(() => undefined);
  const carried = useRef(0);
  useEffect(() => {
    wheel.current = (event) => {
      event.preventDefault();
      const { notches, rest } = wheelNotches(event, carried.current);
      carried.current = rest;
      if (notches !== 0) setValue(index, eqNudge(index, value, notches, event.shiftKey));
    };
  });
  useEffect(() => {
    const dial = dialRef.current;
    if (!dial) return;
    const onWheel = (event: WheelEvent) => wheel.current(event);
    dial.addEventListener('wheel', onWheel, { passive: false });
    return () => dial.removeEventListener('wheel', onWheel);
  }, []);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
    let start = travel;
    const off = eqOffValue(index);
    if (off !== undefined && value === Math.fround(off)) start = off < 100 ? -0.03 : 1.03;
    drag.current = { pointerId: event.pointerId, y: event.clientY, travel: start };
    setTurning(true);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== event.pointerId || event.clientY === d.y) return;
    const moved = (d.y - event.clientY) / (DRAG_PX * (event.shiftKey ? FINE_DRAG : 1));
    d.travel = Math.min(1 + OVERRUN, Math.max(-OVERRUN, d.travel + moved));
    d.y = event.clientY;
    setValue(index, eqValueAt(index, d.travel));
  };
  const onPointerEnd = () => {
    drag.current = null;
    setTurning(false);
  };

  const onDialKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const steps: Record<string, number> = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 6, PageDown: -6 };
    if (event.key in steps) setValue(index, eqNudge(index, value, steps[event.key], event.shiftKey));
    else if (event.key === 'Home') setValue(index, eqValueAt(index, -1));
    else if (event.key === 'End') setValue(index, eqValueAt(index, 2));
    else return;
    event.preventDefault();
  };

  // Typing is held back until Enter or leaving the box, so half a number is never sent.
  const commit = () => {
    if (draft === null) return;
    const parsed = parseEqEntry(index, draft);
    setDraft(null);
    if (parsed !== null && draft !== text) setValue(index, parsed);
  };

  return (
    <div className="eq-dial" style={{ color }}>
      <span className="eq-dial-label" aria-hidden="true">{label}</span>
      <div
        ref={dialRef}
        role="slider"
        tabIndex={0}
        aria-label={name}
        aria-valuemin={spec?.min}
        aria-valuemax={spec?.max}
        aria-valuenow={Number(value.toFixed(2))}
        aria-valuetext={text}
        className={`eq-dial-knob ${turning ? 'turning' : ''}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onKeyDown={onDialKey}
        onDoubleClick={() => { if (spec?.kind === 'gain') setValue(index, 0); }}
      >
        <svg viewBox="0 0 64 64" width={64} height={64} aria-hidden="true">
          <path d={arc(0, 1)} className="track" />
          {Math.abs(travel - origin) > 0.004 && <path d={arc(origin, travel)} className="fill" />}
          <circle cx={32} cy={32} r={17} className="cap" />
          <line x1={cx} y1={cy} x2={px} y2={py} className="pointer" />
        </svg>
      </div>
      <input
        type="text"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="done"
        aria-label={`${name}, type a value${spec?.unit ? ` in ${spec.unit}` : ''}`}
        value={draft ?? text}
        onFocus={(event) => {
          setDraft(text);
          event.currentTarget.select();
        }}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            commit();
          } else if (event.key === 'Escape') {
            event.stopPropagation(); // cancels the typing, not the dialog around it
            setDraft(null);
          }
        }}
      />
    </div>
  );
}
