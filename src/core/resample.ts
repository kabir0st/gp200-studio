/**
 * Sample-rate conversion with a Kaiser-windowed sinc, evaluated directly for
 * each output sample. Only the output samples asked for are computed, so
 * taking the first ~1100 samples of a long file is cheap.
 */

const ZERO_CROSSINGS = 32;
const BETA = 8.6;
const BESSEL_EPS = 1e-17;
const CUTOFF_MARGIN = 0.97;

/** Zeroth-order modified Bessel function, power series. */
function bessel0(x: number): number {
  let sum = 1;
  let term = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 60; k++) {
    term *= q / (k * k);
    sum += term;
    if (term < sum * BESSEL_EPS) break;
  }
  return sum;
}

const BESSEL_BETA = bessel0(BETA);

export function resampledLength(frames: number, fromRate: number, toRate: number): number {
  return Math.round((frames * toRate) / fromRate);
}

export function resample(
  input: Float32Array, fromRate: number, toRate: number, maxOutput?: number,
): Float32Array {
  if (fromRate === toRate) {
    return maxOutput === undefined ? input.slice() : input.slice(0, Math.max(0, maxOutput));
  }
  let outLen = resampledLength(input.length, fromRate, toRate);
  if (maxOutput !== undefined) outLen = Math.min(outLen, Math.max(0, Math.floor(maxOutput)));
  const out = new Float32Array(outLen);

  const ratio = fromRate / toRate;
  // Cutoff as a fraction of the input Nyquist: the lower of the two Nyquists.
  const cutoff = Math.min(1, toRate / fromRate) * CUTOFF_MARGIN;
  // Kernel half width in input samples; wider when low-passing below input Nyquist.
  const half = ZERO_CROSSINGS / cutoff;

  for (let i = 0; i < outLen; i++) {
    const t = i * ratio;
    // The whole kernel counts towards the gain, also the part hanging over the
    // ends of the input (those samples are zero), so the first samples of an IR
    // are not boosted.
    const lo = Math.ceil(t - half);
    const hi = Math.floor(t + half);
    let acc = 0;
    let gain = 0;
    for (let n = lo; n <= hi; n++) {
      const d = n - t;
      const r = d / half;
      if (r <= -1 || r >= 1) continue;
      const x = Math.PI * cutoff * d;
      const sinc = d === 0 ? cutoff : Math.sin(x) / (Math.PI * d);
      const w = bessel0(BETA * Math.sqrt(1 - r * r)) / BESSEL_BETA;
      const k = sinc * w;
      gain += k;
      if (n >= 0 && n < input.length) acc += k * input[n];
    }
    out[i] = gain !== 0 ? acc / gain : 0;
  }
  return out;
}
