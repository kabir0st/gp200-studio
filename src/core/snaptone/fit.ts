/**
 * Fit a SnapTone (two biquads, four curve numbers, a 128-tap and a <=1024-tap
 * filter) to a NAM model, under a configurable hypothesis about what the pedal
 * does with those parts (hypothesis.ts). Our own method, written from scratch.
 *
 * THE MODEL. The chain is a Hammerstein-Wiener-like sandwich: linear stages before
 * the curve, the static curve, linear stages after it, in the hypothesis's order
 * (default, MEASURED on the pedal: biquadA, ir1, curve, biquadB, ir2, then the fixed pedal
 * response F). arr2 (`ir2`) must come after the curve; it is the "free" filter that is solved in
 * closed form, everything else is parametrised. biquadB sits AFTER the curve.
 *
 * THE METHOD.
 *  1. Excitation (excitation.ts): our own deterministic ~11 s signal of pink noise,
 *     sweeps, plucked notes, chords and palm mutes, peak levels -60..-3 dBFS. It is
 *     rendered through the target (resampling when the hypothesis rate differs from
 *     the model's), giving the training pair (x, y). y is multiplied by the
 *     hypothesis polarity and divided by its outputScale, because that is what the
 *     blob chain itself has to output.
 *  2. Frames. The training pair is cut into 4096-sample Hann frames (50% overlap)
 *     inside the pieces. Each frame is weighted by 1/(mean power of its piece), so a
 *     -60 dBFS piece counts as much as a -3 dBFS one. Spectra of y are computed once.
 *  3. Small-signal response. From the quietest frames (<= -45 dBFS peak) the
 *     regularised cross-spectral division H = S_xy / (S_xx + lambda) estimates the
 *     NAM's near-linear complex response over the excited band, edges held flat.
 *  4. biquadA / biquadB. If H rolls off at the low end (-3 dB point 20..400 Hz) biquadA (pre-curve)
 *     becomes the RBJ high-pass (Q in {0.5, 0.707, 1}) that matches it, tightening the bass before
 *     the saturation. biquadB (post-curve) is a 20 Hz
 *     Q 0.707 high-pass used as a DC / subsonic blocker; the NAM's real low-end shape is left to arr2
 *     (see FitOptions.biquadA / biquadB).
 *  5. arr1 (the BROAD EQ). The remaining magnitude |H| / (|biquadA| |biquadB|) is smoothed in
 *     1/3 octave bands, clamped to +-20 dB, and turned into a minimum-phase 128-tap
 *     filter through the cepstrum (only the first 24 cepstral terms are kept, so it
 *     is smooth; 128 taps cannot hold narrow detail anyway). A weight alpha in [0,1]
 *     on the log magnitude decides how much of the broad EQ happens in arr1 (and so
 *     in front of the curve, where it shapes what the curve sees) rather than in arr2.
 *  6. The curve and the split. alpha and the curve form's shape parameters (theta)
 *     are tuned by a derivative-free search (coarse line scan, then Nelder-Mead).
 *     For each candidate the chain is run up to the curve and through the other fixed
 *     stages to get u, and arr2 is then the closed-form weighted Wiener solution
 *     H2 = S_uy* / (S_uu + lambda) pooled over all levels, so arr2 is always
 *     re-fitted jointly with the curve. The cost is the weighted unexplained share of
 *     y's power, sum_k [S_yy - |S_yu|^2 / (S_uu + lambda)] / sum_k S_yy, which needs
 *     no time-domain convolution, only one FFT pair per two frames.
 *  7. arr2 = IFFT of H2 / |F| (F's magnitude undone up to +6 dB and below 7 kHz, see
 *     fixedResponseCorrection), causal 1024 taps with the last 128 faded out (the energy
 *     beyond the cut is reported). Everything is rounded to float32 as the blob will
 *     store it, then the real chain is run on the training signal to report the
 *     error, the output peak and any warnings.
 *
 * LATENCY. F delays everything by 8 samples. The fit does not advance the target (arr2 is
 * causal); the chain's output is compared with the NAM after advancing it by those 8 samples.
 *
 * WHAT IT CANNOT KNOW. The level calibration (inputScale/outputScale = 1) and the pedal's behaviour
 * above ~6 kHz are unverified; the rest of the hypothesis is measured. The error numbers
 * describe our model of the pedal, not the pedal itself.
 */
import { SNAPTONE, type BiquadCoeffs, type SnapToneParams } from './container.ts';
import { FFT, fftConvolve, highpassBiquad, minPhaseFromLogMag, hann } from './dsp.ts';
import { fitExcitation, type Excitation, type FitExcitationOptions } from './excitation.ts';
import { DEFAULT_HYPOTHESIS, fixedPostFir, runHypothesisAligned, type CurveForm, type SnapToneHypothesis } from './hypothesis.ts';
import { pedalFixedMagnitude } from './pedalFixed.ts';
import { biquadFilter, biquadResponse } from './model.ts';
import type { NamModel } from '../nam/index.ts';
import { namTarget, renderThrough, type FitTarget } from './target.ts';

