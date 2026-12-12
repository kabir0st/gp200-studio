/**
 * A parameterised SnapTone signal model for trying structure hypotheses.
 *
 * What is MEASURED (from the container, see container.ts): two five-coefficient
 * biquads, a 128-tap array, a long (up to 2048-tap) array and four curve numbers.
 * What is NOT known: the order the stages run in and what the curve numbers mean.
 * So the order is an option and the curve is an injected callback. The three curve
 * functions below are GUESSES for experiments, not the pedal's real transfer curve.
 *
 * Pure float64 DSP, no imports at runtime (node can run it as TypeScript).
 */
import type { BiquadCoeffs, SnapToneParams } from './container.ts';

export type StageName = 'biquadA' | 'biquadB' | 'ir1' | 'curve' | 'ir2';
export type CurveFn = (x: number, curve: readonly number[]) => number;
export type BiquadForm = 'df1' | 'df2';

export const DEFAULT_ORDER: readonly StageName[] = ['biquadA', 'biquadB', 'ir1', 'curve', 'ir2'];

// ------------------------------------------------------------------------- curve guesses

/** GUESS 1: asymmetric tanh, curve[2]/curve[3] drive for positive/negative input, curve[0] bias; curve[1] unused. */
export const curveAsymTanh: CurveFn = (x, c) => {
  const drive = x >= 0 ? c[2] : c[3];
  return Math.tanh(drive * x + c[0]) - Math.tanh(c[0]);
};

/** GUESS 2: soft clip with separate positive/negative scale and gain: y = c0*tanh(c2*x) for x>=0, c1*tanh(c3*x) below. */
export const curveSoftClipPosNeg: CurveFn = (x, c) => (x >= 0 ? c[0] * Math.tanh(c[2] * x) : c[1] * Math.tanh(c[3] * x));

/** GUESS 3: plain symmetric memoryless tanh using the mean scale and mean gain. */
export const curveSymTanh: CurveFn = (x, c) => ((c[0] + c[1]) / 2) * Math.tanh(((c[2] + c[3]) / 2) * x);

/** Pass-through, to measure the other stages alone. */
export const curveIdentity: CurveFn = (x) => x;

// ------------------------------------------------------------------------------ biquad

/** Run a biquad (a0 = 1) over a signal in float64, direct form I or II. */
export function biquadFilter(q: BiquadCoeffs, x: ArrayLike<number>, form: BiquadForm = 'df1'): Float64Array {
  const y = new Float64Array(x.length);
  const { b0, b1, b2, a1, a2 } = q;
  if (form === 'df1') {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let n = 0; n < x.length; n++) {
      const xn = x[n];
      const yn = b0 * xn + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = xn; y2 = y1; y1 = yn;
      y[n] = yn;
    }
  } else {
    let w1 = 0, w2 = 0;
    for (let n = 0; n < x.length; n++) {
      const w = x[n] - a1 * w1 - a2 * w2;
      y[n] = b0 * w + b1 * w1 + b2 * w2;
      w2 = w1; w1 = w;
    }
  }
  return y;
}

/** Complex frequency response of a biquad at `hz` for sample rate `fs`: [re, im]. */
export function biquadResponse(q: BiquadCoeffs, hz: number, fs: number): [number, number] {
  const w = (2 * Math.PI * hz) / fs;
  const c1 = Math.cos(w), s1 = -Math.sin(w), c2 = Math.cos(2 * w), s2 = -Math.sin(2 * w);
  const nr = q.b0 + q.b1 * c1 + q.b2 * c2, ni = q.b1 * s1 + q.b2 * s2;
  const dr = 1 + q.a1 * c1 + q.a2 * c2, di = q.a1 * s1 + q.a2 * s2;
  const d = dr * dr + di * di;
  return [(nr * dr + ni * di) / d, (ni * dr - nr * di) / d];
}

/** Magnitude (linear) of a FIR at `hz`. */
export function firMagnitude(h: ArrayLike<number>, hz: number, fs: number): number {
  const w = (2 * Math.PI * hz) / fs;
  let re = 0, im = 0;
  for (let n = 0; n < h.length; n++) {
    re += h[n] * Math.cos(w * n);
    im -= h[n] * Math.sin(w * n);
  }
  return Math.hypot(re, im);
}

