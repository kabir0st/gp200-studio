/**
 * A dry, guitar-like test sound made in code (plucked-string model with pick noise): a
 * palm-muted riff, an open chord strum and a clean arpeggio with a short lead line, about
 * ten seconds, mono, peak -6 dBFS, the same every time. Nothing here is a recording.
 * Also: reading the player's own audio file for the same purpose.
 */
import { mulberry32 } from '../snaptone/dsp.ts';

export const GUITAR_SAMPLE_SECONDS = 10;
export const GUITAR_SAMPLE_PEAK_DB = -6;
export const MAX_USER_AUDIO_SECONDS = 30;

const midiHz = (m: number): number => 440 * Math.pow(2, (m - 69) / 12);

interface Note {
  /** start in seconds */
  at: number;
  midi: number;
  /** loop gain per pass: nearer 1 rings longer */
  ring: number;
  /** pick position along the string (0..0.5): shapes the attack's brightness */
  pick: number;
  /** pick brightness 0..1 (how much of the excitation is left unfiltered) */
  bright: number;
  /** relative loudness */
  level: number;
  /** seconds after which the note is damped (palm mute / note release); 0 = never */
  damp?: number;
}

/** One plucked string (Karplus-Strong with a tuned fractional delay) added into `out`. */
function addNote(out: Float32Array, rate: number, n: Note, rand: () => number): void {
  const start = Math.round(n.at * rate);
  if (start >= out.length) return;
  const hz = midiHz(n.midi);
  const target = rate / hz - 0.5; // the loop filter delays by half a sample
  const len = Math.max(2, Math.floor(target - 0.5));
  const frac = target - len; // 0.5 .. 1.5, made up by the allpass
  const c = (1 - frac) / (1 + frac);
  const buf = new Float32Array(len);
  // excitation: noise, low-passed to the chosen brightness, with the pick-position comb applied
  let lp = 0;
  const k = 0.15 + 0.85 * n.bright;
  for (let i = 0; i < len; i++) {
    lp += k * (rand() * 2 - 1 - lp);
    buf[i] = lp;
  }
  const pickAt = Math.max(1, Math.round(len * n.pick));
  const comb = Float32Array.from(buf);
  for (let i = 0; i < len; i++) buf[i] = comb[i] - comb[(i + pickAt) % len];
  let mean = 0;
  for (let i = 0; i < len; i++) mean += buf[i];
  mean /= len;
  let peak = 1e-9;
  for (let i = 0; i < len; i++) { buf[i] -= mean; peak = Math.max(peak, Math.abs(buf[i])); }
  for (let i = 0; i < len; i++) buf[i] *= n.level / peak;

  let idx = 0, prev = 0, apX = 0, apY = 0;
  const dampAt = n.damp ? Math.round(n.damp * rate) : 0;
  let rho = n.ring;
  const tail = Math.min(out.length - start, Math.round(rate * 6));
  for (let s = 0; s < tail; s++) {
    if (dampAt && s === dampAt) rho = 0.9;
    const d = buf[idx];
    const filtered = rho * 0.5 * (d + prev);
    prev = d;
    const ap = c * filtered + apX - c * apY;
    apX = filtered;
    apY = ap;
    buf[idx] = ap;
    idx = idx + 1 === len ? 0 : idx + 1;
    out[start + s] += ap;
  }
  // pick noise: a few milliseconds of bright noise at the attack
  const clickLen = Math.round(0.004 * rate);
  for (let s = 0; s < clickLen && start + s < out.length; s++) {
    out[start + s] += (rand() * 2 - 1) * 0.35 * n.level * (1 - s / clickLen) * (0.4 + n.bright);
  }
}

/**
 * The dry sample at `rate` Hz: a palm-muted E5-style riff (0 to 3.3 s), an open E-major strum
 * (3.4 to 6.4 s), then a clean arpeggio and a short lead line (6.6 to 10 s). Mono, 10 s long,
 * peak -6 dBFS. Deterministic.
 */