export interface FitOptions extends FitExcitationOptions {
  /** Skip the curve search: curve set as transparent as the form allows, alpha 0 (a "linear only" SnapTone). */
  linearOnly?: boolean;
  /** Budget of objective evaluations for the curve/alpha search (default 90). */
  maxEvals?: number;
  /** FFT size of the frames (power of two, default 4096). */
  fftSize?: number;
  /** Length of arr2 (default and maximum 1024). */
  arr2Taps?: number;
  /**
   * After the closed-form solution, scale arr2's response per frequency by 1/sqrt(coherence) (1/3-octave
   * smoothed, at most +12 dB) so the model's output POWER per band matches the NAM's, instead of the
   * least-squares answer, which is too quiet wherever the NAM's output is not predictable from its input
   * (distortion products). Costs some waveform error; matters for level and tone. Default true.
   */
  matchPower?: boolean;
  /**
   * How biquadB (the post-curve filter) is chosen. 'dc-block' (default): a fixed Q 0.707 2nd-order high-pass at
   * DC_BLOCK_HZ = 20 Hz, a pure DC / subsonic blocker for what an asymmetric curve generates. Valeton's blobs use ~40 Hz,
   * but MEASURED here (train ESR, 6 models): any corner at or above 30 Hz costs up to 13 dB (BossWN-a2: 20 Hz -14.0,
   * 30 Hz -11.0, 40 Hz -8.1, 60 Hz -3.0, none -15.9) because the NAM keeps low-frequency energy that arr2 can then only
   * restore with a very long response (arr2 is cut short by 1024 taps); a 20 Hz corner costs <= 2 dB, on 5 of 6
   * models 0.1 dB. The real low-end shape of the NAM, and any corner above that, belong in arr2 (1024 taps, free
   * shape) and, if the NAM tightens its bass before clipping, in biquadA. 'fitted': the old behaviour (detected
   * corner up to 250 Hz, post-curve); 'identity': none.
   */
  biquadB?: 'dc-block' | 'fitted' | 'identity';
  /** Corner (Hz) of the 'dc-block' high-pass (default DC_BLOCK_HZ = 20). */
  biquadBCorner?: number;
  /**
   * How biquadA (the PRE-curve filter, in front of arr1) is chosen: 'identity', or 'highpass' = the RBJ high-pass that
   * matches the NAM's detected low-end roll-off (corner 20..250 Hz): tightening the bass BEFORE the saturation is what
   * most drive pedals do and a 128-tap arr1 cannot resolve a 100+ Hz corner at 44.1 kHz.
   */
  biquadA?: 'identity' | 'highpass';
  /** Reuse an already rendered training pair (same length; for tests and the quality script). */
  trained?: { excitation: Excitation; output: Float64Array };
}

export interface FitLevelError {
  peakDb: number;
  esrDb: number;
}

export interface FitReport {
  hypothesis: SnapToneHypothesis;
  linearOnly: boolean;
  /** The model's output offset (response to silence) that was removed from the target. */
  dcOffset: number;
  /** Shape parameters of the curve form (names in curveForm.params) and the numbers written to the blob. */
  theta: number[];
  curve: [number, number, number, number];
  /** Share of the broad EQ placed in arr1 (0..1). */
  alpha: number;
  /** biquadB (post-curve) high-pass, or null for identity. */
  highpass: { fc: number; q: number } | null;
  /** biquadA (pre-curve) high-pass, or null for identity. */
  highpassA: { fc: number; q: number } | null;
  /** Error-to-signal ratio in dB of the finished chain on the training signal (no gain correction), all levels pooled, and per level. */
  trainEsrDb: number;
  trainEsrByLevel: FitLevelError[];
  /** Energy of arr2's response beyond its length, relative to all of it, in dB (more negative is better). */
  arr2TruncationDb: number;
  /** Largest |output| of the chain on the training signal, and the same for the (polarity-signed) NAM output, both after outputScale. */
  maxOutput: number;
  maxTarget: number;
  warnings: string[];
  evaluations: number;
  timingMs: { render: number; fit: number; total: number };
}

export interface FitResult {
  params: SnapToneParams;
  report: FitReport;
}

export type FitProgress = (fraction: number, stage: string) => void;

const LOG10_20 = 20 / Math.LN10;
const dbOf = (mag: number): number => LOG10_20 * Math.log(Math.max(mag, 1e-30));
const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

// ------------------------------------------------------------------ framed spectra

/** Frames of the training pair with their weights, and the spectra of y. */
class FrameSet {
  readonly n: number;
  readonly half: number;
  readonly count: number;
  readonly starts: Int32Array;
  readonly weights: Float64Array;
  /** Peak level (dBFS) of the piece each frame lies in. */
  readonly peakDb: Float64Array;
  readonly yRe: Float64Array;
  readonly yIm: Float64Array;
  readonly syy: Float64Array;
  private readonly win: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly fft: FFT;

