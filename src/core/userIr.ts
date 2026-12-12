/**
 * User IR for the Valeton GP-200: turn a decoded WAV into the 1024 x 24-bit
 * samples the pedal stores, and build/parse the SysEx records around them.
 *
 * Pure logic: no DOM, no MIDI. Record layouts follow the VLTN protocol notes
 * (0x100A upload, 0x1009 name, 0x100B result); the name query framing still has
 * to be confirmed on the pedal, so it lives only in buildIrNameQuery.
 */
import { SysExCodec } from './SysExCodec';
import { resample, resampledLength } from './resample';
import type { DecodedWav } from './wavDecode';

export const USER_IR_SLOTS = 20;
export const USER_IR_SAMPLES = 1024;
export const USER_IR_RATE = 44100;
export const USER_IR_NAME_MAX = 15;

export type IrChannel = 'left' | 'right' | 'mix';

export interface IrOptions {
  channel: IrChannel;
  trimStart: boolean;
  fadeOnTruncate: boolean;
  /** Raise the IR so its highest peak just fits in 24 bits. Never lowers it. Off unless the player chooses it. */
  makeLouder: boolean;
}

export const DEFAULT_IR_OPTIONS: IrOptions = {
  channel: 'left', trimStart: false, fadeOnTruncate: true, makeLouder: false,
};

/** The loudest sample a 24-bit IR can hold, as a fraction of full scale (0x7FFFFF / 0x800000). */
export const IR_MAX_PEAK = 0x7FFFFF / 0x800000;
/** An IR whose highest peak is below this (about -12 dBFS) is called clearly quiet. */
export const IR_QUIET_PEAK = 0.25;

export interface PreparedIr {
  /** Exactly 1024 24-bit signed ints, zero padded. */
  samples: Int32Array;
  sourceRate: number;
  sourceFrames: number;
  sourceMs: number;
  channelCount: number;
  channelUsed: IrChannel;
  /** The file's rate was not 44100 Hz. */
  resampled: boolean;
  /** Real samples written, at most 1024. */
  keptSamples: number;
  keptMs: number;
  truncated: boolean;
  /** Length at 44.1 kHz that did not fit, 0 if none. */
  droppedMs: number;
  /** Shorter than 1024 samples. */
  padded: boolean;
  /** Leading samples dropped by trimStart, counted at 44.1 kHz. */
  trimmedSamples: number;
  faded: boolean;
  /** Peak of the written signal before clamping, 1 = full scale (can exceed 1). Includes any gain added by makeLouder. */
  peak: number;
  /** Peak before makeLouder's gain (same as `peak` when none was added). */
  sourcePeak: number;
  /** dB added by makeLouder; 0 when it is off or there was no room to add any. */
  gainDb: number;
  /** dB makeLouder would add to this IR (0 when it is silent or already at full level). */
  headroomDb: number;
  /** The highest peak is below IR_QUIET_PEAK (about -12 dBFS). */
  quiet: boolean;
  /** Something was clamped to full scale. */
  clipped: boolean;
  /** Every written sample is 0. */
  silent: boolean;
}

const FADE_SAMPLES = 128;
const TRIM_THRESHOLD = 0.005;
const FULL_SCALE = 0x800000;
const REC_IR_NAME = 0x1009;
const REC_IR_UPLOAD = 0x100A;
const REC_IR_RESULT = 0x100B;
const CHUNK_BYTES = 120;
const NAME_FIELD = 16;

function pickChannel(wav: DecodedWav, channel: IrChannel): { data: Float32Array; used: IrChannel } {
  const chans = wav.channels;
  if (chans.length === 1) return { data: chans[0], used: 'left' };
  if (channel === 'right') return { data: chans[1], used: 'right' };
  if (channel === 'mix') {
    const n = chans[0].length;
    const out = new Float32Array(n);
    for (const c of chans) for (let i = 0; i < n; i++) out[i] += c[i];
    for (let i = 0; i < n; i++) out[i] /= chans.length;
    return { data: out, used: 'mix' };
  }
  return { data: chans[0], used: 'left' };
}

function peakOf(a: ArrayLike<number>): number {
  let p = 0;
  for (let i = 0; i < a.length; i++) {
    const v = Math.abs(a[i]);
    if (v > p) p = v;
  }
  return p;
}

