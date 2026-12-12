// Loudness measurement (ITU-R BS.1770-4 / EBU R128) and the maths for matching
// patch volumes. Pure functions, no DOM. Own implementation.

export interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

type Samples = Float32Array | Float64Array;

// Analog prototypes of the two K-weighting stages (the values that reproduce
// the BS.1770 48 kHz table), mapped to any rate with the bilinear transform.
const SHELF_F0 = 1681.974450955533;
const SHELF_GAIN_DB = 3.999843853973347;
const SHELF_Q = 0.7071752369554196;
const HP_F0 = 38.13547087602444;
const HP_Q = 0.5003270373238773;

/** K-weighting stage 1 (high shelf) and stage 2 (RLB high-pass) for any sample rate. */
export function kWeightingFilters(sampleRate: number): { shelf: Biquad; highpass: Biquad } {
  const vh = Math.pow(10, SHELF_GAIN_DB / 20);
  const vb = Math.pow(vh, 0.4996667741545416);
  let k = Math.tan((Math.PI * SHELF_F0) / sampleRate);
  let a0 = 1 + k / SHELF_Q + k * k;
  const shelf: Biquad = {
    b0: (vh + (vb * k) / SHELF_Q + k * k) / a0,
    b1: (2 * (k * k - vh)) / a0,
    b2: (vh - (vb * k) / SHELF_Q + k * k) / a0,
    a1: (2 * (k * k - 1)) / a0,
    a2: (1 - k / SHELF_Q + k * k) / a0,
  };
  k = Math.tan((Math.PI * HP_F0) / sampleRate);
  a0 = 1 + k / HP_Q + k * k;
  const highpass: Biquad = {
    b0: 1,
    b1: -2,
    b2: 1,
    a1: (2 * (k * k - 1)) / a0,
    a2: (1 - k / HP_Q + k * k) / a0,
  };
  return { shelf, highpass };
}

function applyBiquad(x: Float64Array, c: Biquad): void {
  // Transposed direct form II, in place.
  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i]!;
    const y = c.b0 * v + z1;
    z1 = c.b1 * v - c.a1 * y + z2;
    z2 = c.b2 * v - c.a2 * y;
    x[i] = y;
  }
}

/** Run both K-weighting stages over a signal. Returns a new Float64Array. */
export function kWeight(samples: Samples, sampleRate: number): Float64Array {
  const out = Float64Array.from(samples);
  const { shelf, highpass } = kWeightingFilters(sampleRate);
  applyBiquad(out, shelf);
  applyBiquad(out, highpass);
  return out;
}

export const ABSOLUTE_GATE_LUFS = -70;
export const RELATIVE_GATE_LU = -10;

export interface LoudnessResult {
  /** gated integrated loudness in LUFS, or null if no block passes the absolute gate */
  integrated: number | null;
  /** loudest momentary (400 ms) block, or null if shorter than 400 ms */
  momentaryMax: number | null;
  /** seconds of audio that passed both gates (approximated as blocks * 0.1 s + 0.3 s) */
  gatedSeconds: number;
  durationSeconds: number;
  /** dBFS, -Infinity for digital silence */
  samplePeakDb: number;
  /** dBFS, 4x oversampled, never below the sample peak */
  truePeakDb: number;
}

const toLufs = (power: number): number => -0.691 + 10 * Math.log10(power);
const toDb = (amp: number): number => 20 * Math.log10(amp);

// 4x oversampling: three interpolated points between each pair of samples,
// Hann-windowed sinc, 16 taps per phase.
const TP_HALF = 8;
const TP_PHASES: Float64Array[] = (() => {
  const phases: Float64Array[] = [];
  for (let p = 1; p < 4; p++) {
    const frac = p / 4;
    const taps = new Float64Array(2 * TP_HALF);
    let sum = 0;
    for (let j = 0; j < 2 * TP_HALF; j++) {
      const t = j - (TP_HALF - 1) - frac; // offset from the interpolated point
      const sinc = Math.abs(t) < 1e-12 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
      const win = 0.5 * (1 + Math.cos((Math.PI * t) / TP_HALF));
      taps[j] = sinc * win;
      sum += taps[j]!;
    }
    for (let j = 0; j < taps.length; j++) taps[j] = taps[j]! / sum;
    phases.push(taps);
  }
  return phases;
})();

function truePeakAmplitude(x: Samples, samplePeak: number): number {
  let peak = samplePeak;
  if (samplePeak === 0) return 0;
  // Only look where the signal is near its maximum; elsewhere an inter-sample
  // peak cannot get anywhere near the overall peak.
  const near = samplePeak * 0.5;
  const n = x.length;
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(x[i]!) < near && Math.abs(x[i + 1]!) < near) continue;
    for (let p = 0; p < 3; p++) {
      const taps = TP_PHASES[p]!;
      let acc = 0;
      const start = i - (TP_HALF - 1);
      for (let j = 0; j < 2 * TP_HALF; j++) {
        const idx = start + j;
        if (idx >= 0 && idx < n) acc += taps[j]! * x[idx]!;
      }
      const a = Math.abs(acc);
      if (a > peak) peak = a;
    }
  }
  return peak;
}

