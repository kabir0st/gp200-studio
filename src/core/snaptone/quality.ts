/**
 * How close is a fitted SnapTone to the NAM it came from? Judged on signals that
 * were NOT used for fitting (excitation.ts `validationSignal`: other seed, other
 * notes and chords, palm mutes, a noise burst, a sweep, a steady tone), at several
 * input levels.
 *
 * Numbers per level (and per kind of material):
 *  - error-to-signal ratio in dB, without any gain correction and after the best
 *    single gain (the latter forgives a pure level offset; polarity is part of the
 *    target, see hypothesis.polarity),
 *  - level difference in dB (RMS of the model over RMS of the NAM),
 *  - spectral difference per octave band (31 Hz .. 16 kHz, dB of band power model
 *    over NAM) and a weighted summary: the mean absolute band difference after
 *    removing the overall level offset, weighting each band by how loud it is in the
 *    NAM (full weight within 0 dB of the loudest band, none 40 dB below),
 *  - a THD-like figure for the steady 196 Hz tone: harmonics 2..10 over the
 *    fundamental, in dB, for the NAM and for the model.
 *
 * Everything compares the model of the pedal AS HYPOTHESISED (hypothesis.ts), so it
 * says nothing about how the real pedal will sound until the hypothesis is checked.
 * The NAM's own output offset (its response to silence) is removed, as in the fit.
 */
import type { SnapToneParams } from './container.ts';
import { blackmanHarris, FFT, hann } from './dsp.ts';
import { validationSignal, VALIDATION_LEVELS_DB, VALIDATION_TONE_HZ, type Excitation, type PieceKind } from './excitation.ts';
import { runHypothesisAligned, type SnapToneHypothesis } from './hypothesis.ts';
import { renderThrough, type FitTarget } from './target.ts';

export const BAND_CENTERS_HZ: readonly number[] = Array.from({ length: 10 }, (_, i) => 31.25 * Math.pow(2, i));

export interface Metrics {
  /** Error-to-signal ratio in dB, no gain correction. */
  esrDb: number;
  /** Error-to-signal ratio in dB after the best single gain. */
  esrBestGainDb: number;
  /** That best gain in dB (sign of the gain is ignored here; a negative best gain shows as a huge esrDb difference). */
  bestGainDb: number;
  /** 10 log10(power of model / power of NAM). */
  levelDiffDb: number;
  /** Band power of model over NAM per octave band (BAND_CENTERS_HZ), dB. */
  bandDiffDb: number[];
  /** Weighted mean absolute band difference after removing the level offset, dB. */
  weightedSpectralDiffDb: number;
}

export type Verdict = 'close' | 'noticeably different' | 'very different';

export interface LevelQuality {
  peakDb: number;
  /** All material pooled. */
  all: Metrics;
  /** Per kind of material (chord, palmMute, pluck, noise, sweep, tone). */
  byKind: Partial<Record<PieceKind, Metrics>>;
  /** THD-like measure (dB) of the NAM and of the model on the steady tone. */
  thdNamDb: number;
  thdModelDb: number;
  verdict: Verdict;
}

export interface QualityReport {
  levels: LevelQuality[];
  /** One plain-English line. */
  verdictLine: string;
}

// ------------------------------------------------------------------ the thresholds

/**
 * Verdict thresholds, per level. "close" needs all of the following; "noticeably
 * different" all of the looser ones; anything worse is "very different".
 *  - error-to-signal after best gain: close <= -12 dB (error under 25% of the
 *    amplitude; for a heavily clipped signal, waveform error is a harsh yardstick,
 *    which is why the other measures also have a say), noticeable <= -6 dB (worse than that is a clearly different sound: the pedal results on high-gain captures were -3 to -5 dB).
 *  - level: close within 1.5 dB (about the smallest level change heard as such),
 *    noticeable within 4 dB.
 *  - weighted spectral difference: close <= 2.5 dB, noticeable <= 6 dB (a 3 dB
 *    broad EQ error is plainly audible; a 6 dB mean error is a different tone).
 *  - distortion: THD-like figures within 6 dB of each other (close) / 15 dB.
 */
export const THRESHOLDS = Object.freeze({
  close: { esrBestGainDb: -12, levelDiffDb: 1.5, spectralDiffDb: 2.5, thdDiffDb: 6 },
  noticeable: { esrBestGainDb: -6, levelDiffDb: 4, spectralDiffDb: 6, thdDiffDb: 15 },
});

export function classify(m: Pick<Metrics, 'esrBestGainDb' | 'levelDiffDb' | 'weightedSpectralDiffDb'>, thdDiffDb: number): Verdict {
  const within = (t: typeof THRESHOLDS.close): boolean =>
    m.esrBestGainDb <= t.esrBestGainDb && Math.abs(m.levelDiffDb) <= t.levelDiffDb && m.weightedSpectralDiffDb <= t.spectralDiffDb && Math.abs(thdDiffDb) <= t.thdDiffDb;
  if (within(THRESHOLDS.close)) return 'close';
  if (within(THRESHOLDS.noticeable)) return 'noticeably different';
  return 'very different';
}