/**
 * Turn a decoded WAV into a User IR. The 24-bit conversion is
 * `Math.round(x * 0x800000)` clamped to [-0x800000, 0x7FFFFF]: that is the exact
 * inverse of how the decoder reads 24-bit files (divide by 0x800000), so a mono
 * 24-bit 44.1 kHz file comes out sample for sample as it went in.
 */
export function prepareUserIr(wav: DecodedWav, options: IrOptions): PreparedIr {
  const { data, used } = pickChannel(wav, options.channel);
  const rate = wav.rate;
  const resampled = rate !== USER_IR_RATE;

  let trimSource = 0;
  if (options.trimStart) {
    const threshold = peakOf(data) * TRIM_THRESHOLD;
    if (threshold > 0) {
      while (trimSource < data.length && Math.abs(data[trimSource]) < threshold) trimSource++;
    }
  }
  const source = trimSource > 0 ? data.subarray(trimSource) : data;
  const total = resampledLength(source.length, rate, USER_IR_RATE);
  const trimmedSamples = Math.round((trimSource * USER_IR_RATE) / rate);

  const wanted = Math.min(total, USER_IR_SAMPLES);
  const floats = resampled
    ? resample(source, rate, USER_IR_RATE, wanted)
    : source.subarray(0, wanted);
  const kept = floats.length;
  const truncated = total > USER_IR_SAMPLES;

  const work = Float32Array.from(floats);
  const faded = truncated && options.fadeOnTruncate;
  if (faded) {
    for (let j = 0; j < FADE_SAMPLES; j++) {
      const idx = kept - FADE_SAMPLES + j;
      if (idx < 0) continue;
      work[idx] *= 0.5 * (1 + Math.cos((Math.PI * (j + 1)) / FADE_SAMPLES));
    }
  }

  const sourcePeak = peakOf(work.subarray(0, kept));
  // Headroom: how far the highest peak can be raised before 0x7FFFFF. Only ever raises.
  const gain = sourcePeak > 0 && sourcePeak < IR_MAX_PEAK ? IR_MAX_PEAK / sourcePeak : 1;
  const headroomDb = gain > 1 ? 20 * Math.log10(gain) : 0;
  const applied = options.makeLouder && gain > 1;
  if (applied) for (let i = 0; i < kept; i++) work[i] *= gain;

  const samples = new Int32Array(USER_IR_SAMPLES);
  let clipped = false;
  let silent = true;
  for (let i = 0; i < kept; i++) {
    const raw = Math.round(work[i] * FULL_SCALE);
    const v = Math.max(-FULL_SCALE, Math.min(FULL_SCALE - 1, raw));
    if (v !== raw) clipped = true;
    samples[i] = v;
    if (v !== 0) silent = false;
  }

  return {
    samples,
    sourceRate: rate,
    sourceFrames: wav.frames,
    sourceMs: (wav.frames / rate) * 1000,
    channelCount: wav.channels.length,
    channelUsed: used,
    resampled,
    keptSamples: kept,
    keptMs: (kept / USER_IR_RATE) * 1000,
    truncated,
    droppedMs: truncated ? ((total - USER_IR_SAMPLES) / USER_IR_RATE) * 1000 : 0,
    padded: kept < USER_IR_SAMPLES,
    trimmedSamples,
    faded,
    peak: applied ? peakOf(work.subarray(0, kept)) : sourcePeak,
    sourcePeak,
    gainDb: applied ? headroomDb : 0,
    headroomDb,
    quiet: sourcePeak > 0 && sourcePeak < IR_QUIET_PEAK,
    clipped,
    silent,
  };
}

// --------------------------------------------------------------------------------------------- names

export function sanitizeIrName(name: string): string {
  let out = '';
  for (const ch of name.normalize('NFD')) {
    const c = ch.charCodeAt(0);
    if (ch.length === 1 && c >= 0x20 && c <= 0x7E) out += ch;
  }
  return out.replace(/ {2,}/g, ' ').trim().slice(0, USER_IR_NAME_MAX).trim();
}

export function irNameFromFileName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? '';
  const noExt = base.replace(/\.[^.]*$/, '');
  const name = sanitizeIrName(noExt.replace(/[_-]+/g, ' '));
  return name || 'My IR';
}