  constructor(y: Float64Array, exc: Excitation, n: number) {
    this.n = n;
    this.half = n / 2 + 1;
    this.fft = FFT.of(n);
    this.win = hann(n);
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
    const starts: number[] = [], weights: number[] = [], peaks: number[] = [];
    for (const seg of exc.segments) {
      if (seg.kind === 'silence') continue;
      let p = 0;
      for (let i = seg.start; i < seg.end; i++) p += y[i] * y[i];
      p = p / (seg.end - seg.start) + 1e-10;
      for (let s = seg.start; s + n <= seg.end; s += n / 2) {
        starts.push(s);
        weights.push(1 / p);
        peaks.push(seg.peakDb);
      }
    }
    this.count = starts.length;
    this.starts = Int32Array.from(starts);
    this.weights = Float64Array.from(weights);
    this.peakDb = Float64Array.from(peaks);
    this.yRe = new Float64Array(this.count * this.half);
    this.yIm = new Float64Array(this.count * this.half);
    this.syy = new Float64Array(this.half);
    for (let f = 0; f < this.count; f += 2) {
      const g = f + 1 < this.count ? f + 1 : -1;
      this.pair(y, this.starts[f], y, g >= 0 ? this.starts[g] : -1);
      this.split(f, g, (k, ar, ai, br, bi, ff, gg) => {
        const o = ff * this.half + k;
        this.yRe[o] = ar; this.yIm[o] = ai;
        this.syy[k] += this.weights[ff] * (ar * ar + ai * ai);
        if (gg >= 0) {
          const p = gg * this.half + k;
          this.yRe[p] = br; this.yIm[p] = bi;
          this.syy[k] += this.weights[gg] * (br * br + bi * bi);
        }
      });
    }
  }

  /** Window frames a (real part) and b (imaginary part) and transform; b = -1 leaves the imaginary part empty. */
  private pair(a: Float64Array, sa: number, b: Float64Array, sb: number): void {
    const { n, re, im, win } = this;
    for (let i = 0; i < n; i++) re[i] = win[i] * a[sa + i];
    if (sb >= 0) for (let i = 0; i < n; i++) im[i] = win[i] * b[sb + i];
    else im.fill(0);
    this.fft.transform(re, im);
  }

  private split(f: number, g: number, visit: (k: number, ar: number, ai: number, br: number, bi: number, f: number, g: number) => void): void {
    const { n, re, im, half } = this;
    for (let k = 0; k < half; k++) {
      const nk = (n - k) & (n - 1);
      visit(k, 0.5 * (re[k] + re[nk]), 0.5 * (im[k] - im[nk]), 0.5 * (im[k] + im[nk]), 0.5 * (re[nk] - re[k]), f, g);
    }
  }

  /**
   * Accumulate S_uu and S_yu (weighted over the selected frames) for the signal u.
   * `select` is a mask per frame, or null for all frames.
   */
  accumulate(u: Float64Array, suu: Float64Array, syuRe: Float64Array, syuIm: Float64Array, select: Uint8Array | null): void {
    suu.fill(0); syuRe.fill(0); syuIm.fill(0);
    const idx: number[] = [];
    for (let f = 0; f < this.count; f++) if (!select || select[f]) idx.push(f);
    const half = this.half, yRe = this.yRe, yIm = this.yIm, w = this.weights;
    for (let j = 0; j < idx.length; j += 2) {
      const f = idx[j], g = j + 1 < idx.length ? idx[j + 1] : -1;
      this.pair(u, this.starts[f], u, g >= 0 ? this.starts[g] : -1);
      const wf = w[f], wg = g >= 0 ? w[g] : 0;
      const of = f * half, og = g >= 0 ? g * half : 0;
      this.split(f, g, (k, ar, ai, br, bi) => {
        suu[k] += wf * (ar * ar + ai * ai);
        syuRe[k] += wf * (yRe[of + k] * ar + yIm[of + k] * ai);
        syuIm[k] += wf * (yIm[of + k] * ar - yRe[of + k] * ai);
        if (g >= 0) {
          suu[k] += wg * (br * br + bi * bi);
          syuRe[k] += wg * (yRe[og + k] * br + yIm[og + k] * bi);
          syuIm[k] += wg * (yIm[og + k] * br - yRe[og + k] * bi);
        }
      });
    }
  }
}

// -------------------------------------------------------------- small-signal design

/** 1/3-octave power smoothing of |H|^2 (bins 0..half-1); returns smoothed magnitude. */
function smoothThirdOctave(magSq: Float64Array): Float64Array {
  const half = magSq.length;
  const prefix = new Float64Array(half + 1);
  for (let k = 0; k < half; k++) prefix[k + 1] = prefix[k] + magSq[k];
  const out = new Float64Array(half);
  const r = Math.pow(2, 1 / 6);
  for (let k = 0; k < half; k++) {
    const lo = Math.max(0, Math.floor(k / r)), hi = Math.min(half - 1, Math.ceil(k * r));
    out[k] = Math.sqrt((prefix[hi + 1] - prefix[lo]) / (hi - lo + 1));
  }
  return out;
}

interface SmallSignal {
  /** Smoothed magnitude of the small-signal response on the n/2+1 bins. */
  mag: Float64Array;
  /** Fraction of bins that held excitation power. */
  validFraction: number;
}