export function makeGuitarSample(rate: number): Float32Array {
  if (!(rate > 0)) throw new RangeError('sample rate must be positive');
  const rand = mulberry32(0x6a17);
  const out = new Float32Array(Math.round(rate * GUITAR_SAMPLE_SECONDS));
  const beat = 60 / 112 / 2; // eighth notes at 112 bpm

  // palm-muted riff on the low E and A strings
  const riff = [40, 40, 47, 40, 40, 45, 40, 43, 40, 40, 47, 40, 45, 43, 40, 40];
  riff.forEach((m, i) => {
    const accent = i % 4 === 0 ? 1 : 0.8;
    addNote(out, rate, { at: 0.05 + i * beat * 0.95, midi: m, ring: 0.985, pick: 0.17, bright: 0.45, level: accent, damp: 0.07 }, rand);
  });

  // open E major chord, strummed down then up, let ring
  const strum = [40, 47, 52, 56, 59, 64];
  strum.forEach((m, i) => addNote(out, rate, { at: 3.4 + i * 0.024, midi: m, ring: 0.9985, pick: 0.2, bright: 0.7, level: 0.9 }, rand));
  [64, 59, 56, 52, 47].forEach((m, i) => addNote(out, rate, { at: 5.2 + i * 0.018, midi: m, ring: 0.998, pick: 0.2, bright: 0.8, level: 0.7 }, rand));

  // clean arpeggio (A minor add9 shapes), then a lead line
  const arp = [45, 52, 57, 60, 64, 60, 57, 52];
  arp.forEach((m, i) => addNote(out, rate, { at: 6.6 + i * 0.2, midi: m, ring: 0.9985, pick: 0.25, bright: 0.6, level: 0.8 }, rand));
  const lead: Array<[number, number, number]> = [[8.25, 76, 0.45], [8.7, 79, 0.3], [9.0, 76, 0.3], [9.3, 74, 0.3], [9.6, 72, 0.35]];
  lead.forEach(([at, m]) => addNote(out, rate, { at, midi: m, ring: 0.9992, pick: 0.13, bright: 0.85, level: 1, damp: 0.34 }, rand));

  // fade the last 0.1 s so a loop point does not click
  const fade = Math.round(0.1 * rate);
  for (let i = 0; i < fade; i++) out[out.length - 1 - i] *= i / fade;
  let top = 0;
  for (let i = 0; i < out.length; i++) top = Math.max(top, Math.abs(out[i]));
  const g = top > 0 ? Math.pow(10, GUITAR_SAMPLE_PEAK_DB / 20) / top : 0;
  for (let i = 0; i < out.length; i++) out[i] *= g;
  return out;
}

/** Reasons a file is turned away are plain sentences. */
export class UserAudioError extends Error {}

/**
 * Read the player's own audio file (anything the browser can decode) as mono at `ctx.sampleRate`
 * (the browser resamples while decoding). At most 30 seconds. The level is brought to a peak of
 * -6 dBFS like the built-in sample, so a quiet or hot recording does not change what the NAM does.
 */
export async function decodeUserAudio(file: File | ArrayBuffer, ctx: Pick<BaseAudioContext, 'decodeAudioData'>): Promise<Float32Array> {
  const data = file instanceof ArrayBuffer ? file : await file.arrayBuffer();
  let buf: AudioBuffer;
  try {
    buf = await ctx.decodeAudioData(data.slice(0));
  } catch {
    throw new UserAudioError("That file could not be read as audio. Try a WAV, MP3, M4A or OGG file.");
  }
  if (buf.length === 0) throw new UserAudioError('That audio file is empty.');
  if (buf.duration > MAX_USER_AUDIO_SECONDS) {
    throw new UserAudioError(`That audio is ${Math.round(buf.duration)} seconds long. Please use a clip of ${MAX_USER_AUDIO_SECONDS} seconds or less.`);
  }
  const out = new Float32Array(buf.length);
  const channels = buf.numberOfChannels;
  for (let c = 0; c < channels; c++) {
    const ch = buf.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] += ch[i] / channels;
  }
  let top = 0;
  for (let i = 0; i < out.length; i++) top = Math.max(top, Math.abs(out[i]));
  if (!(top > 1e-6)) throw new UserAudioError('That audio file is silent.');
  const g = Math.pow(10, GUITAR_SAMPLE_PEAK_DB / 20) / top;
  for (let i = 0; i < out.length; i++) out[i] *= g;
  return out;
}