// ------------------------------------------------------------------------------------------ records

export function tlv(type: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, type, true);
  dv.setUint16(2, data.length, true);
  out.set(data, 4);
  return out;
}

/** The decoded 0x100A record, 4124 bytes. */
export function buildUserIrMessage(slot: number, name: string, samples: Int32Array): Uint8Array {
  if (!Number.isInteger(slot) || slot < 0 || slot >= USER_IR_SLOTS) {
    throw new RangeError(`User IR slot must be 0 to ${USER_IR_SLOTS - 1}, got ${slot}`);
  }
  if (samples.length !== USER_IR_SAMPLES) {
    throw new RangeError(`A User IR holds exactly ${USER_IR_SAMPLES} samples, got ${samples.length}`);
  }
  const body = new Uint8Array(8 + NAME_FIELD + USER_IR_SAMPLES * 4);
  const dv = new DataView(body.buffer);
  dv.setUint16(0, slot, true);
  dv.setUint16(2, 0, true);
  const clean = sanitizeIrName(name);
  for (let i = 0; i < clean.length; i++) body[8 + i] = clean.charCodeAt(i);
  const pcmAt = 8 + NAME_FIELD;
  let sum = 0;
  for (let i = 0; i < USER_IR_SAMPLES; i++) {
    const v = samples[i];
    if (!Number.isInteger(v) || v < -0x800000 || v > 0x7FFFFF) {
      throw new RangeError(`User IR sample ${i} is not a 24-bit integer: ${v}`);
    }
    dv.setInt32(pcmAt + 4 * i, v, true);
  }
  for (let i = pcmAt; i < body.length; i++) sum += body[i];
  dv.setUint32(4, sum >>> 0, true);
  return tlv(REC_IR_UPLOAD, body);
}

/** The upload cut into 120-byte pieces: every frame is 254 bytes, under the 256 Chromium limit. */
export function buildUserIrFrames(slot: number, name: string, samples: Int32Array): Uint8Array[] {
  const msg = buildUserIrMessage(slot, name, samples);
  const frames: Uint8Array[] = [];
  for (let off = 0; off < msg.length; off += CHUNK_BYTES) {
    frames.push(SysExCodec.buildFrame(0x12, msg.subarray(off, off + CHUNK_BYTES), off, msg.length));
  }
  return frames;
}

/** Ask the pedal for the name stored in a User IR slot. Framing still to be confirmed on hardware. */
export function buildIrNameQuery(slot: number): Uint8Array {
  const data = new Uint8Array(24);
  const dv = new DataView(data.buffer);
  dv.setUint16(0, slot, true);
  dv.setUint16(2, 1, true);
  return SysExCodec.buildFrame(0x11, tlv(REC_IR_NAME, data));
}

/** Find the first record of `type` in the reply and return its data. */
function findRecord(frames: Uint8Array | Uint8Array[], type: number): Uint8Array | null {
  const list = Array.isArray(frames) ? frames : [frames];
  if (list.length === 0) return null;
  for (const f of list) {
    if (f.length < 14 || f[8] !== 0x12) return null;
  }
  const decoded = SysExCodec.assembleChunks(list);
  let pos = 0;
  while (pos + 4 <= decoded.length) {
    const t = decoded[pos] | (decoded[pos + 1] << 8);
    const len = decoded[pos + 2] | (decoded[pos + 3] << 8);
    if (pos + 4 + len > decoded.length) return null;
    if (t === type) return decoded.subarray(pos + 4, pos + 4 + len);
    pos += 4 + len;
  }
  return null;
}

/** A name reply {u16 slot, u16 flag, u32 sum, name[16]} of record `type` (0x1009 User IR, 0x1012 SnapTone). */
export function parseNameEntry(
  frames: Uint8Array | Uint8Array[],
  type: number,
): { slot: number; flag: number; sum: number; name: string } | null {
  const d = findRecord(frames, type);
  if (!d || d.length < 8 + NAME_FIELD) return null;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  let name = '';
  for (let i = 0; i < NAME_FIELD; i++) {
    const b = d[8 + i];
    if (b === 0) break;
    name += String.fromCharCode(b);
  }
  return { slot: dv.getUint16(0, true), flag: dv.getUint16(2, true), sum: dv.getUint32(4, true), name };
}