function estimateSmallSignal(frames: FrameSet, xs: Float64Array): SmallSignal {
  const half = frames.half;
  const quiet = new Uint8Array(frames.count);
  let any = false;
  for (let f = 0; f < frames.count; f++) if (frames.peakDb[f] <= -45) { quiet[f] = 1; any = true; }
  if (!any) quiet.fill(1);
  const suu = new Float64Array(half), re = new Float64Array(half), im = new Float64Array(half);
  frames.accumulate(xs, suu, re, im, quiet);
  let max = 0;
  for (let k = 0; k < half; k++) max = Math.max(max, suu[k]);
  const lambda = 1e-9 * max;
  const magSq = new Float64Array(half);
  let first = -1, last = -1;
  for (let k = 1; k < half; k++) {
    if (suu[k] > 1e-5 * max) { if (first < 0) first = k; last = k; }
    magSq[k] = (re[k] * re[k] + im[k] * im[k]) / ((suu[k] + lambda) * (suu[k] + lambda));
  }
  if (first < 0) { first = 1; last = half - 1; }
  for (let k = 0; k < first; k++) magSq[k] = magSq[first];
  for (let k = last + 1; k < half; k++) magSq[k] = magSq[last];
  let valid = 0;
  for (let k = first; k <= last; k++) valid++;
  return { mag: smoothThirdOctave(magSq), validFraction: valid / half };
}

interface HighpassFit {
  fc: number;
  q: number;
  coeffs: BiquadCoeffs;
}

/** Corner of biquadB's default DC-blocking high-pass (Hz). */
const DC_BLOCK_HZ = 20;

const IDENTITY_BIQUAD: BiquadCoeffs = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };

/** Pick biquadB: the RBJ high-pass that best matches the response's low-end roll-off, or null when there is none. */
function designHighpass(mag: Float64Array, n: number, fs: number): HighpassFit | null {
  const binHz = fs / n;
  const dB = (f: number): number => dbOf(mag[Math.min(mag.length - 1, Math.round(f / binHz))]);
  let ref = -Infinity; // the low-mid plateau: the loudest smoothed level between 100 and 600 Hz
  for (let f = 100; f <= 600; f += binHz) ref = Math.max(ref, dB(f));
  if (dB(30) > ref - 3) return null; // less than 3 dB of roll-off down to 30 Hz: no high-pass
  let cross = 400;
  for (let f = 20; f <= 400; f += binHz) if (dB(f) >= ref - 3) { cross = f; break; }
  let best: HighpassFit | null = null, bestErr = Infinity;
  for (const q of [0.5, Math.SQRT1_2, 1]) {
    for (let m = 0.6; m <= 1.6001; m += 0.05) {
      const fc = Math.min(Math.max(cross * m, 20), 250);
      const c = highpassBiquad(fc, q, fs);
      let err = 0, w = 0;
      for (let f = 20; f <= Math.min(3 * fc, 600); f += binHz) {
        const [re, im] = biquadResponse(c, f, fs);
        const d = dB(f) - ref - dbOf(Math.hypot(re, im));
        err += d * d; w++;
      }
      err /= w;
      if (err < bestErr) { bestErr = err; best = { fc, q, coeffs: c }; }
    }
  }
  return best;
}

/** Round biquad coefficients to float32 as the blob stores them. */
const frBiquad = (q: BiquadCoeffs): BiquadCoeffs => ({ b0: Math.fround(q.b0), b1: Math.fround(q.b1), b2: Math.fround(q.b2), a1: Math.fround(q.a1), a2: Math.fround(q.a2) });

// ------------------------------------------------------------ optimiser (Nelder-Mead)

function nelderMead(f: (v: Float64Array) => number, x0: Float64Array, step: Float64Array, lo: Float64Array, hi: Float64Array, maxEvals: number, evals: { n: number }): { x: Float64Array; fx: number } {
  const dim = x0.length;
  const clamp = (v: Float64Array): void => { for (let i = 0; i < dim; i++) v[i] = Math.min(hi[i], Math.max(lo[i], v[i])); };
  const pts: Float64Array[] = [x0.slice()];
  for (let i = 0; i < dim; i++) {
    const p = x0.slice();
    p[i] += p[i] + step[i] > hi[i] ? -step[i] : step[i];
    pts.push(p);
  }
  const fv = pts.map((p) => { clamp(p); evals.n++; return f(p); });
  const used0 = dim + 1;
  let used = used0;
  const c = new Float64Array(dim), xr = new Float64Array(dim), xe = new Float64Array(dim), xc = new Float64Array(dim);
  while (used < maxEvals) {
    const order = fv.map((_, i) => i).sort((a, b) => fv[a] - fv[b]);
    const sp = order.map((i) => pts[i]), sf = order.map((i) => fv[i]);
    for (let i = 0; i <= dim; i++) { pts[i] = sp[i]; fv[i] = sf[i]; }
    if (Math.abs(fv[dim] - fv[0]) < 1e-7 * (Math.abs(fv[0]) + 1e-12)) break;
    c.fill(0);
    for (let i = 0; i < dim; i++) for (let j = 0; j < dim; j++) c[j] += pts[i][j] / dim;
    for (let j = 0; j < dim; j++) xr[j] = c[j] + (c[j] - pts[dim][j]);
    clamp(xr); evals.n++; used++;
    const fr = f(xr);
    if (fr < fv[0]) {
      for (let j = 0; j < dim; j++) xe[j] = c[j] + 2 * (c[j] - pts[dim][j]);
      clamp(xe); evals.n++; used++;
      const fe = f(xe);
      if (fe < fr) { pts[dim] = xe.slice(); fv[dim] = fe; } else { pts[dim] = xr.slice(); fv[dim] = fr; }
    } else if (fr < fv[dim - 1]) {
      pts[dim] = xr.slice(); fv[dim] = fr;
    } else {
      const outside = fr < fv[dim];
      for (let j = 0; j < dim; j++) xc[j] = outside ? c[j] + 0.5 * (xr[j] - c[j]) : c[j] + 0.5 * (pts[dim][j] - c[j]);
      clamp(xc); evals.n++; used++;
      const fc = f(xc);
      if (fc < (outside ? fr : fv[dim])) { pts[dim] = xc.slice(); fv[dim] = fc; }
      else {
        for (let i = 1; i <= dim && used < maxEvals; i++) {
          for (let j = 0; j < dim; j++) pts[i][j] = pts[0][j] + 0.5 * (pts[i][j] - pts[0][j]);
          clamp(pts[i]); evals.n++; used++;
          fv[i] = f(pts[i]);
        }
      }
    }
  }
  let b = 0;
  for (let i = 1; i <= dim; i++) if (fv[i] < fv[b]) b = i;
  return { x: pts[b].slice(), fx: fv[b] };
}

