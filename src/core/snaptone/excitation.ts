/**
 * Our own test material for SnapTone fitting and checking. Deterministic (seeded
 * PRNG, no files), built from first principles:
 *
 *  - logarithmic sweeps (every frequency at a steady level),
 *  - band-limited pink-ish noise (a flat-in-log-frequency random excitation),
 *  - plucked-string-like bursts: a few notes whose partials decay faster the
 *    higher they are, with a little pick noise, so level and spectrum change the
 *    way a guitar's do,
 *  - palm-muted low notes (very short decays),
 *  - steady sine tones (for a distortion read-out).
 *
 * `fitExcitation` is the signal the fitter trains on: the same kinds of material
 * at peak levels from -60 to -3 dBFS, so the NAM is seen both in its small-signal
 * (almost linear) state and while it saturates. `validationSignal` makes material
 * from different seeds and different notes, for judging a finished fit on signals
 * that were not used for training.
 *
 * Every piece is peak-normalised to its stated level, and `segments` says where
 * each piece lies so the fitter can weight them per level.
 */
import { gaussian, mulberry32 } from './dsp.ts';

export type PieceKind = 'sweep' | 'noise' | 'pluck' | 'chord' | 'palmMute' | 'tone' | 'silence';

export interface Segment {
  kind: PieceKind;
  /** Peak level of the piece in dBFS (-Infinity for silence). */
  peakDb: number;
  /** First sample and one past the last. */
  start: number;
  end: number;
}

export interface Excitation {
  sampleRate: number;
  samples: Float32Array;
  segments: Segment[];
}

const dbToLin = (db: number): number => Math.pow(10, db / 20);

/** MIDI note to Hz. */
const hz = (midi: number): number => 440 * Math.pow(2, (midi - 69) / 12);

function normalise(x: Float64Array, peakDb: number): Float64Array {
  let m = 0;
  for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i]));
  const g = m > 0 ? dbToLin(peakDb) / m : 0;
  for (let i = 0; i < x.length; i++) x[i] *= g;
  return x;
}

/** Log sweep f0 -> f1 over `seconds`, with 10 ms fades. */
export function logSweep(fs: number, seconds: number, f0: number, f1: number): Float64Array {
  const n = Math.round(seconds * fs), x = new Float64Array(n);
  const k = Math.log(f1 / f0);
  const fade = Math.round(0.01 * fs);
  for (let i = 0; i < n; i++) {
    const t = i / fs;
    let v = Math.sin(((2 * Math.PI * f0 * seconds) / k) * (Math.exp((t / seconds) * k) - 1));
    if (i < fade) v *= i / fade;
    if (n - 1 - i < fade) v *= (n - 1 - i) / fade;
    x[i] = v;
  }
  return x;
}

/**
 * Band-limited noise with roughly equal power per octave ("pink"), by summing
 * random-phase sines on a log-spaced grid (about 12 lines per octave, jittered).
 */
export function pinkNoise(fs: number, seconds: number, rand: () => number, f0 = 30, f1 = 0.42 * fs): Float64Array {
  const n = Math.round(seconds * fs), x = new Float64Array(n);
  const lines = Math.round(12 * Math.log2(f1 / f0));
  for (let l = 0; l < lines; l++) {
    const f = f0 * Math.pow(f1 / f0, (l + rand()) / lines);
    const ph = 2 * Math.PI * rand();
    const w = (2 * Math.PI * f) / fs;
    // equal power per octave: amplitude proportional to sqrt(df) ~ sqrt(f) at constant lines/octave -> constant
    const a = 1;
    // recursive oscillator avoids a sin() per sample
    const c = 2 * Math.cos(w);
    let s1 = Math.sin(ph - w), s2 = Math.sin(ph - 2 * w);
    for (let i = 0; i < n; i++) {
      const s = c * s1 - s2;
      x[i] += a * s;
      s2 = s1; s1 = s;
    }
  }
  return x;
}

export interface NoteSpec {
  midi: number;
  /** Seconds after the piece starts. */
  at: number;
  amp: number;
}