// ------------------------------------------------------------------------------ FIR

/** Causal direct convolution, output truncated to the input length. */
export function firDirect(h: ArrayLike<number>, x: ArrayLike<number>): Float64Array {
  const y = new Float64Array(x.length);
  for (let n = 0; n < x.length; n++) {
    let acc = 0;
    const kmax = Math.min(h.length - 1, n);
    for (let k = 0; k <= kmax; k++) acc += h[k] * x[n - k];
    y[n] = acc;
  }
  return y;
}

function fftInPlace(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < half; k++) {
        const cr = Math.cos(ang * k), ci = Math.sin(ang * k);
        const a = i + k, b = a + half;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

/** Causal overlap-add FFT convolution, output truncated to the input length. Same result as firDirect. */
export function firFft(h: ArrayLike<number>, x: ArrayLike<number>): Float64Array {
  const y = new Float64Array(x.length);
  if (h.length === 0 || x.length === 0) return y;
  let size = 1;
  while (size < 4 * h.length) size <<= 1;
  const block = size - h.length + 1;
  const hr = new Float64Array(size), hi = new Float64Array(size);
  for (let i = 0; i < h.length; i++) hr[i] = h[i];
  fftInPlace(hr, hi, false);
  const xr = new Float64Array(size), xi = new Float64Array(size);
  for (let start = 0; start < x.length; start += block) {
    xr.fill(0); xi.fill(0);
    const len = Math.min(block, x.length - start);
    for (let i = 0; i < len; i++) xr[i] = x[start + i];
    fftInPlace(xr, xi, false);
    for (let i = 0; i < size; i++) {
      const r = xr[i] * hr[i] - xi[i] * hi[i];
      xi[i] = xr[i] * hi[i] + xi[i] * hr[i];
      xr[i] = r;
    }
    fftInPlace(xr, xi, true);
    const end = Math.min(x.length, start + len + h.length - 1);
    for (let i = start; i < end; i++) y[i] += xr[i - start];
  }
  return y;
}

/** FIR with the fast path for long filters on long signals. */
export function fir(h: ArrayLike<number>, x: ArrayLike<number>): Float64Array {
  return h.length >= 64 && x.length >= 256 ? firFft(h, x) : firDirect(h, x);
}

// ----------------------------------------------------------------------------- model

export interface ProcessOptions {
  /** Stage order; stages left out are skipped. Default biquadA, biquadB, ir1, curve, ir2. */
  order?: readonly StageName[];
  /** Curve function; default curveIdentity (an unknown curve must be chosen explicitly). */
  curve?: CurveFn;
  /** Numbers handed to the curve; default the four numbers of the blob. */
  curveParams?: readonly number[];
  biquadForm?: BiquadForm;
  /** Gain applied to the input before stage one. */
  inputGain?: number;
}

/** Run `input` through the SnapTone stages in the chosen order (float64 out). */
export function processSnapTone(params: SnapToneParams, input: ArrayLike<number>, opts: ProcessOptions = {}): Float64Array {
  const order = opts.order ?? DEFAULT_ORDER;
  const curve = opts.curve ?? curveIdentity;
  const cp = opts.curveParams ?? params.curve;
  const gain = opts.inputGain ?? 1;
  let sig: Float64Array = new Float64Array(input.length);
  for (let i = 0; i < input.length; i++) sig[i] = input[i] * gain;
  for (const stage of order) {
    switch (stage) {
      case 'biquadA': sig = biquadFilter(params.biquadA, sig, opts.biquadForm); break;
      case 'biquadB': sig = biquadFilter(params.biquadB, sig, opts.biquadForm); break;
      case 'ir1': sig = fir(params.arr1, sig); break;
      case 'ir2': sig = fir(params.arr2, sig); break;
      case 'curve': {
        const out = new Float64Array(sig.length);
        for (let i = 0; i < sig.length; i++) out[i] = curve(sig[i], cp);
        sig = out;
        break;
      }
      default: throw new Error(`unknown SnapTone stage ${String(stage)}`);
    }
  }
  return sig;
}