// ------------------------------------------------------------------------- the fit

function validateOrder(h: SnapToneHypothesis): void {
  const ic = h.order.indexOf('curve'), i2 = h.order.indexOf('ir2');
  if (i2 < 0) throw new Error('fitSnapTone: the hypothesis order must contain ir2 (arr2 is the solved filter)');
  if (ic >= 0 && i2 < ic) throw new Error('fitSnapTone: arr2 (ir2) must come after the curve in the hypothesis order (it is solved as the post-curve filter)');
}

/** The training pair at the hypothesis rate: chain input `xs` (inputScale applied) and chain target `ys`. */
export function renderTraining(target: FitTarget, h: SnapToneHypothesis, opts: FitOptions, onProgress?: (fraction: number) => void): { excitation: Excitation; output: Float64Array } {
  if (opts.trained) return opts.trained;
  const excitation = fitExcitation(h.sampleRate, opts);
  const output = renderThrough(target, excitation.samples, h.sampleRate, onProgress);
  return { excitation, output };
}

const TAPS1 = SNAPTONE.ARR1_TAPS;

/** Fit a SnapTone to a NAM model (see the file header). */
export function fitSnapTone(model: NamModel, hypothesis: SnapToneHypothesis = DEFAULT_HYPOTHESIS, opts: FitOptions = {}, onProgress?: FitProgress): FitResult {
  return fitSnapToneToTarget(namTarget(model), hypothesis, opts, onProgress);
}