/** Add one plucked-string-like note (decaying harmonic stack + pick noise) into x. */
function addPluck(x: Float64Array, fs: number, note: NoteSpec, decay: number, harmonics: number, noise: () => number): void {
  const f0 = hz(note.midi), start = Math.round(note.at * fs);
  const inharm = 1 + 0.0002 * note.midi / 12; // slight string stiffness
  const phases: number[] = [];
  for (let h = 1; h <= harmonics; h++) phases.push(h * 1.7);
  const tail = Math.min(x.length, start + Math.round(Math.min(4 / decay, 3) * fs));
  for (let h = 1; h <= harmonics; h++) {
    const f = f0 * h * inharm * Math.sqrt(1 + 0.0001 * h * h);
    if (f > 0.45 * fs) break;
    const w = (2 * Math.PI * f) / fs;
    const hd = decay * (1 + 0.35 * (h - 1)); // higher partials die first
    const g = Math.exp(-hd / fs);
    let env = note.amp / h, ph = phases[h - 1];
    for (let i = start; i < tail; i++) {
      x[i] += env * Math.sin(ph);
      ph += w; env *= g;
      if (env < 1e-5) break;
    }
  }
  // pick noise: a few ms of decaying noise
  const nn = Math.min(Math.round(0.006 * fs), x.length - start);
  for (let i = 0; i < nn; i++) x[start + i] += note.amp * 0.25 * noise() * Math.exp((-5 * i) / nn);
}

interface PluckPieceOptions {
  seconds: number;
  notes: NoteSpec[];
  decay: number;
  harmonics: number;
}

function pluckPiece(fs: number, o: PluckPieceOptions, rand: () => number): Float64Array {
  const x = new Float64Array(Math.round(o.seconds * fs));
  const g = gaussian(rand);
  for (const note of o.notes) addPluck(x, fs, note, o.decay, o.harmonics, g);
  return x;
}

/** Random single-note line in E standard range, `count` notes spread over `seconds`. */
function linePiece(fs: number, seconds: number, count: number, lo: number, hi: number, decay: number, rand: () => number): Float64Array {
  const notes: NoteSpec[] = [];
  for (let i = 0; i < count; i++) {
    notes.push({ midi: lo + Math.floor(rand() * (hi - lo + 1)), at: (i * seconds) / count + 0.01 * rand(), amp: 0.5 + 0.5 * rand() });
  }
  return pluckPiece(fs, { seconds, notes, decay, harmonics: 14 }, rand);
}

/** Strummed chord: `rootMidi` plus chord tones, each string started a few ms apart. */
function chordPiece(fs: number, seconds: number, rootMidi: number, intervals: number[], rand: () => number): Float64Array {
  const notes = intervals.map((iv, i) => ({ midi: rootMidi + iv, at: 0.012 * i + 0.002 * rand(), amp: 0.6 + 0.4 * rand() }));
  return pluckPiece(fs, { seconds, notes, decay: 1.6, harmonics: 12 }, rand);
}

function tonePiece(fs: number, seconds: number, f: number): Float64Array {
  const n = Math.round(seconds * fs), x = new Float64Array(n);
  const fade = Math.round(0.02 * fs);
  for (let i = 0; i < n; i++) {
    let v = Math.sin((2 * Math.PI * f * i) / fs);
    if (i < fade) v *= i / fade;
    if (n - 1 - i < fade) v *= (n - 1 - i) / fade;
    x[i] = v;
  }
  return x;
}

class Builder {
  readonly segments: Segment[] = [];
  private readonly chunks: Float64Array[] = [];
  private length = 0;
  private readonly fs: number;
  private readonly gapSeconds: number;
  constructor(fs: number, gapSeconds = 0.1) {
    this.fs = fs;
    this.gapSeconds = gapSeconds;
  }

  add(kind: PieceKind, x: Float64Array, peakDb: number): void {
    normalise(x, peakDb);
    this.chunks.push(x);
    this.segments.push({ kind, peakDb, start: this.length, end: this.length + x.length });
    this.length += x.length;
    const gap = Math.round(this.gapSeconds * this.fs);
    this.chunks.push(new Float64Array(gap));
    this.length += gap;
  }

  /** Digital silence, used first so the fitter can read the model's offset. */
  addSilence(seconds: number): void {
    const n = Math.round(seconds * this.fs);
    this.chunks.push(new Float64Array(n));
    this.segments.push({ kind: 'silence', peakDb: -Infinity, start: this.length, end: this.length + n });
    this.length += n;
  }