/**
 * Mono or multichannel (all channel weights 1.0). 400 ms blocks, 75 % overlap,
 * absolute gate -70 LUFS, relative gate 10 LU below the abs-gated mean.
 */
export function measureLoudness(channels: Samples[], sampleRate: number): LoudnessResult {
  const length = channels.reduce((m, c) => Math.max(m, c.length), 0);
  const durationSeconds = length / sampleRate;

  let samplePeak = 0;
  let truePeak = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const a = Math.abs(ch[i]!);
      if (a > samplePeak) samplePeak = a;
    }
  }
  for (const ch of channels) {
    const tp = truePeakAmplitude(ch, samplePeak);
    if (tp > truePeak) truePeak = tp;
  }
  const samplePeakDb = samplePeak > 0 ? toDb(samplePeak) : -Infinity;
  const truePeakDb = Math.max(truePeak > 0 ? toDb(truePeak) : -Infinity, samplePeakDb);

  const blockLen = Math.round(0.4 * sampleRate);
  const step = Math.round(0.1 * sampleRate);
  const empty = {
    integrated: null,
    momentaryMax: null,
    gatedSeconds: 0,
    durationSeconds,
    samplePeakDb,
    truePeakDb,
  };
  if (length < blockLen || step < 1) return empty;

  // One K-weighting pass per channel, prefix sums of the squares summed over channels.
  const prefix = new Float64Array(length + 1);
  for (const ch of channels) {
    const w = kWeight(ch, sampleRate);
    for (let i = 0; i < w.length; i++) prefix[i + 1]! += w[i]! * w[i]!;
  }
  // prefix currently holds per-sample power in [i+1]; accumulate.
  for (let i = 1; i <= length; i++) prefix[i] = prefix[i]! + prefix[i - 1]!;

  const count = Math.floor((length - blockLen) / step) + 1;
  const powers = new Float64Array(count);
  let loudestPower = 0;
  for (let b = 0; b < count; b++) {
    const s = b * step;
    const p = (prefix[s + blockLen]! - prefix[s]!) / blockLen;
    powers[b] = p;
    if (p > loudestPower) loudestPower = p;
  }
  const momentaryMax = loudestPower > 0 ? toLufs(loudestPower) : -Infinity;

  const absPower = Math.pow(10, (ABSOLUTE_GATE_LUFS + 0.691) / 10);
  let sum = 0;
  let n = 0;
  for (let b = 0; b < count; b++) {
    if (powers[b]! > absPower) {
      sum += powers[b]!;
      n++;
    }
  }
  if (n === 0) return { ...empty, momentaryMax };
  const relPower = (sum / n) * Math.pow(10, RELATIVE_GATE_LU / 10);
  let sum2 = 0;
  let n2 = 0;
  for (let b = 0; b < count; b++) {
    if (powers[b]! > absPower && powers[b]! > relPower) {
      sum2 += powers[b]!;
      n2++;
    }
  }
  if (n2 === 0) return { ...empty, momentaryMax };
  return {
    integrated: toLufs(sum2 / n2),
    momentaryMax,
    gatedSeconds: n2 * 0.1 + 0.3,
    durationSeconds,
    samplePeakDb,
    truePeakDb,
  };
}

export type MeasurementFlag = 'silent' | 'too-quiet' | 'too-short' | 'clipped';
export const TOO_QUIET_LUFS = -55;
export const MIN_GATED_SECONDS = 3;
export const CLIP_PEAK_DB = -0.5;

export function flagsFor(r: LoudnessResult): MeasurementFlag[] {
  const flags: MeasurementFlag[] = [];
  if (r.integrated === null) flags.push('silent');
  else if (r.integrated < TOO_QUIET_LUFS) flags.push('too-quiet');
  if (r.gatedSeconds < MIN_GATED_SECONDS) flags.push('too-short');
  if (r.samplePeakDb >= CLIP_PEAK_DB || r.truePeakDb >= 0) flags.push('clipped');
  return flags;
}

export const MIN_PATCH_VOLUME = 1;
export const MAX_PATCH_VOLUME = 100;

/** Measured on the real GP-200: USB return amplitude gain is patchVolume / 50. */
export function dbForVolumes(from: number, to: number): number {
  return 20 * Math.log10(to / from);
}

