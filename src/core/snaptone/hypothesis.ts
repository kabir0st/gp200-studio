/**
 * What a GP-200 does with a SnapTone blob, in one place so the fitter and the quality
 * report read it from a single object.
 *
 * MEASURED on the real pedal (2026-12-12, our own probe blobs; knobs Gain/Volume/Bass/
 * Middle/Treble at 50, none of them part of the blob):
 *   1. order: x -> biquadA -> arr1 (128-tap FIR, tap 0 = no delay) -> CURVE -> biquadB -> arr2 (FIR,
 *      up to 1024 taps) -> fixed pedal response F. Biquad: y = b0 x + b1 x1 + b2 x2 - a1 y1 - a2 y2.
 *   2. the blob's filters run at 44100 Hz.
 *   3. polarity +1; with arr1 = arr2 = delta, identity biquads and curve [1,1,1,1] the gain is 0 dB.
 *   4. curve: exponential saturator (FORM_EXPSAT, model.ts curveExpSat) matching 8 probe blobs to
 *      about 0.05 dB gain / 1 dB 3rd harmonic.
 *   5. F: 8 samples of delay and a mild treble roll-off (pedalFixed.ts).
 * STILL UNVERIFIED: the level calibration (inputScale = outputScale = 1 assumes "digital level in
 * = NAM input level", nothing was measured about it) and everything the pedal does above about
 * 6 kHz (its gain there fluctuates by +-2 dB between runs, so F above 6 kHz is only approximate).
 *
 * Anything that decides what the 4 curve numbers do goes through `CurveForm`.
 */
import type { SnapToneParams } from './container.ts';
import { curveIdentity, curveSoftClipPosNeg, curveAsymTanh, curveSymTanh, curveExpSat, DEFAULT_ORDER, DISCARDED_ORDER_GUESS, fir, processSnapTone, type StageName } from './model.ts';
import { PEDAL_FIXED_DELAY, pedalFixedFir } from './pedalFixed.ts';

/** One free shape parameter of a curve form, searched by the fitter. */
export interface CurveParamSpec {
  name: string;
  min: number;
  max: number;
  init: number;
  /** Search this parameter on a log scale (it must be positive). */
  log: boolean;
}

/**
 * What the four curve numbers of the blob mean. A form maps a few meaningful shape
 * parameters (theta) to the four numbers and evaluates the transfer curve.
 */
export interface CurveForm {
  name: string;
  description: string;
  /** Shape parameters the fitter may tune (empty for a form with nothing to tune). */
  params: readonly CurveParamSpec[];
  /** theta that makes the curve as close to transparent (y = k x, small k) as this form allows. */
  transparent: readonly number[];
  /** The four numbers stored in the blob for shape parameters theta. */
  toBlobNumbers(theta: readonly number[]): [number, number, number, number];
  /** Transfer curve at x for blob numbers `blob`. */
  apply(x: number, blob: readonly number[]): number;
  /** Shape parameters that give these blob numbers, or null if this form cannot represent them. */
  fromBlobNumbers?(blob: readonly number[]): number[] | null;
}

export interface SnapToneHypothesis {
  /** Order the five stages run in. */
  order: readonly StageName[];
  curveForm: CurveForm;
  /** Linear gain applied to the signal entering the blob chain. UNVERIFIED calibration: 1 assumes digital level in = NAM input level. */
  inputScale: number;
  /** Linear gain applied to the chain's output (same caveat as inputScale). */
  outputScale: number;
  /** Sign of the blob chain's own output relative to the NAM output (measured +1 on the pedal). */
  polarity: 1 | -1;
  /** Sample rate the blob's filters run at (arr taps and biquad coefficients are per sample at this rate). */
  sampleRate: number;
  /** Apply the pedal's fixed post response F (pedalFixed.ts: 8 samples of delay, mild treble roll-off) after arr2. */
  fixedPost: boolean;
}

const driveSpec = (name: string): CurveParamSpec => ({ name, min: 0.01, max: 3000, init: 1, log: true });

/**
 * MEASURED curve form: x >= 0: y = c0 (1 - exp(-K c2 x)) / K, x < 0: y = -c1 (1 - exp(K c3 x)) / K,
 * K = 2.19. theta = the two drives (c2 positive side, c3 negative side); we store c0 = 1/c2 and
 * c1 = 1/c3 so the small-signal slope is 1 on both sides (the linear filters carry the gain) and the
 * saturation level is 1/(K c2) / 1/(K c3). c2 != c3 gives asymmetry (DC and even harmonics).
 */
