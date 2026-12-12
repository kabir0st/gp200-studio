/**
 * Windowed-sinc sample-rate conversion (Kaiser window), our own.
 *
 * For each output sample at time t = i * from / to we sum 2 * HALF_WIDTH input
 * samples weighted by a band-limited sinc whose cutoff is 0.95 * the lower of the
 * two Nyquist frequencies, so downsampling is anti-aliased and upsampling
 * images are rejected (Kaiser beta 9: about 90 dB stopband). When the rate ratio
 * has a small denominator the kernels are precomputed per phase; otherwise they
 * are computed per sample. Samples outside the input count as zero.
 */
import { besselI0 } from './dsp.ts';

const HALF_WIDTH = 24;
const BETA = 9;
const CUTOFF = 0.95;
const MAX_PHASES = 4096;

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

function kernel(frac: number, scale: number, out: Float64Array, invI0Beta: number): void {
  // taps for input samples floor(t) - HALF_WIDTH + 1 .. floor(t) + HALF_WIDTH; frac = t - floor(t)
  let sum = 0;
  for (let k = 0; k < 2 * HALF_WIDTH; k++) {
    const d = k - HALF_WIDTH + 1 - frac; // input position minus t
    const x = d * scale;
    const s = Math.abs(x) < 1e-12 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const r = d / HALF_WIDTH;
    const w = Math.abs(r) >= 1 ? 0 : besselI0(BETA * Math.sqrt(1 - r * r)) * invI0Beta;
    const v = s * w * scale;
    out[k] = v;
    sum += v;
  }
  for (let k = 0; k < 2 * HALF_WIDTH; k++) out[k] /= sum; // unity DC gain
}

/** Convert `input` from `fromRate` to `toRate` (Hz). Output length is round(n * to / from). */
export function resample(input: ArrayLike<number>, fromRate: number, toRate: number): Float64Array {
  if (!(fromRate > 0) || !(toRate > 0)) throw new RangeError('sample rates must be positive');
  const n = input.length;
  const outLen = Math.round((n * toRate) / fromRate);
  const out = new Float64Array(outLen);
  if (fromRate === toRate) {
    for (let i = 0; i < n; i++) out[i] = input[i];
    return out;
  }
  const scale = CUTOFF * Math.min(1, toRate / fromRate);
  const invI0 = 1 / besselI0(BETA);
  const g = gcd(Math.round(fromRate), Math.round(toRate));
  const phases = Math.round(toRate) / g;
  const step = Math.round(fromRate) / g; // input samples (whole) advanced per `phases` outputs: i*step/phases
  const taps = 2 * HALF_WIDTH;
  const rational = Number.isInteger(fromRate) && Number.isInteger(toRate) && phases <= MAX_PHASES;
  const table = rational ? new Float64Array(phases * taps) : null;
  if (table) {
    const k = new Float64Array(taps);
    for (let p = 0; p < phases; p++) {
      kernel(p / phases, scale, k, invI0);
      table.set(k, p * taps);
    }
  }
  const k = new Float64Array(taps);
  for (let i = 0; i < outLen; i++) {
    let base: number;
    let ker: Float64Array;
    let off = 0;
    if (table) {
      const num = i * step;
      base = Math.floor(num / phases);
      off = (num % phases) * taps;
      ker = table;
    } else {
      const t = (i * fromRate) / toRate;
      base = Math.floor(t);
      kernel(t - base, scale, k, invI0);
      ker = k;
    }
    const first = base - HALF_WIDTH + 1;
    let acc = 0;
    if (first >= 0 && base + HALF_WIDTH < n) {
      for (let j = 0; j < taps; j++) acc += ker[off + j] * input[first + j];
    } else {
      for (let j = 0; j < taps; j++) {
        const idx = first + j;
        if (idx >= 0 && idx < n) acc += ker[off + j] * input[idx];
      }
    }
    out[i] = acc;
  }
  return out;
}
