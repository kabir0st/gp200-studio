// How a Global EQ slider maps onto the pedal's value for one float.
// Frequency and Q sliders are logarithmic (20 Hz..20 kHz on a straight line would put most of
// the useful range in the first few pixels); gain and level are straight lines.
// The cut filters have one extra slider position at their OFF end, as on the pedal.

import {
  EQ_FREQ_MAX,
  EQ_FREQ_MIN,
  EQ_HIGH_CUT_OFF,
  EQ_LOW_CUT_OFF,
  EQ_Q_MAX,
  EQ_Q_MIN,
  EQ_SECTIONS,
  clampEqValue,
  eqSpecOf,
} from '@/core/globalEq';

/** Slider positions across 20 Hz..20 kHz (three decades). */
export const FREQ_POSITIONS = 300;
/** Slider positions across Q 0.1..10 (two decades). */
export const Q_POSITIONS = 200;

export interface EqScale {
  kind: 'on' | 'freq' | 'q' | 'gain' | 'level';
  /** Range input bounds. */
  min: number;
  max: number;
  step: number;
  /** Slider position to the value for the pedal. */
  toValue: (position: number) => number;
  /** Value to slider position. */
  toPosition: (value: number) => number;
  /** One button press up or down, from `value`. */
  nudge: (value: number, direction: 1 | -1) => number;
}

const LOG_FREQ_SPAN = Math.log(EQ_FREQ_MAX / EQ_FREQ_MIN);
const LOG_Q_SPAN = Math.log(EQ_Q_MAX / EQ_Q_MIN);

function clampInt(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(n)));
}

function hzAt(position: number): number {
  return Math.round(EQ_FREQ_MIN * Math.exp((LOG_FREQ_SPAN * position) / FREQ_POSITIONS));
}

function positionOfHz(hz: number): number {
  const clamped = Math.min(EQ_FREQ_MAX, Math.max(EQ_FREQ_MIN, hz));
  return clampInt((FREQ_POSITIONS * Math.log(clamped / EQ_FREQ_MIN)) / LOG_FREQ_SPAN, 0, FREQ_POSITIONS);
}

/** The scale for one editable float index, or null for one the app does not edit. */
export function eqScaleOf(index: number): EqScale | null {
  const spec = eqSpecOf(index);
  if (!spec) return null;
  const section = EQ_SECTIONS.find((s) => s.freq === index);

  if (spec.kind === 'freq' && section) {
    // Low cut: position 0 is OFF, 1.. is 20 Hz..20 kHz. High cut: the last position is OFF.
    const lowOff = section.kind === 'low-cut';
    const highOff = section.kind === 'high-cut';
    const shift = lowOff ? 1 : 0;
    const max = FREQ_POSITIONS + (lowOff || highOff ? 1 : 0);
    const toValue = (p: number): number => {
      const pos = clampInt(p, 0, max);
      if (lowOff && pos === 0) return EQ_LOW_CUT_OFF;
      if (highOff && pos === max) return EQ_HIGH_CUT_OFF;
      return hzAt(pos - shift);
    };
    const toPosition = (v: number): number => {
      if (lowOff && v < EQ_FREQ_MIN) return 0;
      if (highOff && v > EQ_FREQ_MAX) return max;
      return positionOfHz(v) + shift;
    };
    return {
      kind: 'freq',
      min: 0,
      max,
      step: 1,
      toValue,
      toPosition,
      nudge: (v, dir) => toValue(clampInt(toPosition(v) + dir, 0, max)),
    };
  }

  if (spec.kind === 'q') {
    const toValue = (p: number): number =>
      clampEqValue(index, EQ_Q_MIN * Math.exp((LOG_Q_SPAN * clampInt(p, 0, Q_POSITIONS)) / Q_POSITIONS));
    const toPosition = (v: number): number =>
      clampInt((Q_POSITIONS * Math.log(Math.min(EQ_Q_MAX, Math.max(EQ_Q_MIN, v)) / EQ_Q_MIN)) / LOG_Q_SPAN, 0, Q_POSITIONS);
    return {
      kind: 'q',
      min: 0,
      max: Q_POSITIONS,
      step: 1,
      toValue,
      toPosition,
      nudge: (v, dir) => toValue(clampInt(toPosition(v) + dir, 0, Q_POSITIONS)),
    };
  }

  // gain and level (and on/off, which is not a slider): straight lines
  const coarse = spec.kind === 'gain' ? 0.5 : spec.step;
  return {
    kind: spec.kind,
    min: spec.min,
    max: spec.max,
    step: spec.step,
    toValue: (p) => clampEqValue(index, p),
    toPosition: (v) => v,
    nudge: (v, dir) => clampEqValue(index, v + dir * coarse),
  };
}