/** Fit a SnapTone to any target (a NAM model, or a fake one in tests). */
export function fitSnapToneToTarget(target: FitTarget, hypothesis: SnapToneHypothesis = DEFAULT_HYPOTHESIS, opts: FitOptions = {}, onProgress?: FitProgress): FitResult {
  const h = hypothesis;
  validateOrder(h);
  const t0 = now();
  const progress = (fr: number, stage: string): void => onProgress?.(Math.min(1, Math.max(0, fr)), stage);
  const fs = h.sampleRate;
  const n = opts.fftSize ?? 4096;
  const taps2 = Math.min(opts.arr2Taps ?? SNAPTONE.ARR2_MAX, SNAPTONE.ARR2_MAX);
  const form: CurveForm = h.curveForm;

  progress(0, 'rendering the training signal through the model');
  const { excitation: exc, output: yRaw } = renderTraining(target, h, opts, (f) => progress(0.5 * f, 'rendering the training signal through the model'));
  const tRender = now() - t0;
  const len = exc.samples.length;
  // chain input and chain target
  const xs = new Float64Array(len), ys = new Float64Array(len);
  // The model's output offset (its response to silence) cannot come from a chain of filters
  // and a zero-at-zero curve, so it is measured on the leading silence and taken out.
  let dc = 0, dcN = 0;
  for (const seg of exc.segments) {
    if (seg.kind !== 'silence') continue;
    const from = Math.max(seg.start, seg.end - Math.round(0.1 * fs));
    for (let i = from; i < seg.end; i++) { dc += yRaw[i]; dcN++; }
  }
  dc = dcN ? dc / dcN : 0;
  for (let i = 0; i < len; i++) { xs[i] = exc.samples[i] * h.inputScale; ys[i] = (h.polarity * (yRaw[i] - dc)) / h.outputScale; }

  progress(0.5, 'analysing');
  const frames = new FrameSet(ys, exc, n);
  const half = frames.half;
  const small = estimateSmallSignal(frames, xs);

  // ---- biquadB
  const hasB = h.order.includes('biquadB');
  const bMode = opts.biquadB ?? 'dc-block';
  const aMode = opts.biquadA ?? 'highpass';
  const detected = designHighpass(small.mag, n, fs);
  let hp: HighpassFit | null = null; // biquadB
  if (hasB && bMode !== 'identity') {
    hp = detected;
    if (bMode === 'dc-block') {
      const fc = opts.biquadBCorner ?? DC_BLOCK_HZ;
      hp = { fc, q: Math.SQRT1_2, coeffs: highpassBiquad(fc, Math.SQRT1_2, fs) };
    }
  }
  const hpA: HighpassFit | null = h.order.includes('biquadA') && aMode === 'highpass' ? detected : null;
  const biquadB = hp ? frBiquad(hp.coeffs) : IDENTITY_BIQUAD;
  const biquadA = hpA ? frBiquad(hpA.coeffs) : IDENTITY_BIQUAD;

  // ---- broad EQ target (log magnitude on the n/2+1 bins) with the high-pass divided out
  const binHz = fs / n;
  const logM = new Float64Array(half);
  const mid: number[] = [];
  for (let k = 0; k < half; k++) {
    const f = Math.max(k, 1) * binHz;
    let m = small.mag[k];
    for (const [on, q] of [[hp, biquadB], [hpA, biquadA]] as const) {
      if (on) { const [re, im] = biquadResponse(q, Math.max(f, 25), fs); m /= Math.max(Math.hypot(re, im), 1e-3); }
    }
    logM[k] = Math.log(Math.max(m, 1e-12));
    if (f >= 100 && f <= 5000) mid.push(logM[k]);
  }
  mid.sort((a, b) => a - b);
  const median = mid.length ? mid[mid.length >> 1] : 0;
  const lim = Math.log(10) * 1; // +-20 dB
  for (let k = 0; k < half; k++) logM[k] = Math.min(median + lim, Math.max(median - lim, logM[k]));
  const lowBin = Math.max(1, Math.round(25 / binHz));
  for (let k = 0; k < lowBin; k++) logM[k] = logM[lowBin];
  const designN = 2048, stride = n / designN;
  const logMdesign = new Float64Array(designN / 2 + 1);
  for (let k = 0; k <= designN / 2; k++) logMdesign[k] = logM[Math.min(half - 1, k * stride)];
  const designIr1 = (alpha: number): Float32Array => {
    const out = new Float32Array(TAPS1);
    if (!h.order.includes('ir1') || alpha <= 0) { out[0] = 1; return out; }
    const scaled = new Float64Array(logMdesign.length);
    for (let k = 0; k < scaled.length; k++) scaled[k] = alpha * logMdesign[k];
    const ir = minPhaseFromLogMag(scaled, designN, TAPS1, 24);
    for (let i = 0; i < TAPS1; i++) out[i] = ir[i];
    return out;
  };

  // ---- fixed leading stages (biquads before ir1/curve) are cached
  const stageList = h.order.filter((s) => s !== 'ir2');
  let lead = 0;
  while (lead < stageList.length && (stageList[lead] === 'biquadA' || stageList[lead] === 'biquadB')) lead++;
  let prefix: Float64Array = xs;
  for (let i = 0; i < lead; i++) prefix = biquadFilter(stageList[i] === 'biquadA' ? biquadA : biquadB, prefix);
  const rest = stageList.slice(lead);

  const blobFor = (theta: readonly number[]): number[] => form.toBlobNumbers(theta).map(Math.fround);
  const buildU = (theta: readonly number[], ir1: Float32Array): Float64Array => {
    let sig = prefix;
    const blob = blobFor(theta);
    for (const st of rest) {
      if (st === 'biquadA') sig = biquadFilter(biquadA, sig);
      else if (st === 'biquadB') sig = biquadFilter(biquadB, sig);
      else if (st === 'ir1') sig = fftConvolve(ir1, sig);
      else if (st === 'curve') {
        const o = new Float64Array(sig.length);
        const ap = form.apply;
        for (let i = 0; i < o.length; i++) o[i] = ap(sig[i], blob);
        sig = o;
      }
    }
    return sig;
  };

  // ---- the search
  const suu = new Float64Array(half), sre = new Float64Array(half), sim = new Float64Array(half);
  let totalYY = 0;
  for (let k = 1; k < half; k++) totalYY += frames.syy[k];
  const lambdaRel = 1e-5;
  const cost = (u: Float64Array): number => {
    frames.accumulate(u, suu, sre, sim, null);
    let mean = 0;
    for (let k = 1; k < half; k++) mean += suu[k];
    const lam = (lambdaRel * mean) / half;
    let res = 0;
    for (let k = 1; k < half; k++) res += frames.syy[k] - (sre[k] * sre[k] + sim[k] * sim[k]) / (suu[k] + lam + 1e-300);
    return res / totalYY;
  };

  const specs = form.params;
  const dim = specs.length + 1; // theta..., alpha
  const toTheta = (v: Float64Array): number[] => specs.map((s, i) => (s.log ? Math.exp(v[i]) : v[i]));
  const lo = new Float64Array(dim), hi = new Float64Array(dim), step = new Float64Array(dim);
  specs.forEach((s, i) => { lo[i] = s.log ? Math.log(s.min) : s.min; hi[i] = s.log ? Math.log(s.max) : s.max; step[i] = s.log ? 0.7 : 0.4; });
  lo[dim - 1] = 0; hi[dim - 1] = 1; step[dim - 1] = 0.25;
  const evals = { n: 0 };
  const evalV = (v: Float64Array): number => cost(buildU(toTheta(v), designIr1(v[dim - 1])));

  let best: Float64Array;
  if (opts.linearOnly || (specs.length === 0 && !h.order.includes('ir1'))) {
    best = new Float64Array(dim);
    specs.forEach((s, i) => { best[i] = s.log ? Math.log(form.transparent[i]) : form.transparent[i]; });
    best[dim - 1] = 0;
  } else {
    const maxEvals = opts.maxEvals ?? 90;
    progress(0.55, 'searching the curve');
    // coarse scan: all drive-like parameters equal, alpha 0.5
    const grid = [0.05, 0.15, 0.4, 1, 2.5, 6, 15, 40, 100, 250, 600, 1500];
    let bestScan = Infinity;
    best = new Float64Array(dim);
    for (let gi = 0; gi < grid.length; gi++) {
      const v = new Float64Array(dim);
      specs.forEach((s, i) => { v[i] = s.log ? Math.log(Math.min(s.max, Math.max(s.min, grid[gi]))) : s.init; });
      v[dim - 1] = 0.5;
      const c = evalV(v);
      evals.n++;
      if (c < bestScan) { bestScan = c; best = v; }
      progress(0.55 + 0.15 * ((gi + 1) / grid.length), 'searching the curve');
    }
    const remaining = Math.max(dim + 2, maxEvals - grid.length);
    const res = nelderMead(evalV, best, step, lo, hi, remaining, evals);
    if (res.fx < bestScan) best = res.x;
    progress(0.9, 'solving arr2');
  }

  // ---- final arr2 (closed form at the best point)
  const theta = toTheta(best);
  const alpha = best[dim - 1];
  const arr1 = designIr1(alpha);
  const u = buildU(theta, arr1);
  frames.accumulate(u, suu, sre, sim, null);
  let mean = 0;
  for (let k = 1; k < half; k++) mean += suu[k];
  const lam = (lambdaRel * mean) / half;
  const fre = new Float64Array(n), fim = new Float64Array(n);
  const boost = opts.matchPower === false ? null : powerMatchBoost(frames.syy, suu, sre, sim);
  const fixedCorr = fixedResponseCorrection(h, n);
  for (let k = 0; k < half; k++) {
    const d = suu[k] + lam + 1e-300;
    const b = (boost ? boost[k] : 1) * fixedCorr[k];
    fre[k] = (b * sre[k]) / d;
    fim[k] = (b * sim[k]) / d; // S_yu = sum Y conj(U): H = S_yu / S_uu
    if (k > 0 && k < n / 2) { fre[n - k] = fre[k]; fim[n - k] = -fim[k]; }
  }
  fim[0] = 0; fim[n / 2] = 0;
  FFT.of(n).transform(fre, fim, true);
  let eAll = 0, eKept = 0;
  for (let i = 0; i < n / 2; i++) { const e = fre[i] * fre[i]; eAll += e; if (i < taps2) eKept += e; }
  const arr2 = new Float32Array(taps2);
  const fadeFrom = Math.max(0, taps2 - Math.min(128, taps2 >> 2));
  for (let i = 0; i < taps2; i++) {
    let v = fre[i];
    if (i >= fadeFrom) v *= 0.5 + 0.5 * Math.cos((Math.PI * (i - fadeFrom)) / Math.max(1, taps2 - fadeFrom));
    arr2[i] = v;
  }
  const truncDb = 10 * Math.log10(Math.max(eAll - eKept, 1e-30) / Math.max(eAll, 1e-30));

  const curveNumbers = form.toBlobNumbers(theta).map(Math.fround) as [number, number, number, number];
  const params: SnapToneParams = { biquadA, biquadB, curve: curveNumbers, arr1, arr2 };

  // ---- verify with the real chain
  progress(0.93, 'checking');
  const check = runHypothesisAligned(params, h, exc.samples); // F's fixed latency taken out
  const warnings: string[] = [];
  const { esrByLevel, esrAll } = esrReport(exc, check, ys, h.outputScale);
  let maxOut = 0, maxTarget = 0;
  for (let i = 0; i < len; i++) { maxOut = Math.max(maxOut, Math.abs(check[i])); maxTarget = Math.max(maxTarget, Math.abs(ys[i] * h.outputScale)); }
  const finite = (a: ArrayLike<number>): boolean => { for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) return false; return true; };
  if (!finite(arr1) || !finite(arr2) || !finite(curveNumbers) || !finite(check)) warnings.push('non-finite values in the fitted SnapTone');
  if (maxOut > 1) warnings.push(`output peaks at ${dbOf(maxOut).toFixed(1)} dBFS on the training signal: it would clip`);
  if (truncDb > -30) warnings.push(`arr2 is cut short: ${truncDb.toFixed(0)} dB of the needed response lies beyond ${taps2} taps`);
  if (esrAll > -6) warnings.push(`poor fit on the training signal (${esrAll.toFixed(1)} dB error-to-signal)`);
  if (small.validFraction < 0.5) warnings.push('the excitation covered under half of the spectrum');
  if (!opts.linearOnly) {
    specs.forEach((sp, i) => {
      const at = Math.abs(best[i] - lo[i]) < 1e-3 * (hi[i] - lo[i]) ? 'lower' : Math.abs(best[i] - hi[i]) < 1e-3 * (hi[i] - lo[i]) ? 'upper' : null;
      if (at) warnings.push(`curve parameter ${sp.name} ended at its ${at} limit (${theta[i].toPrecision(3)})`);
    });
  }
  if (biquadPoleRadius(biquadB) >= 1) warnings.push('biquadB is not stable');
  if (biquadPoleRadius(biquadA) >= 1) warnings.push('biquadA is not stable');

  progress(1, 'done');
  return {
    params,
    report: {
      hypothesis: h,
      linearOnly: !!opts.linearOnly,
      dcOffset: dc,
      theta,
      curve: curveNumbers,
      alpha,
      highpass: hp ? { fc: hp.fc, q: hp.q } : null,
      highpassA: hpA ? { fc: hpA.fc, q: hpA.q } : null,
      trainEsrDb: esrAll,
      trainEsrByLevel: esrByLevel,
      arr2TruncationDb: truncDb,
      maxOutput: maxOut,
      maxTarget,
      warnings,
      evaluations: evals.n,
      timingMs: { render: tRender, fit: now() - t0 - tRender, total: now() - t0 },
    },
  };
}