  build(): { samples: Float32Array } {
    const out = new Float32Array(this.length);
    let at = 0;
    for (const c of this.chunks) {
      for (let i = 0; i < c.length; i++) out[at + i] = c[i];
      at += c.length;
    }
    return { samples: out };
  }
}

export interface FitExcitationOptions {
  seed?: number;
  /** Scales every piece's duration (default 1: about 12 s). */
  durationScale?: number;
}

/** Peak levels (dBFS) of the training pieces. */
export const FIT_LEVELS_DB: readonly number[] = [-60, -48, -36, -27, -18, -12, -6, -3];

/**
 * Training signal: deterministic for a given seed and sample rate, about 11 s long
 * at the default scale. Quiet pieces (<= -48 dBFS) are noise and sweeps for the linear
 * (small-signal) estimate; louder levels are plucks, chords, palm mutes and noise.
 */
export function fitExcitation(fs: number, opts: FitExcitationOptions = {}): Excitation {
  const rand = mulberry32(opts.seed ?? 20240611);
  const s = (opts.durationScale ?? 1) * 0.75;
  const b = new Builder(fs);
  b.addSilence(0.3); // lets the model settle and shows its output offset
  const L = FIT_LEVELS_DB;
  // small-signal estimates: noise, then a sweep
  b.add('noise', pinkNoise(fs, 1.4 * s, rand), L[0]);
  b.add('noise', pinkNoise(fs, 1.4 * s, rand), L[1]);
  b.add('sweep', logSweep(fs, 1.0 * s, 25, 0.42 * fs), L[1]);
  // level ladder with noise
  for (const lv of [L[2], L[4], L[6]]) b.add('noise', pinkNoise(fs, 0.5 * s, rand), lv);
  // plucked material across the dynamic range
  for (const lv of [L[2], L[3], L[4], L[5], L[6], L[7]]) {
    b.add('pluck', linePiece(fs, 0.8 * s, 3, 40, 64, 3, rand), lv);
  }
  b.add('chord', chordPiece(fs, 0.8 * s, 45, [0, 7, 12, 16, 19, 24], rand), L[3]);
  b.add('chord', chordPiece(fs, 0.8 * s, 52, [0, 7, 12, 15, 19], rand), L[5]);
  b.add('palmMute', linePiece(fs, 0.6 * s, 6, 40, 50, 22, rand), L[6]);
  b.add('sweep', logSweep(fs, 0.8 * s, 40, 0.4 * fs), L[4]);
  b.add('sweep', logSweep(fs, 0.8 * s, 40, 0.4 * fs), L[7]);
  return { sampleRate: fs, samples: b.build().samples, segments: b.segments };
}

/** Peak levels (dBFS) used for validation. */
export const VALIDATION_LEVELS_DB: readonly number[] = [-40, -30, -20, -10, -3];

/**
 * Material for judging a fit, different from `fitExcitation` (other seed, other
 * notes and chords, a steady tone for distortion), with every piece at `peakDb`.
 * About 4.6 s. The 'tone' piece is a steady 196 Hz sine (G3).
 */
export function validationSignal(fs: number, peakDb: number, seed = 777): Excitation {
  const rand = mulberry32(seed);
  const b = new Builder(fs, 0.1);
  b.addSilence(0.3);
  b.add('chord', chordPiece(fs, 0.8, 43, [0, 7, 12, 16, 19, 23], rand), peakDb); // G major-ish with a 7th
  b.add('chord', chordPiece(fs, 0.8, 50, [0, 7, 12, 15, 19], rand), peakDb); // D minor-ish
  b.add('palmMute', linePiece(fs, 0.5, 5, 40, 47, 28, rand), peakDb);
  b.add('pluck', linePiece(fs, 0.8, 4, 52, 72, 2.2, rand), peakDb); // upper-register melody
  b.add('noise', pinkNoise(fs, 0.35, rand, 60, 0.4 * fs), peakDb);
  b.add('sweep', logSweep(fs, 0.5, 50, 0.4 * fs), peakDb);
  b.add('tone', tonePiece(fs, 0.6, VALIDATION_TONE_HZ), peakDb);
  return { sampleRate: fs, samples: b.build().samples, segments: b.segments };
}

export const VALIDATION_TONE_HZ = 196;
