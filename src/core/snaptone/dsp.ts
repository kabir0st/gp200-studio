/**
 * Small DSP kit for the SnapTone fitter: a cached-twiddle radix-2 FFT, FFT
 * convolution, windows, cepstral minimum-phase design and an RBJ high-pass.
 * Float64 throughout, no allocation in the inner loops. Written for this
 * project (GPL-3.0-only); no imports, so node can run it as TypeScript.
 */

const cache = new Map<number, FFT>();

/** Radix-2 complex FFT of one fixed size with precomputed twiddles and bit reversal. */
export class FFT {
  readonly n: number;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly rev: Uint32Array;

  constructor(n: number) {
    if (n < 2 || (n & (n - 1)) !== 0) throw new RangeError(`FFT size must be a power of two, got ${n}`);
    this.n = n;
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = -Math.sin((2 * Math.PI * i) / n);
    }
    this.rev = new Uint32Array(n);
    let bits = 0;
    while (1 << bits < n) bits++;
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      this.rev[i] = r;
    }
  }

  /** The shared instance for size n. */
  static of(n: number): FFT {
    let f = cache.get(n);
    if (!f) cache.set(n, (f = new FFT(n)));
    return f;
  }

  /** In-place forward (e^{-iwt}) or inverse (scaled by 1/n) transform. */
  transform(re: Float64Array, im: Float64Array, inverse = false): void {
    const n = this.n, rev = this.rev, cs = this.cos, sn = this.sin;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (i < j) {
        const tr = re[i]; re[i] = re[j]; re[j] = tr;
        const ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    const sgn = inverse ? -1 : 1;
    // first two stages by hand (twiddles 1 and -+i need no multiplication)
    for (let i = 0; i < n; i += 2) {
      const xr = re[i + 1], xi = im[i + 1];
      re[i + 1] = re[i] - xr; im[i + 1] = im[i] - xi;
      re[i] += xr; im[i] += xi;
    }
    if (n >= 4) {
      for (let i = 0; i < n; i += 4) {
        re[i + 2] = re[i] - re[i + 2]; im[i + 2] = im[i] - im[i + 2];
        re[i] = 2 * re[i] - re[i + 2]; im[i] = 2 * im[i] - im[i + 2];
        // twiddle (-i) forward, (+i) inverse applied to element i+3
        const xr = sgn * im[i + 3], xi = -sgn * re[i + 3];
        re[i + 3] = re[i + 1] - xr; im[i + 3] = im[i + 1] - xi;
        re[i + 1] += xr; im[i + 1] += xi;
      }
    }
    for (let len = n >= 4 ? 8 : 4; len <= n; len <<= 1) {
      const half = len >> 1, step = n / len;
      for (let i = 0; i < n; i += len) {
        for (let k = 0, t = 0; k < half; k++, t += step) {
          const cr = cs[t], ci = sgn * sn[t];
          const a = i + k, b = a + half;
          const xr = re[b] * cr - im[b] * ci;
          const xi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
    if (inverse) {
      const s = 1 / n;
      for (let i = 0; i < n; i++) { re[i] *= s; im[i] *= s; }
    }
  }
}

export const nextPow2 = (n: number): number => {
  let s = 1;
  while (s < n) s <<= 1;
  return s;
};

/**
 * Causal convolution of x with h by overlap-add, output the length of x (the tail is cut).
 * Same values as direct convolution to float64 rounding.
 */
export function fftConvolve(h: ArrayLike<number>, x: ArrayLike<number>): Float64Array {
  const y = new Float64Array(x.length);
  if (h.length === 0 || x.length === 0) return y;
  const size = Math.max(64, nextPow2(8 * h.length));
  const block = size - h.length + 1;
  const fft = FFT.of(size);
  const hr = new Float64Array(size), hi = new Float64Array(size);
  for (let i = 0; i < h.length; i++) hr[i] = h[i];
  fft.transform(hr, hi);
  const xr = new Float64Array(size), xi = new Float64Array(size);
  // two blocks per transform pair: block A in the real part, block B in the imaginary part (h is real, so they stay apart)
  for (let start = 0; start < x.length; start += 2 * block) {
    xr.fill(0); xi.fill(0);
    const lenA = Math.min(block, x.length - start);
    for (let i = 0; i < lenA; i++) xr[i] = x[start + i];
    const startB = start + block;
    const lenB = Math.max(0, Math.min(block, x.length - startB));
    for (let i = 0; i < lenB; i++) xi[i] = x[startB + i];
    fft.transform(xr, xi);
    for (let i = 0; i < size; i++) {
      const r = xr[i] * hr[i] - xi[i] * hi[i];
      xi[i] = xr[i] * hi[i] + xi[i] * hr[i];
      xr[i] = r;
    }
    fft.transform(xr, xi, true);
    const endA = Math.min(x.length, start + lenA + h.length - 1);
    for (let i = start; i < endA; i++) y[i] += xr[i - start];
    if (lenB > 0) {
      const endB = Math.min(x.length, startB + lenB + h.length - 1);
      for (let i = startB; i < endB; i++) y[i] += xi[i - startB];
    }
  }
  return y;
}

/** Periodic Hann window of length n. */
export function hann(n: number): Float64Array {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

/** 4-term Blackman-Harris window (low leakage, used for the distortion measure). */
export function blackmanHarris(n: number): Float64Array {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / (n - 1);
    w[i] = 0.35875 - 0.48829 * Math.cos(a) + 0.14128 * Math.cos(2 * a) - 0.01168 * Math.cos(3 * a);
  }
  return w;
}

/** Zeroth-order modified Bessel function, for Kaiser windows. */
export function besselI0(x: number): number {
  let sum = 1, term = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 60; k++) {
    term *= q / (k * k);
    sum += term;
    if (term <= sum * Number.EPSILON * 0.1) break;
  }
  return sum;
}

/** RBJ-cookbook second-order high-pass (a0 normalised to 1). */
export function highpassBiquad(fc: number, q: number, fs: number): { b0: number; b1: number; b2: number; a1: number; a2: number } {
  const w = (2 * Math.PI * fc) / fs;
  const c = Math.cos(w), alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  return { b0: (1 + c) / 2 / a0, b1: -(1 + c) / a0, b2: (1 + c) / 2 / a0, a1: (-2 * c) / a0, a2: (1 - alpha) / a0 };
}

/**
 * Minimum-phase FIR from a log-magnitude spectrum by the cepstral method.
 * `logMag` holds ln|H| at the n/2+1 bins of an n-point FFT (n a power of two).
 * `lifter` keeps only the first `lifter` cepstral coefficients (smooths the response;
 * 0 keeps all). Returns `taps` samples, the last quarter faded out with a half Hann.
 * The mean of ln|H| (cepstral c0) is dropped, so the filter has unit geometric-mean gain.
 */
export function minPhaseFromLogMag(logMag: ArrayLike<number>, n: number, taps: number, lifter = 0): Float64Array {
  const fft = FFT.of(n);
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let k = 0; k <= n / 2; k++) {
    re[k] = logMag[k];
    if (k > 0 && k < n / 2) re[n - k] = logMag[k];
  }
  fft.transform(re, im, true); // real cepstrum
  // fold to the causal (minimum-phase) cepstrum
  const folded = new Float64Array(n);
  const keep = lifter > 0 ? Math.min(lifter, n / 2 - 1) : n / 2 - 1;
  for (let i = 1; i <= keep; i++) folded[i] = 2 * re[i];
  re.fill(0); im.fill(0);
  for (let i = 0; i < n; i++) re[i] = folded[i];
  fft.transform(re, im); // log spectrum of the min-phase filter (complex)
  for (let k = 0; k < n; k++) { // exp
    const m = Math.exp(re[k]);
    const a = im[k];
    re[k] = m * Math.cos(a);
    im[k] = m * Math.sin(a);
  }
  fft.transform(re, im, true);
  const out = new Float64Array(taps);
  const fadeFrom = Math.floor(taps * 0.75);
  for (let i = 0; i < taps; i++) {
    let v = re[i];
    if (i >= fadeFrom) v *= 0.5 + 0.5 * Math.cos((Math.PI * (i - fadeFrom)) / (taps - fadeFrom));
    out[i] = v;
  }
  return out;
}

/** Magnitude and phase-free power of a real FIR on the n/2+1 bins of an n-point FFT. */
export function firSpectrum(h: ArrayLike<number>, n: number): { re: Float64Array; im: Float64Array } {
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < Math.min(h.length, n); i++) re[i] = h[i];
  FFT.of(n).transform(re, im);
  return { re, im };
}

/** Deterministic 32-bit PRNG (mulberry32); returns floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal numbers from a uniform generator (Box-Muller, one value per call). */
export function gaussian(rand: () => number): () => number {
  let spare: number | null = null;
  return () => {
    if (spare !== null) { const s = spare; spare = null; return s; }
    const u = Math.max(rand(), 1e-12), v = rand();
    const r = Math.sqrt(-2 * Math.log(u));
    spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  };
}
