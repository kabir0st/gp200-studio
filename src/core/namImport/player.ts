/**
 * A/B player for the import preview: dry, NAM and pedal-model versions of the same sound, looped, switch
 * between them at the same point in the music. Every source plays all the time, in sync, through its own
 * gain; switching moves the gains (a few milliseconds of crossfade), so the position never restarts.
 *
 * Safety: a modest default volume, loudness matching (so a louder version does not win by volume), a
 * DynamicsCompressor used as a limiter and a fixed gain ceiling before the speakers.
 */
export type AbSource = 'dry' | 'nam' | 'pedal';
export const AB_SOURCES: readonly AbSource[] = ['dry', 'nam', 'pedal'];

export interface AbSignals {
  dry: Float32Array;
  nam: Float32Array;
  pedal: Float32Array;
}

export const DEFAULT_VOLUME = 0.5;
/** The limiter's ceiling as a linear gain (about -1 dBFS) */
export const CEILING = 0.89;
/** Most a loudness match may change a version, in dB */
export const MAX_MATCH_DB = 18;
const SWITCH_SECONDS = 0.01;

type Ctx = Pick<BaseAudioContext, 'createGain' | 'createBuffer' | 'createBufferSource' | 'createDynamicsCompressor' | 'destination' | 'currentTime'>;

function rms(x: Float32Array): number {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, x.length));
}

/** Linear gains that bring each version to the NAM's loudness (the NAM is the reference), each within +-MAX_MATCH_DB. */
export function matchGains(s: AbSignals): Record<AbSource, number> {
  const ref = rms(s.nam);
  const lim = Math.pow(10, MAX_MATCH_DB / 20);
  const one = (x: Float32Array): number => {
    const r = rms(x);
    return r > 1e-9 && ref > 1e-9 ? Math.min(lim, Math.max(1 / lim, ref / r)) : 1;
  };
  return { dry: one(s.dry), nam: 1, pedal: one(s.pedal) };
}

export interface AbPlayer {
  setSignals(signals: AbSignals, rate: number): void;
  /** Start (or keep playing) and listen to `source`. Switching while playing keeps the position. */
  play(source: AbSource): void;
  /** Stop and go back to the start. */
  stop(): void;
  readonly playing: boolean;
  readonly current: AbSource | null;
  /** Position in the loop, seconds */
  position(): number;
  setVolume(v: number): void;
  volume(): number;
  setLoudnessMatch(on: boolean): void;
  loudnessMatch(): boolean;
  dispose(): void;
}

export function createAbPlayer(ctx: Ctx): AbPlayer {
  const master = ctx.createGain();
  master.gain.value = DEFAULT_VOLUME;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -6;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.1;
  const ceiling = ctx.createGain();
  ceiling.gain.value = CEILING;
  master.connect(limiter);
  limiter.connect(ceiling);
  ceiling.connect(ctx.destination);

  let signals: AbSignals | null = null;
  let rate = 48000;
  let match = true;
  let vol = DEFAULT_VOLUME;
  let current: AbSource | null = null;
  let playing = false;
  let startedAt = 0;
  let offset = 0;
  let duration = 0;
  let gains: Record<AbSource, number> = { dry: 1, nam: 1, pedal: 1 };
  let nodes: Array<{ src: AudioBufferSourceNode; gain: GainNode; name: AbSource }> = [];

  const position = (): number => (playing && duration > 0 ? (offset + (ctx.currentTime - startedAt)) % duration : offset);

  function teardown(): void {
    for (const n of nodes) {
      try { n.src.stop(); } catch { /* already stopped */ }
      n.src.disconnect();
      n.gain.disconnect();
    }
    nodes = [];
  }

  function levelOf(name: AbSource): number {
    return name === current ? (match ? gains[name] : 1) : 0;
  }

  function applyGains(): void {
    for (const n of nodes) n.gain.gain.setTargetAtTime(levelOf(n.name), ctx.currentTime, SWITCH_SECONDS / 3);
  }

  function startNodes(at: number): void {
    if (!signals) return;
    teardown();
    const len = Math.min(signals.dry.length, signals.nam.length, signals.pedal.length);
    duration = len / rate;
    offset = duration > 0 ? at % duration : 0;
    startedAt = ctx.currentTime;
    for (const name of AB_SOURCES) {
      const buf = ctx.createBuffer(1, len, rate);
      buf.getChannelData(0).set(signals[name].subarray(0, len));
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const gain = ctx.createGain();
      gain.gain.value = levelOf(name);
      src.connect(gain);
      gain.connect(master);
      src.start(0, offset);
      nodes.push({ src, gain, name });
    }
    playing = true;
  }

  return {
    setSignals(s, r) {
      const was = playing;
      const at = position();
      signals = s;
      rate = r;
      gains = matchGains(s);
      if (was) startNodes(at);
      else { offset = 0; duration = Math.min(s.dry.length, s.nam.length, s.pedal.length) / r; }
    },
    play(source) {
      if (!signals) return;
      current = source;
      if (!playing) startNodes(offset);
      else applyGains();
    },
    stop() {
      teardown();
      playing = false;
      offset = 0;
    },
    get playing() { return playing; },
    get current() { return current; },
    position,
    setVolume(v) {
      vol = Math.min(1, Math.max(0, v));
      master.gain.setTargetAtTime(vol, ctx.currentTime, 0.01);
    },
    volume: () => vol,
    setLoudnessMatch(on) {
      match = on;
      applyGains();
    },
    loudnessMatch: () => match,
    dispose() {
      teardown();
      playing = false;
      master.disconnect();
      limiter.disconnect();
      ceiling.disconnect();
      signals = null;
    },
  };
}
