// How a Global EQ value maps onto the travel of a dial, and how far one step moves it.
// Frequency and Q are logarithmic (on a straight line most of 20 Hz..20 kHz would be in the last few
// degrees); gain and level are straight. A cut has its OFF just past the end of its travel.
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

/** How far past its end a cut has to be turned (as a part of the whole travel) to be OFF. */
export const OFF_MARGIN = 0.02;

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const logAt = (t: number, min: number, max: number) => min * (max / min) ** t;
const logPos = (v: number, min: number, max: number) => Math.log(v / min) / Math.log(max / min);

/** The float that means OFF for this index, when it is the frequency of a cut. */
export function eqOffValue(index: number): number | undefined {
  const section = EQ_SECTIONS.find((s) => s.freq === index);
  if (section?.kind === 'low-cut') return EQ_LOW_CUT_OFF;
  if (section?.kind === 'high-cut') return EQ_HIGH_CUT_OFF;
  return undefined;
}

/** Where a value sits on its travel, 0 to 1. */
export function eqTravelOf(index: number, value: number): number {
  const spec = eqSpecOf(index);
  if (!spec) return 0;
  if (spec.kind === 'freq') return clamp(logPos(Math.max(value, 1), EQ_FREQ_MIN, EQ_FREQ_MAX), 0, 1);
  if (spec.kind === 'q') return clamp(logPos(Math.max(value, 0.001), EQ_Q_MIN, EQ_Q_MAX), 0, 1);
  return clamp((value - spec.min) / (spec.max - spec.min), 0, 1);
}

/** The value at a place on the travel. Past the end, a cut is OFF and everything else stays at its limit. */
export function eqValueAt(index: number, travel: number): number {
  const spec = eqSpecOf(index);
  if (!spec) throw new RangeError(`Global EQ value ${index} is not one the app edits`);
  const off = eqOffValue(index);
  if (off === EQ_LOW_CUT_OFF && travel < -OFF_MARGIN) return off;
  if (off === EQ_HIGH_CUT_OFF && travel > 1 + OFF_MARGIN) return off;
  const t = clamp(travel, 0, 1);
  if (spec.kind === 'freq') return clampEqValue(index, logAt(t, EQ_FREQ_MIN, EQ_FREQ_MAX));
  if (spec.kind === 'q') return clampEqValue(index, logAt(t, EQ_Q_MIN, EQ_Q_MAX));
  return clampEqValue(index, spec.min + t * (spec.max - spec.min));
}

const STEP = {
  freq: { coarse: 2 ** (1 / 12), fine: 2 ** (1 / 96) },
  q: { coarse: 1.1, fine: 1.02 },
  gain: { coarse: 0.5, fine: 0.1 },
  level: { coarse: 1, fine: 1 },
  on: { coarse: 1, fine: 1 },
} as const;

/** `steps` wheel notches or key presses from `value`. Always moves at least one step the pedal can hold. */
export function eqNudge(index: number, value: number, steps: number, fine = false): number {
  const spec = eqSpecOf(index);
  if (!spec || steps === 0) return value;
  const size = STEP[spec.kind][fine ? 'fine' : 'coarse'];
  if (spec.kind !== 'freq' && spec.kind !== 'q') return clampEqValue(index, value + steps * size);
  const off = eqOffValue(index);
  // Coming back from OFF lands on the end of the real range, and one step past that end is OFF again.
  if (off === EQ_LOW_CUT_OFF && value < EQ_FREQ_MIN) return steps > 0 ? EQ_FREQ_MIN : value;
  if (off === EQ_HIGH_CUT_OFF && value > EQ_FREQ_MAX) return steps < 0 ? EQ_FREQ_MAX : value;
  const turned = value * size ** steps;
  const moved = steps > 0 ? Math.max(turned, value + spec.step) : Math.min(turned, value - spec.step);
  if (off !== undefined) {
    if (value <= EQ_FREQ_MIN && steps < 0 && off === EQ_LOW_CUT_OFF) return off;
    if (value >= EQ_FREQ_MAX && steps > 0 && off === EQ_HIGH_CUT_OFF) return off;
    return clampEqValue(index, clamp(moved, EQ_FREQ_MIN, EQ_FREQ_MAX));
  }
  return clampEqValue(index, moved);
}

/** What a player typed, as a value for the pedal: "314", "1.5k", "1,5 kHz", "-3 dB", "off". null if it isn't one. */
export function parseEqEntry(index: number, text: string): number | null {
  const spec = eqSpecOf(index);
  const s = text.trim().toLowerCase().replace(',', '.').replace('−', '-');
  if (!spec || s === '') return null;
  if (s === 'off') return eqOffValue(index) ?? null;
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+))\s*(k?)\s*(?:hz|db)?$/.exec(s);
  if (!match) return null;
  const n = Number(match[1]) * (match[2] && spec.kind === 'freq' ? 1000 : 1);
  if (!Number.isFinite(n)) return null;
  // A number typed for a cut stays a real frequency; OFF has its own word.
  return clampEqValue(index, spec.kind === 'freq' ? clamp(n, EQ_FREQ_MIN, EQ_FREQ_MAX) : n);
}
