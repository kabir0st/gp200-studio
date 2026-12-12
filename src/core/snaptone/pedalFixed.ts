/**
 * F: the fixed response the GP-200 applies to EVERY SnapTone blob after arr2.
 *
 * SOURCE: measured on the real pedal (2026-12-12) with our own probe blobs (unit blob: arr1 = arr2 =
 * delta, identity biquads, curve [1,1,1,1], knobs at 50), tone sweeps at small signal:
 *   - delay of about 8.2 samples (phase at 60-500 Hz)  -> modelled as exactly 8 samples (linear phase)
 *   - gain (dB): 60-1000 Hz -0.05; 1400 -0.13; 2000 -0.24; 3000 -0.4; 4000 -0.8; 5000 -1.1; 6500 -1.4;
 *     7000 -1.5; 8000 about -3; 9000 -2.3..-4.4; 10000 -4.2; 12000 -6.2..-7.8; 14000 -11; 15000 -13;
 *     16000 -9.4; 17000 -13.8; 18000 -14.
 * UNVERIFIED: above about 6 kHz the tone gain fluctuates by +-2 dB from run to run and differs between blobs (the
 * pedal is not purely LTI up there, probably resampling). The table below is a smoothed guess through those
 * numbers (flat 0 dB below 60 Hz, falling smoothly toward -20 dB at 22 kHz) and is only used as a model of F;
 * the fitter does NOT compensate anything above 7 kHz.
 */
import { FFT } from './dsp.ts';

/** (Hz, dB) control points of the smoothed gain of F; linear in dB between points, 0 dB below the first. */
export const PEDAL_FIXED_GAIN_DB: ReadonlyArray<readonly [number, number]> = [
  [0, 0], [60, -0.05], [1000, -0.05], [1400, -0.13], [2000, -0.24], [3000, -0.4], [4000, -0.8], [5000, -1.1],
  [6500, -1.4], [7000, -1.5], [8000, -3], [9000, -3.3], [10000, -4.2], [12000, -7], [14000, -10], [15000, -11.5],
  [16000, -12], [17000, -13.5], [18000, -14.5], [20000, -17], [22050, -20],
];

/** The delay F adds, in samples (the blob's own 44.1 kHz clock). */
export const PEDAL_FIXED_DELAY = 8;

/** Smoothed gain of F in dB at `hz` (the model, see the file header). */
export function pedalFixedGainDb(hz: number): number {
  const t = PEDAL_FIXED_GAIN_DB;
  if (hz <= t[0][0]) return t[0][1];
  for (let i = 1; i < t.length; i++) {
    if (hz <= t[i][0]) return t[i - 1][1] + ((t[i][1] - t[i - 1][1]) * (hz - t[i - 1][0])) / (t[i][0] - t[i - 1][0]);
  }
  return t[t.length - 1][1];
}

/**
 * F as a 2 * PEDAL_FIXED_DELAY + 1 tap symmetric (linear-phase) FIR with delay PEDAL_FIXED_DELAY, designed from the
 * table above by frequency sampling and a Hann taper (the response is smooth, so 17 taps follow it to within a
 * fraction of a dB below 6 kHz; above that it is only a rough match, which is all the measurement supports).
 */
export function pedalFixedFir(fs: number): Float64Array {
  const n = 2048, d = PEDAL_FIXED_DELAY;
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let k = 0; k <= n / 2; k++) {
    const g = Math.pow(10, pedalFixedGainDb((k * fs) / n) / 20);
    re[k] = g;
    if (k > 0 && k < n / 2) re[n - k] = g;
  }
  FFT.of(n).transform(re, im, true); // zero-phase impulse response, symmetric around 0 (wraps)
  const h = new Float64Array(2 * d + 1);
  for (let i = -d; i <= d; i++) h[i + d] = re[(i + n) % n] * (0.5 + 0.5 * Math.cos((Math.PI * i) / (d + 1)));
  let dc = 0; // keep exact gain at DC (0 dB)
  for (const v of h) dc += v;
  for (let i = 0; i < h.length; i++) h[i] /= dc;
  return h;
}

/** Magnitude (linear) of the FIR version of F at `hz` (its phase is the pure 8-sample delay). */
export function pedalFixedMagnitude(fir: ArrayLike<number>, hz: number, fs: number): number {
  const w = (2 * Math.PI * hz) / fs, d = (fir.length - 1) / 2;
  let a = fir[d];
  for (let i = 1; i <= d; i++) a += 2 * fir[d + i] * Math.cos(w * i);
  return Math.abs(a);
}