export const FORM_EXPSAT: CurveForm = {
  name: 'expsat',
  description: 'y = c0 (1-exp(-K c2 x))/K (x>=0), -c1 (1-exp(K c3 x))/K (x<0), K = 2.19; c0 = 1/c2, c1 = 1/c3 keeps slope 1 [measured on the pedal]',
  params: [driveSpec('drivePos'), driveSpec('driveNeg')],
  transparent: [0.01, 0.01],
  toBlobNumbers: ([dp, dn]) => [1 / dp, 1 / dn, dp, dn],
  apply: curveExpSat,
  fromBlobNumbers: (b) => (b[2] > 0 && b[3] > 0 && Math.abs(b[0] * b[2] - 1) < 1e-3 && Math.abs(b[1] * b[3] - 1) < 1e-3 ? [b[2], b[3]] : null),
};

/** The measured curve with one shared drive (c2 = c3, symmetric: no DC, odd harmonics only). */
export const FORM_EXPSAT_SYM: CurveForm = {
  name: 'expsat-sym',
  description: 'measured exponential saturator with c2 = c3 = drive, c0 = c1 = 1/drive [measured form, symmetric]',
  params: [driveSpec('drive')],
  transparent: [0.01],
  toBlobNumbers: ([d]) => [1 / d, 1 / d, d, d],
  apply: curveExpSat,
  fromBlobNumbers: (b) => (b[2] > 0 && Math.abs(b[2] - b[3]) < 1e-3 * b[2] && Math.abs(b[0] * b[2] - 1) < 1e-3 ? [b[2]] : null),
};

/**
 * DISCARDED GUESS (not what the pedal does; kept for experiments): y = c0*tanh(c2*x) for x >= 0, c1*tanh(c3*x) below.
 * theta = the two drives; c0 = 1/c2, c1 = 1/c3 keeps the small-signal slope at 1.
 */
export const FORM_SOFTCLIP_POSNEG: CurveForm = {
  name: 'softclip-posneg',
  description: 'y = c0*tanh(c2*x) (x>=0) or c1*tanh(c3*x) (x<0); c0 = 1/c2, c1 = 1/c3 keeps slope 1 [DISCARDED GUESS]',
  params: [driveSpec('drivePos'), driveSpec('driveNeg')],
  transparent: [0.01, 0.01],
  toBlobNumbers: ([dp, dn]) => [1 / dp, 1 / dn, dp, dn],
  apply: curveSoftClipPosNeg,
  fromBlobNumbers: (b) => {
    const dp = b[2], dn = b[3];
    return dp > 0 && dn > 0 && Math.abs(b[0] * dp - 1) < 1e-3 && Math.abs(b[1] * dn - 1) < 1e-3 ? [dp, dn] : null;
  },
};

/** DISCARDED GUESS: y = tanh(drive*x + bias) - tanh(bias), drives for x >= 0 and x < 0 (bias gives even harmonics). */
export const FORM_ASYM_TANH: CurveForm = {
  name: 'asym-tanh',
  description: 'y = tanh(c2*x + c0) - tanh(c0) (x>=0), c3 as drive below zero; c1 unused [DISCARDED GUESS]',
  params: [{ name: 'bias', min: -1.5, max: 1.5, init: 0, log: false }, driveSpec('drivePos'), driveSpec('driveNeg')],
  transparent: [0, 0.01, 0.01],
  toBlobNumbers: ([bias, dp, dn]) => [bias, 0, dp, dn],
  apply: curveAsymTanh,
  fromBlobNumbers: (b) => (b[2] > 0 && b[3] > 0 ? [b[0], b[2], b[3]] : null),
};

/** DISCARDED GUESS: y = ((c0+c1)/2) * tanh(((c2+c3)/2) * x). theta = drive. */
export const FORM_SYM_TANH: CurveForm = {
  name: 'sym-tanh',
  description: 'y = mean(c0,c1) * tanh(mean(c2,c3) * x); c0 = c1 = 1/drive [DISCARDED GUESS]',
  params: [driveSpec('drive')],
  transparent: [0.01],
  toBlobNumbers: ([d]) => [1 / d, 1 / d, d, d],
  apply: curveSymTanh,
  fromBlobNumbers: (b) => ((b[2] + b[3]) / 2 > 0 ? [(b[2] + b[3]) / 2] : null),
};

/** No curve at all: theta is empty and the numbers are 1,1,1,1. */
export const FORM_NONE: CurveForm = {
  name: 'none',
  description: 'transparent curve (stage skipped)',
  params: [],
  transparent: [],
  toBlobNumbers: () => [1, 1, 1, 1],
  apply: curveIdentity,
  fromBlobNumbers: () => [],
};