export function parseIrNameReply(
  frames: Uint8Array | Uint8Array[],
): { slot: number; flag: number; sum: number; name: string } | null {
  return parseNameEntry(frames, REC_IR_NAME);
}

export function parseIrResult(
  frames: Uint8Array | Uint8Array[],
): { slot: number; status: number; ok: boolean } | null {
  const d = findRecord(frames, REC_IR_RESULT);
  if (!d || d.length < 4) return null;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const status = dv.getUint16(2, true);
  return { slot: dv.getUint16(0, true), status, ok: status === 1 };
}

// ------------------------------------------------------------------------------------------ display

const FFT_SIZE = 4096;

function fftMagnitudes(samples: Int32Array): Float64Array {
  const n = FFT_SIZE;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < Math.min(samples.length, n); i++) re[i] = samples[i] / FULL_SCALE;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const t = re[i]; re[i] = re[j]; re[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
  const mag = new Float64Array(n / 2 + 1);
  for (let i = 0; i < mag.length; i++) mag[i] = Math.hypot(re[i], im[i]);
  return mag;
}

/** Magnitude response on log-spaced frequencies, 0 dB = the loudest point, floor -80 dB. */
export function irMagnitudeResponse(samples: Int32Array, points = 128): { hz: number[]; db: number[] } {
  const mag = fftMagnitudes(samples);
  const hz: number[] = [];
  const lin: number[] = [];
  const lo = Math.log(20);
  const hi = Math.log(20000);
  for (let i = 0; i < points; i++) {
    const f = Math.exp(lo + ((hi - lo) * i) / Math.max(1, points - 1));
    const pos = (f * FFT_SIZE) / USER_IR_RATE;
    const a = Math.min(Math.floor(pos), mag.length - 2);
    const frac = pos - a;
    hz.push(f);
    lin.push(mag[a] * (1 - frac) + mag[a + 1] * frac);
  }
  const top = Math.max(...lin);
  const db = lin.map((m) => (top > 0 && m > 0 ? Math.max(-80, 20 * Math.log10(m / top)) : -80));
  return { hz, db };
}

/** Per bar, the largest |sample| as a 0..1 fraction of full scale. */
export function irWaveformPeaks(samples: Int32Array, bars = 128): number[] {
  const out: number[] = [];
  for (let b = 0; b < bars; b++) {
    const from = Math.floor((b * samples.length) / bars);
    const to = Math.max(from + 1, Math.floor(((b + 1) * samples.length) / bars));
    let p = 0;
    for (let i = from; i < to && i < samples.length; i++) p = Math.max(p, Math.abs(samples[i]));
    out.push(Math.min(1, p / FULL_SCALE));
  }
  return out;
}

const ms = (v: number) => `${v.toFixed(1)} ms`;

export function describeIrPlan(p: PreparedIr): string[] {
  const lines: string[] = [];
  if (p.silent) lines.push('The file is silent: the IR would do nothing.');
  if (p.resampled) lines.push(`Resampled from ${p.sourceRate} Hz to ${USER_IR_RATE} Hz.`);
  if (p.channelCount > 1) {
    lines.push(p.channelUsed === 'mix'
      ? `Mixed all ${p.channelCount} channels together.`
      : `Used the ${p.channelUsed} channel of ${p.channelCount}.`);
  }
  if (p.trimmedSamples > 0) {
    lines.push(`Dropped the first ${p.trimmedSamples} samples of silence.`);
  }
  if (p.truncated) {
    lines.push(`Only the first ${ms(p.keptMs)} fit: the last ${ms(p.droppedMs)} are cut off${
      p.faded ? ' (a short fade-out avoids a click)' : ''}.`);
  } else if (p.padded) {
    lines.push(`Shorter than the ${ms((USER_IR_SAMPLES / USER_IR_RATE) * 1000)} slot: the rest is silence.`);
  }
  if (p.gainDb > 0) {
    lines.push(`Made louder by ${p.gainDb.toFixed(1)} dB so the highest peak just fits.`);
  }
  if (p.clipped) lines.push('Peaks went over full scale and were clipped.');
  return lines;
}

/** The IR as -1..1 floats, to convolve with in the browser. */
export function irRenderForListening(samples: Int32Array): Float32Array {
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] / FULL_SCALE;
  return out;
}
