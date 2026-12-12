/**
 * The unverified assumptions about what a GP-200 does with a SnapTone blob, in one
 * place, so experiments on the real pedal can settle them without touching the fitter.
 *
 * NOTHING in DEFAULT_HYPOTHESIS is known to be what the pedal does. It is a labelled
 * GUESS. What the two Valeton-made blobs do show is only: biquad A is identity,
 * biquad B a ~40 Hz high-pass, the blob's output is polarity-inverted relative to
 * the NAM, and c0*c2 ~ c1*c3 in their curve numbers.
 *
 * Anything that decides what the 4 curve numbers do goes through `CurveForm`
 * (curves.ts): add the real form there and set it here.
 */
import type { SnapToneParams } from './container.ts';
import { curveIdentity, curveSoftClipPosNeg, curveAsymTanh, curveSymTanh, DEFAULT_ORDER, processSnapTone, type StageName } from './model.ts';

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
 * To add the pedal's real form: implement this and put it in the hypothesis.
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
  /** Linear gain applied to the signal entering the blob chain. */
  inputScale: number;
  /** Linear gain applied to the chain's output. */
  outputScale: number;
  /** Sign of the blob chain's own output relative to the NAM output (-1: inverted, as both Valeton blobs are). */
  polarity: 1 | -1;
  /** Sample rate the blob's filters run at (arr taps and biquad coefficients are per sample at this rate). */
  sampleRate: number;
}

const driveSpec = (name: string): CurveParamSpec => ({ name, min: 0.01, max: 3000, init: 1, log: true });

/**
 * GUESS (default): y = c0*tanh(c2*x) for x >= 0, c1*tanh(c3*x) below. The two real
 * blobs have c0*c2 ~ c1*c3, which is exactly "the slope at zero is the same on both
 * sides" for this form, so it is the most consistent of the guesses. theta = the
 * two drives (c2, c3); we store c0 = 1/c2, c1 = 1/c3 so the small-signal slope is 1
 * (the linear filters carry the overall gain).
 */
export const FORM_SOFTCLIP_POSNEG: CurveForm = {
  name: 'softclip-posneg',
  description: 'y = c0*tanh(c2*x) (x>=0) or c1*tanh(c3*x) (x<0); c0 = 1/c2, c1 = 1/c3 keeps slope 1 at zero [GUESS]',
  params: [driveSpec('drivePos'), driveSpec('driveNeg')],
  transparent: [0.01, 0.01],
  toBlobNumbers: ([dp, dn]) => [1 / dp, 1 / dn, dp, dn],
  apply: curveSoftClipPosNeg,
  fromBlobNumbers: (b) => {
    const dp = b[2], dn = b[3];
    return dp > 0 && dn > 0 && Math.abs(b[0] * dp - 1) < 1e-3 && Math.abs(b[1] * dn - 1) < 1e-3 ? [dp, dn] : null;
  },
};

/** GUESS: y = tanh(drive*x + bias) - tanh(bias), drives for x >= 0 and x < 0 (bias gives even harmonics). */
export const FORM_ASYM_TANH: CurveForm = {
  name: 'asym-tanh',
  description: 'y = tanh(c2*x + c0) - tanh(c0) (x>=0), c3 as drive below zero; c1 unused [GUESS]',
  params: [{ name: 'bias', min: -1.5, max: 1.5, init: 0, log: false }, driveSpec('drivePos'), driveSpec('driveNeg')],
  transparent: [0, 0.01, 0.01],
  toBlobNumbers: ([bias, dp, dn]) => [bias, 0, dp, dn],
  apply: curveAsymTanh,
  fromBlobNumbers: (b) => (b[2] > 0 && b[3] > 0 ? [b[0], b[2], b[3]] : null),
};

/** GUESS: y = ((c0+c1)/2) * tanh(((c2+c3)/2) * x). theta = drive. */
export const FORM_SYM_TANH: CurveForm = {
  name: 'sym-tanh',
  description: 'y = mean(c0,c1) * tanh(mean(c2,c3) * x); c0 = c1 = 1/drive [GUESS]',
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

export const CURVE_FORMS: readonly CurveForm[] = [FORM_SOFTCLIP_POSNEG, FORM_ASYM_TANH, FORM_SYM_TANH, FORM_NONE];

/**
 * DEFAULT HYPOTHESIS: a GUESS, to be replaced by what experiments on the pedal show.
 * Order biquadA, biquadB, ir1, curve, ir2; posneg soft-clip curve; unit scales;
 * inverted polarity (as both Valeton blobs are); 48 kHz.
 */
export const DEFAULT_HYPOTHESIS: Readonly<SnapToneHypothesis> = Object.freeze<SnapToneHypothesis>({
  order: DEFAULT_ORDER,
  curveForm: FORM_SOFTCLIP_POSNEG,
  inputScale: 1,
  outputScale: 1,
  polarity: -1,
  sampleRate: 48000,
});

/** Run the blob chain under a hypothesis (float64 out; no polarity applied: it is the chain's own output). */
export function runHypothesis(params: SnapToneParams, h: SnapToneHypothesis, input: ArrayLike<number>): Float64Array {
  const out = processSnapTone(params, input, {
    order: h.order,
    curve: h.curveForm.apply,
    curveParams: params.curve,
    inputGain: h.inputScale,
  });
  if (h.outputScale !== 1) for (let i = 0; i < out.length; i++) out[i] *= h.outputScale;
  return out;
}