export const CURVE_FORMS: readonly CurveForm[] = [FORM_EXPSAT, FORM_EXPSAT_SYM, FORM_SOFTCLIP_POSNEG, FORM_ASYM_TANH, FORM_SYM_TANH, FORM_NONE];

/**
 * MEASURED HYPOTHESIS (the default): order biquadA, arr1, curve, biquadB, arr2, then F; exponential
 * saturator curve with SEPARATE drives for the two polarities (FORM_EXPSAT; the measured form, asymmetric curves
 * were verified on the pedal). With the pre-curve EQ searched jointly with the drives (fit.ts), the asymmetric curve
 * gains 3.4/3.7 dB held-out on BossWN-a2, 0.6/1.0 dB on core_a2 and 0.4/0.8 dB on dover (best-gain ESR, model, e6
 * guitar at -14/-24 dBFS) and 0 +-0.3 dB on the others, at the same fit time; the symmetric form stays available
 * (FORM_EXPSAT_SYM). Polarity +1; 44.1 kHz. inputScale = outputScale = 1 assumes digital level in = NAM
 * input level (UNVERIFIED calibration). Everything above about 6 kHz is approximate (see pedalFixed.ts).
 */
export const MEASURED_HYPOTHESIS: Readonly<SnapToneHypothesis> = Object.freeze<SnapToneHypothesis>({
  order: DEFAULT_ORDER,
  curveForm: FORM_EXPSAT,
  inputScale: 1,
  outputScale: 1,
  polarity: 1,
  sampleRate: 44100,
  fixedPost: true,
});

export const DEFAULT_HYPOTHESIS: Readonly<SnapToneHypothesis> = MEASURED_HYPOTHESIS;

/**
 * DISCARDED GUESS (Valeton-derived, contradicted by the pedal measurement): order biquadA, biquadB, ir1,
 * curve, ir2; tanh soft-clip curve; inverted polarity; 48 kHz; no F. Kept only to compare against.
 */
export const DISCARDED_GUESS_HYPOTHESIS: Readonly<SnapToneHypothesis> = Object.freeze<SnapToneHypothesis>({
  order: DISCARDED_ORDER_GUESS,
  curveForm: FORM_SOFTCLIP_POSNEG,
  inputScale: 1,
  outputScale: 1,
  polarity: -1,
  sampleRate: 48000,
  fixedPost: false,
});

const fixedCache = new Map<number, Float64Array>();
/** The FIR of F at the hypothesis rate (cached), or null when the hypothesis has no F. */
export function fixedPostFir(h: SnapToneHypothesis): Float64Array | null {
  if (!h.fixedPost) return null;
  let f = fixedCache.get(h.sampleRate);
  if (!f) { f = pedalFixedFir(h.sampleRate); fixedCache.set(h.sampleRate, f); }
  return f;
}

/** Samples of pure delay the hypothesis adds after arr2 (F's delay; 0 without F). */
export const fixedPostDelay = (h: SnapToneHypothesis): number => (h.fixedPost ? PEDAL_FIXED_DELAY : 0);

/**
 * Run the blob chain under a hypothesis (float64 out; no polarity applied: it is the chain's own output),
 * INCLUDING F's delay: the output lags the ideal NAM output by fixedPostDelay(h) samples. The fixed delay
 * cannot be removed by any blob (the filters are causal), so the fitter and the quality metrics compare
 * against the NAM using runHypothesisAligned.
 */
export function runHypothesis(params: SnapToneParams, h: SnapToneHypothesis, input: ArrayLike<number>): Float64Array {
  let out = processSnapTone(params, input, {
    order: h.order,
    curve: h.curveForm.apply,
    curveParams: params.curve,
    inputGain: h.inputScale,
  });
  const f = fixedPostFir(h);
  if (f) out = fir(f, out);
  if (h.outputScale !== 1) for (let i = 0; i < out.length; i++) out[i] *= h.outputScale;
  return out;
}

/** runHypothesis with the fixed latency taken out (advanced by fixedPostDelay samples, zero padded), for comparing with the NAM. */
export function runHypothesisAligned(params: SnapToneParams, h: SnapToneHypothesis, input: ArrayLike<number>): Float64Array {
  const out = runHypothesis(params, h, input);
  const d = fixedPostDelay(h);
  if (d === 0) return out;
  const a = new Float64Array(out.length);
  for (let i = 0; i + d < out.length; i++) a[i] = out[i + d];
  return a;
}