const fmtDb = (v: number): string => `${v >= 0 ? '+' : '-'}${Math.abs(v).toFixed(1)} dB`;

/** One line for the whole report, e.g. "Close at -40 and -30 dBFS; noticeably different at -10 dBFS (level +2.1 dB, ...)". */
export function verdictLine(levels: readonly LevelQuality[]): string {
  if (levels.length === 0) return 'No levels were checked.';
  if (levels.every((l) => l.verdict === 'close')) return `Close to the NAM at all ${levels.length} levels checked.`;
  if (levels.every((l) => l.verdict === 'very different')) return 'Very different from the NAM at every level checked.';
  const parts: string[] = [];
  for (const v of ['close', 'noticeably different', 'very different'] as const) {
    const at = levels.filter((l) => l.verdict === v);
    if (at.length === 0) continue;
    const name = v === 'close' ? 'Close' : v === 'noticeably different' ? 'noticeably different' : 'very different';
    const worst = v === 'close' ? '' : ` (worst: ${describeWorst(at)})`;
    parts.push(`${name} at ${at.map((l) => l.peakDb).join(', ')} dBFS${worst}`);
  }
  const s = parts.join('; ');
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;
}

function describeWorst(levels: readonly LevelQuality[]): string {
  const w = levels.reduce((a, b) => (b.all.esrBestGainDb > a.all.esrBestGainDb ? b : a));
  const bits: string[] = [];
  if (Math.abs(w.all.levelDiffDb) > THRESHOLDS.close.levelDiffDb) bits.push(`level ${fmtDb(w.all.levelDiffDb)}`);
  if (w.all.weightedSpectralDiffDb > THRESHOLDS.close.spectralDiffDb) bits.push(`tone off by ${w.all.weightedSpectralDiffDb.toFixed(1)} dB`);
  const thd = Math.max(w.thdModelDb, w.thdNamDb) > -50 ? w.thdModelDb - w.thdNamDb : 0;
  if (Math.abs(thd) > THRESHOLDS.close.thdDiffDb) bits.push(`distortion ${fmtDb(thd)}`);
  if (w.all.esrBestGainDb > THRESHOLDS.close.esrBestGainDb) bits.push(`waveform error ${w.all.esrBestGainDb.toFixed(1)} dB`);
  return `${w.peakDb} dBFS: ${bits.join(', ') || 'small differences'}`;
}

// ------------------------------------------------------------------- measurements

type Range = readonly [number, number];

/** Compare ref and got over the given sample ranges. Skips ranges shorter than a frame for the spectrum. */
export function compareRanges(ref: ArrayLike<number>, got: ArrayLike<number>, ranges: readonly Range[], fs: number): Metrics {
  let rr = 0, gg = 0, rg = 0, ee = 0;
  for (const [a, b] of ranges) {
    for (let i = a; i < b; i++) {
      const r = ref[i], g = got[i], d = g - r;
      rr += r * r; gg += g * g; rg += r * g; ee += d * d;
    }
  }
  const tiny = 1e-30;
  const esrDb = 10 * Math.log10((ee + tiny) / (rr + tiny));
  const best = rg / (gg + tiny);
  const eBest = Math.max(rr - rg * rg / (gg + tiny), 0);
  const esrBestGainDb = 10 * Math.log10((eBest + tiny) / (rr + tiny));
  const levelDiffDb = 10 * Math.log10((gg + tiny) / (rr + tiny));
  const { bandDiffDb, weighted } = octaveBandDiff(ref, got, ranges, fs);
  return { esrDb, esrBestGainDb, bestGainDb: 20 * Math.log10(Math.abs(best) + tiny), levelDiffDb, bandDiffDb, weightedSpectralDiffDb: weighted };
}

const SPEC_N = 4096;

function octaveBandDiff(ref: ArrayLike<number>, got: ArrayLike<number>, ranges: readonly Range[], fs: number): { bandDiffDb: number[]; weighted: number } {
  const fft = FFT.of(SPEC_N), win = hann(SPEC_N);
  const re = new Float64Array(SPEC_N), im = new Float64Array(SPEC_N);
  const half = SPEC_N / 2 + 1;
  const pr = new Float64Array(half), pg = new Float64Array(half);
  const run = (sig: ArrayLike<number>, p: Float64Array, a: number): void => {
    for (let i = 0; i < SPEC_N; i++) { re[i] = win[i] * sig[a + i]; im[i] = 0; }
    fft.transform(re, im);
    for (let k = 0; k < half; k++) p[k] += re[k] * re[k] + im[k] * im[k];
  };
  for (const [a, b] of ranges) {
    for (let s = a; s + SPEC_N <= b; s += SPEC_N / 2) { run(ref, pr, s); run(got, pg, s); }
  }
  const binHz = fs / SPEC_N;
  const bandR: number[] = [], bandG: number[] = [];
  for (const c of BAND_CENTERS_HZ) {
    const lo = c / Math.SQRT2, hi = c * Math.SQRT2;
    let sr = 0, sg = 0;
    for (let k = Math.ceil(lo / binHz); k < half && k * binHz < hi; k++) { sr += pr[k]; sg += pg[k]; }
    bandR.push(sr); bandG.push(sg);
  }
  const tiny = 1e-30;
  const bandDiffDb = bandR.map((r, i) => 10 * Math.log10((bandG[i] + tiny) / (r + tiny)));
  const maxR = Math.max(...bandR, tiny);
  const w = bandR.map((r) => Math.min(1, Math.max(0, (10 * Math.log10((r + tiny) / maxR) + 40) / 40)));
  let sw = 0, sd = 0;
  w.forEach((wi, i) => { sw += wi; sd += wi * bandDiffDb[i]; });
  const offset = sw > 0 ? sd / sw : 0;
  let acc = 0;
  w.forEach((wi, i) => { acc += wi * Math.abs(bandDiffDb[i] - offset); });
  return { bandDiffDb, weighted: sw > 0 ? acc / sw : 0 };
}

