/**
 * "Hear it" for the IR loader: a short synthetic guitar chord, run through the
 * IR in plain code, then played by the browser. Everything except the Web Audio
 * player at the bottom is pure and has no DOM access, so it is safe to import
 * on the server and easy to test.
 */
import { irRenderForListening } from '@/core/userIr';

export const PREVIEW_RATE = 44100;
export const PREVIEW_SECONDS = 2;
/** About -12 dBFS before the IR. */
export const PLUCK_PEAK = 0.25;
/** The rendered result is brought to this peak, so a hot IR cannot be loud. */
export const PREVIEW_PEAK = 0.3;
/** Playback gain on top of that. */
export const PREVIEW_GAIN = 0.5;

/** E2 B2 E3 G#3: a low open-E power chord with a third, strummed. */
const STRINGS_HZ = [82.41, 123.47, 164.81, 207.65];
const STRUM_SECONDS = 0.035;

function makeRandom(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x80000000 - 1;
  };
}

/** One Karplus-Strong string added into `out`, starting at sample `start`. */
function addString(out: Float32Array, hz: number, start: number, rate: number, rand: () => number) {
  const period = Math.max(2, Math.round(rate / hz));
  const line = new Float32Array(period);
  for (let i = 0; i < period; i++) line[i] = rand();
  let at = 0;
  for (let n = start; n < out.length; n++) {
    const next = (at + 1) % period;
    const v = line[at];
    out[n] += v;
    line[at] = 0.4975 * (v + line[next]);
    at = next;
  }
}

/** Plucked-chord test signal, mono, peak = PLUCK_PEAK, same result every time. */
export function generatePluck(rate = PREVIEW_RATE, seconds = PREVIEW_SECONDS): Float32Array {
  const out = new Float32Array(Math.round(rate * seconds));
  const rand = makeRandom(12345);
  STRINGS_HZ.forEach((hz, i) => addString(out, hz, Math.round(i * STRUM_SECONDS * rate), rate, rand));
  return scaleToPeak(out, PLUCK_PEAK);
}

/** Scale in place so the largest |sample| is `peak`. A silent signal stays silent. */
export function scaleToPeak(samples: Float32Array, peak: number): Float32Array {
  let top = 0;
  for (let i = 0; i < samples.length; i++) top = Math.max(top, Math.abs(samples[i]));
  if (top > 0) {
    const k = peak / top;
    for (let i = 0; i < samples.length; i++) samples[i] *= k;
  }
  return samples;
}

/** Plain time-domain convolution; output length is a + b - 1. */
export function convolve(signal: Float32Array, ir: Float32Array): Float32Array {
  if (signal.length === 0 || ir.length === 0) return new Float32Array(0);
  const out = new Float32Array(signal.length + ir.length - 1);
  for (let i = 0; i < signal.length; i++) {
    const s = signal[i];
    if (s === 0) continue;
    for (let j = 0; j < ir.length; j++) out[i + j] += s * ir[j];
  }
  return out;
}

/** The pluck through the pedal-format IR, at a safe fixed level. */
export function renderIrPreview(samples: Int32Array, pluck: Float32Array = generatePluck()): Float32Array {
  const out = convolve(pluck, irRenderForListening(samples));
  return scaleToPeak(out, PREVIEW_PEAK);
}

// ------------------------------------------------------------------------------- browser audio

type AudioContextCtor = new () => AudioContext;

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

export function canPlayPreview(): boolean {
  return audioContextCtor() !== null;
}

export interface PreviewPlayer {
  /** Resolves once the sound is playing; `onEnded` fires when it stops by itself or by stop(). */
  play: (samples: Float32Array, onEnded: () => void) => Promise<void>;
  stop: () => void;
}

export function createPreviewPlayer(): PreviewPlayer {
  let ctx: AudioContext | null = null;
  let source: AudioBufferSourceNode | null = null;
  let endedCb: (() => void) | null = null;

  function stop() {
    const s = source;
    const c = ctx;
    const cb = endedCb;
    source = null;
    ctx = null;
    endedCb = null;
    if (s) {
      s.onended = null;
      try { s.stop(); } catch { /* already stopped */ }
    }
    if (c) void c.close().catch(() => undefined);
    if (cb) cb();
  }

  async function play(samples: Float32Array, onEnded: () => void) {
    stop();
    const Ctor = audioContextCtor();
    if (!Ctor) throw new Error('This browser cannot play audio.');
    const context = new Ctor();
    ctx = context;
    endedCb = onEnded;
    try {
      await context.resume();
      if (ctx !== context) return; // stopped while resuming
      const buffer = context.createBuffer(1, samples.length, PREVIEW_RATE);
      buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
      const gain = context.createGain();
      gain.gain.value = PREVIEW_GAIN;
      const node = context.createBufferSource();
      node.buffer = buffer;
      node.connect(gain).connect(context.destination);
      node.onended = stop;
      source = node;
      node.start();
    } catch (e) {
      if (ctx === context) stop();
      throw e;
    }
  }

  return { play, stop };
}
