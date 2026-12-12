// Where things are on the EQ graph: 20 Hz..20 kHz across on a log scale, dB up and down around 0.
import {
  EQ_FREQ_MAX,
  EQ_FREQ_MIN,
  EQ_SECTIONS,
  eqCutIsOff,
  formatEqFreq,
  formatEqGain,
  formatEqQ,
} from '@/core/globalEq';
import type { EqSection, GlobalEqState } from '@/core/globalEq';
import { EQ_CUT_Q } from '@/core/eqCurve';

export type EqSectionId = EqSection['id'];
export const EQ_RANGES = [6, 12, 24] as const;
export type EqRange = (typeof EQ_RANGES)[number];

/** One colour and one short mark per section. The colours were checked side by side for colour-blind players. */
export const EQ_LOOK: Record<EqSectionId, { color: string; mark: string }> = {
  lowCut: { color: '#c98500', mark: 'L' },
  band1: { color: '#e0559a', mark: '1' },
  band2: { color: '#3987e5', mark: '2' },
  band3: { color: '#d95926', mark: '3' },
  band4: { color: '#9085e9', mark: '4' },
  highCut: { color: '#199e70', mark: 'H' },
};

const DB_STEP: Record<EqRange, number> = { 6: 2, 12: 3, 24: 6 };
const FREQ_LABELS_WIDE = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const FREQ_LABELS_NARROW = [20, 100, 500, 2000, 20000];

export interface EqGeometry {
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  range: EqRange;
  narrow: boolean;
  xOf: (hz: number) => number;
  hzOf: (x: number) => number;
  yOf: (db: number) => number;
  dbOf: (y: number) => number;
}

export function eqGeometry(width: number, height: number, range: EqRange): EqGeometry {
  const narrow = width < 520;
  const left = narrow ? 30 : 38;
  const right = width - (narrow ? 12 : 16);
  const top = 16;
  const bottom = height - 24;
  const span = Math.log(EQ_FREQ_MAX / EQ_FREQ_MIN);
  const middle = (top + bottom) / 2;
  const perDb = (bottom - top) / 2 / (range * 1.08);
  return {
    width, height, left, right, top, bottom, range, narrow,
    xOf: (hz) => left + ((right - left) * Math.log(hz / EQ_FREQ_MIN)) / span,
    hzOf: (x) => EQ_FREQ_MIN * Math.exp((span * (x - left)) / (right - left)),
    yOf: (db) => middle - db * perDb,
    dbOf: (y) => (middle - y) / perDb,
  };
}

/** The range the graph has to show: what the player picked, or more when a band's gain needs it. */
export function fitRange(picked: EqRange, state: GlobalEqState): EqRange {
  const loudest = Math.max(
    ...EQ_SECTIONS.filter((s) => s.gain !== undefined).map((s) => Math.abs(state.values[s.gain as number])),
  );
  return EQ_RANGES.find((r) => r >= picked && r >= loudest) ?? 24;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** Where a section's point is. A cut's point sits on its own curve at the corner, or at the edge when it is OFF. */
export function pointOf(g: EqGeometry, state: GlobalEqState, section: EqSection): { x: number; y: number } {
  const hz = clamp(state.values[section.freq], EQ_FREQ_MIN, EQ_FREQ_MAX);
  let db = 20 * Math.log10(EQ_CUT_Q);
  if (section.gain !== undefined) db = state.values[section.gain];
  else if (eqCutIsOff(state, section)) db = 0;
  return { x: g.xOf(hz), y: clamp(g.yOf(db), g.top, g.bottom) };
}

export function dbLines(g: EqGeometry): number[] {
  const step = DB_STEP[g.range];
  const lines: number[] = [];
  for (let db = -g.range; db <= g.range; db += step) lines.push(db);
  return lines;
}

export function freqLines(g: EqGeometry): { hz: number; label: string | null }[] {
  const labels = g.narrow ? FREQ_LABELS_NARROW : FREQ_LABELS_WIDE;
  const lines: { hz: number; label: string | null }[] = [];
  for (const decade of [10, 100, 1000, 10000]) {
    for (let n = 1; n < 10; n++) {
      const hz = n * decade;
      if (hz < EQ_FREQ_MIN || hz > EQ_FREQ_MAX) continue;
      lines.push({ hz, label: labels.includes(hz) ? (hz >= 1000 ? `${hz / 1000}k` : String(hz)) : null });
    }
  }
  return lines;
}

/** SVG path of a curve, one point every `step` pixels, kept just outside the plot where it leaves it. */
export function curvePath(g: EqGeometry, dbAt: (hz: number) => number, step = 2): string {
  const points: string[] = [];
  for (let x = g.left; x < g.right + step; x += step) {
    const at = Math.min(x, g.right);
    const y = clamp(g.yOf(dbAt(g.hzOf(at))), g.top - 40, g.bottom + 40);
    points.push(`${at.toFixed(1)},${y.toFixed(1)}`);
  }
  return `M${points.join('L')}`;
}

/** The same curve closed along the 0 dB line, to fill it. */
export function areaPath(g: EqGeometry, dbAt: (hz: number) => number): string {
  const zero = g.yOf(0).toFixed(1);
  return `${curvePath(g, dbAt)}L${g.right.toFixed(1)},${zero}L${g.left.toFixed(1)},${zero}Z`;
}

/** A section's values in one line, as the pedal shows them. */
export function sectionReading(state: GlobalEqState, section: EqSection): string {
  const v = state.values;
  const freq = eqCutIsOff(state, section) ? 'Off' : formatEqFreq(v[section.freq]);
  if (section.gain === undefined || section.q === undefined) return freq;
  return `${freq}, ${formatEqGain(v[section.gain])}, Q ${formatEqQ(v[section.q])}`;
}