/** THD-like: sqrt(sum of power of harmonics 2..10) over the fundamental power, in dB, from the range [a, b). */
export function thdDb(sig: ArrayLike<number>, a: number, b: number, fs: number, f0 = VALIDATION_TONE_HZ): number {
  let n = 1;
  while (n * 2 <= b - a) n *= 2;
  n = Math.min(n, 32768);
  const win = blackmanHarris(n), fft = FFT.of(n);
  const re = new Float64Array(n), im = new Float64Array(n);
  const from = b - n;
  for (let i = 0; i < n; i++) re[i] = win[i] * sig[from + i];
  fft.transform(re, im);
  const binHz = fs / n;
  const peakPower = (f: number): number => {
    const c = Math.round(f / binHz);
    let p = 0;
    for (let k = Math.max(1, c - 3); k <= Math.min(n / 2, c + 3); k++) p += re[k] * re[k] + im[k] * im[k];
    return p;
  };
  const p1 = peakPower(f0);
  let ph = 0;
  for (let h = 2; h <= 10 && h * f0 < 0.48 * fs; h++) ph += peakPower(h * f0);
  return 10 * Math.log10((ph + 1e-30) / (p1 + 1e-30));
}

// -------------------------------------------------------------------- the report

export interface ValidationLevel {
  peakDb: number;
  excitation: Excitation;
  /** The NAM's output, polarity applied, offset removed, hypothesis rate. */
  reference: Float64Array;
}

/** Render the validation material through the target once (reusable for several fitted variants). */
export function renderValidation(target: FitTarget, h: SnapToneHypothesis, levelsDb: readonly number[] = VALIDATION_LEVELS_DB, seed = 777): ValidationLevel[] {
  return levelsDb.map((peakDb) => {
    const excitation = validationSignal(h.sampleRate, peakDb, seed);
    const raw = renderThrough(target, excitation.samples, h.sampleRate);
    let dc = 0, dcN = 0;
    for (const seg of excitation.segments) {
      if (seg.kind !== 'silence') continue;
      for (let i = Math.max(seg.start, seg.end - Math.round(0.1 * h.sampleRate)); i < seg.end; i++) { dc += raw[i]; dcN++; }
    }
    dc = dcN ? dc / dcN : 0;
    const reference = new Float64Array(raw.length);
    for (let i = 0; i < raw.length; i++) reference[i] = h.polarity * (raw[i] - dc);
    return { peakDb, excitation, reference };
  });
}

/** Judge one fitted SnapTone against pre-rendered validation material. */
export function evaluateQuality(levels: readonly ValidationLevel[], params: SnapToneParams, h: SnapToneHypothesis): QualityReport {
  const fs = h.sampleRate;
  const out: LevelQuality[] = levels.map((lv) => {
    const got = runHypothesisAligned(params, h, lv.excitation.samples); // F's fixed 8-sample latency taken out
    const segs = lv.excitation.segments.filter((s) => s.kind !== 'silence');
    const all = compareRanges(lv.reference, got, segs.map((s) => [s.start, s.end] as const), fs);
    const byKind: Partial<Record<PieceKind, Metrics>> = {};
    const kinds = [...new Set(segs.map((s) => s.kind))];
    for (const k of kinds) byKind[k] = compareRanges(lv.reference, got, segs.filter((s) => s.kind === k).map((s) => [s.start, s.end] as const), fs);
    const tone = segs.find((s) => s.kind === 'tone');
    let thdNamDb = NaN, thdModelDb = NaN;
    if (tone) {
      const a = tone.start + Math.round(0.2 * fs); // skip the fade-in and the settling
      thdNamDb = thdDb(lv.reference, a, tone.end - Math.round(0.02 * fs), fs);
      thdModelDb = thdDb(got, a, tone.end - Math.round(0.02 * fs), fs);
    }
    // distortion only counts when at least one side has audible harmonics (above -50 dB re the fundamental)
    const thdDiff = Number.isFinite(thdNamDb) && Math.max(thdNamDb, thdModelDb) > -50 ? thdModelDb - thdNamDb : 0;
    return { peakDb: lv.peakDb, all, byKind, thdNamDb, thdModelDb, verdict: classify(all, thdDiff) };
  });
  return { levels: out, verdictLine: verdictLine(out) };
}
