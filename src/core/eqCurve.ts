// The shape of the Global EQ, for drawing it.
//
// This is a calculation, not a measurement. The pedal's manual gives the values but not the filter
// formulas, and its Global EQ is not on the USB audio, so it can't be recorded from here. The bands are
// drawn with the standard parametric-EQ formula, where Q is centre frequency over bandwidth, and the cuts
// as second-order filters (12 dB per octave): the pedal stores a Q of 0.71 for each cut, which is what a
// second-order filter without a bump at its corner has.
import { eqCutIsOff, eqIsOn, type EqSection, type GlobalEqState } from './globalEq';

/** Q of a cut. The pedal stores it, but its menu does not show it and the app does not change it. */
export const EQ_CUT_Q = Math.SQRT1_2;

const db10 = (power: number): number => 10 * Math.log10(power);

/** Gain of a peak band at `hz`, in dB. */
export function peakDb(hz: number, centre: number, q: number, gain: number): number {
  if (gain === 0) return 0;
  const a = 10 ** (gain / 40);
  const w = hz / centre;
  const base = (1 - w * w) ** 2;
  return db10((base + ((a * w) / q) ** 2) / (base + (w / (a * q)) ** 2));
}

/** Gain of a low cut (high-pass) at `hz`, in dB. */
export function lowCutDb(hz: number, corner: number, q: number = EQ_CUT_Q): number {
  const w = hz / corner;
  return db10(w ** 4 / ((1 - w * w) ** 2 + (w / q) ** 2));
}

/** Gain of a high cut (low-pass) at `hz`, in dB. */
export function highCutDb(hz: number, corner: number, q: number = EQ_CUT_Q): number {
  const w = hz / corner;
  return db10(1 / ((1 - w * w) ** 2 + (w / q) ** 2));
}

/** What one section does at `hz` with the values it holds, whether or not it is switched on. */
export function sectionDb(state: GlobalEqState, section: EqSection, hz: number): number {
  const v = state.values;
  if (section.kind === 'peak') return peakDb(hz, v[section.freq], v[section.q as number], v[section.gain as number]);
  if (eqCutIsOff(state, section)) return 0;
  return section.kind === 'low-cut' ? lowCutDb(hz, v[section.freq]) : highCutDb(hz, v[section.freq]);
}

/** All sections that are switched on, together. The master switch and the Level are not part of it. */
export function totalDb(state: GlobalEqState, sections: readonly EqSection[], hz: number): number {
  return sections.reduce((sum, s) => (eqIsOn(state, s) ? sum + sectionDb(state, s, hz) : sum), 0);
}

/** The two frequencies where a peak band has half its gain (in dB). Their distance is what Q sets. */
export function bandEdges(centre: number, q: number): [number, number] {
  const half = 1 / (2 * q);
  const root = Math.sqrt(1 + half * half);
  return [centre * (root - half), centre * (root + half)];
}

/** The Q that puts a band's edge at `hz`: the way back from bandEdges. */
export function qFromEdge(centre: number, hz: number): number {
  const ratio = hz > centre ? hz / centre : centre / hz;
  const spread = ratio - 1 / ratio;
  return spread <= 0 ? Infinity : 1 / spread;
}