/**
 * Per-bin factor that undoes the pedal's fixed response F (pedalFixed.ts) in arr2: H2 = H2_eff / |F|, where H2_eff is
 * what the Wiener solution says the post-curve path must do in total. Only F's MAGNITUDE is divided out; its 8-sample
 * delay stays (it cannot be undone by a causal filter), which is why training and quality compare the NAM against the
 * chain output advanced by 8 samples (runHypothesisAligned) instead of advancing the target (that would ask arr2 for a
 * non-causal response). The boost is capped at +6 dB, and it is not applied above 7 kHz (F is only approximate there:
 * the pedal's gain fluctuates by +-2 dB from run to run), with a cosine fade from full correction at 6 kHz.
 */
function fixedResponseCorrection(h: SnapToneHypothesis, n: number): Float64Array {
  const half = n / 2 + 1;
  const out = new Float64Array(half).fill(1);
  const f = fixedPostFir(h);
  if (!f) return out;
  for (let k = 0; k < half; k++) {
    const hz = (k * h.sampleRate) / n;
    if (hz >= 7000) continue;
    const boost = Math.min(2, 1 / Math.max(pedalFixedMagnitude(f, hz, h.sampleRate), 1e-3));
    const fade = hz <= 6000 ? 1 : 0.5 + 0.5 * Math.cos((Math.PI * (hz - 6000)) / 1000);
    out[k] = 1 + (boost - 1) * fade;
  }
  return out;
}