/** Volume 0 cannot be scaled: returned as is, limited 'min', no change possible. */
export function volumeForDelta(
  volume: number,
  deltaDb: number,
): { volume: number; limited: 'max' | 'min' | null; reachableDb: number } {
  if (!(volume > 0)) return { volume: 0, limited: 'min', reachableDb: 0 };
  const rounded = Math.round(volume * Math.pow(10, deltaDb / 20));
  let limited: 'max' | 'min' | null = null;
  let v = rounded;
  if (rounded > MAX_PATCH_VOLUME) {
    v = MAX_PATCH_VOLUME;
    limited = 'max';
  } else if (rounded < MIN_PATCH_VOLUME) {
    v = MIN_PATCH_VOLUME;
    limited = 'min';
  }
  return { volume: v, limited, reachableDb: dbForVolumes(volume, v) };
}

export function median(values: number[]): number {
  if (values.length === 0) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export type TargetMode =
  | { kind: 'median' }
  | { kind: 'reference'; slot: number }
  | { kind: 'custom'; lufs: number };

export interface MatchInput {
  slot: number;
  name: string;
  volume: number;
  loudness: number | null;
  flags: MeasurementFlag[];
  peakDb: number;
}

export type RowStatus = 'change' | 'unchanged' | 'skipped';

export interface MatchRow extends MatchInput {
  status: RowStatus;
  notes: string[];
  newVolume: number;
  deltaDb: number;
  predicted: number | null;
  limited: 'max' | 'min' | null;
  predictedPeakDb: number | null;
}

export interface MatchPlan {
  target: number | null;
  targetNote: string | null;
  rows: MatchRow[];
  changeCount: number;
}

const CUSTOM_MIN_LUFS = -60;
const CUSTOM_MAX_LUFS = -10;

const signed = (db: number): string => `${db >= 0 ? '+' : '-'}${Math.abs(db).toFixed(1)}`;

function skipReasons(i: MatchInput): string[] {
  const reasons: string[] = [];
  if (i.flags.includes('silent') || i.loudness === null) reasons.push('Nothing was heard');
  if (i.flags.includes('too-quiet')) reasons.push('Too quiet to measure reliably');
  if (i.flags.includes('clipped')) reasons.push('Recording clipped, loudness is unreliable');
  if (!(i.volume > 0)) reasons.push('Patch volume is 0');
  return reasons;
}

export function planMatching(inputs: MatchInput[], mode: TargetMode): MatchPlan {
  const reasons = inputs.map(skipReasons);
  const usable = inputs.filter((_, idx) => reasons[idx]!.length === 0);

  let target: number | null = null;
  let targetNote: string | null = null;
  if (mode.kind === 'median') {
    if (usable.length < 2) targetNote = 'Need at least 2 usable measurements for a median target';
    else target = median(usable.map((u) => u.loudness as number));
  } else if (mode.kind === 'reference') {
    const ref = usable.find((u) => u.slot === mode.slot);
    if (ref) target = ref.loudness;
    else targetNote = 'The reference patch has no usable measurement';
  } else if (!Number.isFinite(mode.lufs) || mode.lufs < CUSTOM_MIN_LUFS || mode.lufs > CUSTOM_MAX_LUFS) {
    targetNote = `Target must be between ${CUSTOM_MIN_LUFS} and ${CUSTOM_MAX_LUFS} LUFS`;
  } else {
    target = mode.lufs;
  }

  let changeCount = 0;
  const rows: MatchRow[] = inputs.map((input, idx) => {
    const base: MatchRow = {
      ...input,
      status: 'skipped',
      notes: [],
      newVolume: input.volume,
      deltaDb: 0,
      predicted: null,
      limited: null,
      predictedPeakDb: null,
    };
    if (reasons[idx]!.length > 0) return { ...base, notes: reasons[idx]! };

    const loudness = input.loudness as number;
    const notes: string[] = [];
    if (input.flags.includes('too-short')) notes.push('Short measurement, result may be rough');
    base.predicted = loudness;
    base.predictedPeakDb = input.peakDb;
    if (target === null) return { ...base, status: 'unchanged', notes };

    const wanted = target - loudness;
    const r = volumeForDelta(input.volume, wanted);
    if (r.limited && Math.abs(wanted - r.reachableDb) >= 0.05) {
      const edge = r.limited === 'max' ? MAX_PATCH_VOLUME : MIN_PATCH_VOLUME;
      notes.push(
        r.volume === input.volume
          ? `Needs ${signed(wanted)} dB but volume is already ${edge}`
          : `Only ${signed(r.reachableDb)} dB possible, volume ${edge} is the limit`,
      );
    }
    if (r.volume === input.volume) return { ...base, status: 'unchanged', limited: r.limited, notes };

    const deltaDb = dbForVolumes(input.volume, r.volume);
    const predictedPeakDb = input.peakDb + deltaDb;
    if (predictedPeakDb >= CLIP_PEAK_DB) {
      notes.push(`May clip: predicted peak ${predictedPeakDb.toFixed(1)} dBFS`);
    }
    changeCount++;
    return {
      ...base,
      status: 'change',
      notes,
      newVolume: r.volume,
      deltaDb,
      predicted: loudness + deltaDb,
      limited: r.limited,
      predictedPeakDb,
    };
  });

  return { target, targetNote, rows, changeCount };
}