/** Per-bin factor 1/sqrt(coherence), coherence smoothed over 1/3 octave, capped at +12 dB. */
function powerMatchBoost(syy: Float64Array, suu: Float64Array, sre: Float64Array, sim: Float64Array): Float64Array {
  const half = syy.length;
  const cross = new Float64Array(half);
  for (let k = 0; k < half; k++) cross[k] = sre[k] * sre[k] + sim[k] * sim[k];
  const a = smoothPower(syy), b = smoothPower(suu), c = smoothPower(cross);
  const out = new Float64Array(half);
  for (let k = 0; k < half; k++) {
    const coh = Math.min(1, c[k] / (a[k] * b[k] + 1e-300));
    out[k] = 1 / Math.sqrt(Math.max(coh, 1 / 16));
  }
  return out;
}

/** Mean of `v` over +-1/6 octave around each bin. */
function smoothPower(v: Float64Array): Float64Array {
  const half = v.length;
  const prefix = new Float64Array(half + 1);
  for (let k = 0; k < half; k++) prefix[k + 1] = prefix[k] + v[k];
  const out = new Float64Array(half), r = Math.pow(2, 1 / 6);
  for (let k = 0; k < half; k++) {
    const lo = Math.max(0, Math.floor(k / r)), hi = Math.min(half - 1, Math.ceil(k * r));
    out[k] = (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1);
  }
  return out;
}

function biquadPoleRadius(q: BiquadCoeffs): number {
  const disc = q.a1 * q.a1 - 4 * q.a2;
  if (disc >= 0) { const s = Math.sqrt(disc); return Math.max(Math.abs((-q.a1 + s) / 2), Math.abs((-q.a1 - s) / 2)); }
  return Math.sqrt(q.a2);
}

/** Error-to-signal (dB) per training level and pooled, chain output `got` against target `ys` (after outputScale). */
function esrReport(exc: Excitation, got: Float64Array, ys: Float64Array, outScale: number): { esrByLevel: FitLevelError[]; esrAll: number } {
  const byLevel = new Map<number, { e: number; s: number }>();
  let eAll = 0, sAll = 0;
  for (const seg of exc.segments) {
    if (seg.kind === 'silence') continue;
    let e = 0, s = 0;
    for (let i = seg.start; i < seg.end; i++) {
      const t = ys[i] * outScale, d = got[i] - t;
      e += d * d; s += t * t;
    }
    const cur = byLevel.get(seg.peakDb) ?? { e: 0, s: 0 };
    cur.e += e; cur.s += s;
    byLevel.set(seg.peakDb, cur);
    eAll += e / (s + 1e-30) ; sAll += 1;
  }
  const db = (e: number, s: number): number => 10 * Math.log10((e + 1e-30) / (s + 1e-30));
  const esrByLevel = [...byLevel.entries()].sort((a, b) => a[0] - b[0]).map(([peakDb, v]) => ({ peakDb, esrDb: db(v.e, v.s) }));
  // pooled = mean of per-piece ratios, so quiet and loud pieces count equally (as in the fit)
  return { esrByLevel, esrAll: 10 * Math.log10(eAll / Math.max(sAll, 1) + 1e-30) };
}
