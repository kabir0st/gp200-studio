import type { AudioMeterApi } from '@/hooks/useAudioMeter';
import type { LoudnessCapture, RecordedTake } from '@/hooks/useLoudnessMatch';

// Records the GP-200's own USB return, and nothing else. The loudness run
// measures patches on the pedal, so a laptop microphone or any other input
// would give meaningless numbers: if no GP-200 input is found this refuses
// instead of falling back to the default input.
//
// Raw samples come from the looper's recorder worklet (all channels averaged to
// mono, a take of an exact length in 'frame' mode). The input is never
// connected to the speakers. As in the looper, the recorder's own (silent)
// output goes through a gain of 0 to the destination, because a node with no
// path to the destination may not be run by the browser.

export const GP200_INPUT_LABEL = /GP-?200/i;

export const NO_GP200_MESSAGE =
  'The GP-200 audio input was not found. Connect the pedal with its USB cable, allow microphone access in the browser, and try again. ' +
  'The app only listens to the GP-200, never to another input.';

/** Same file the looper loads: a real, separately fetched asset. */
const recorderWorkletUrl = new URL('../audio/looper-recorder.worklet.js', import.meta.url).href;

type DevicesApi = Pick<MediaDevices, 'enumerateDevices' | 'getUserMedia'>;

export interface CaptureEnvironment {
  mediaDevices: () => DevicesApi | undefined;
  createContext: () => AudioContext;
  workletUrl: string;
  /** The app's shared audio engine, if there is one. */
  engine: () => AudioMeterApi | null;
}

export interface Gp200Input {
  deviceId: string;
  label: string;
}

export function pickGp200Input(devices: MediaDeviceInfo[]): Gp200Input | null {
  const match = devices.find(
    (d) => d.kind === 'audioinput' && d.label !== '' && GP200_INPUT_LABEL.test(d.label),
  );
  return match ? { deviceId: match.deviceId, label: match.label } : null;
}

/** Look for the GP-200's input without opening anything we keep. Labels are only
 *  readable once the browser has been given microphone permission, so when none
 *  can be read, one permission request is made and its stream is stopped at once. */
export async function findGp200Input(md: DevicesApi): Promise<Gp200Input> {
  let devices = await md.enumerateDevices();
  let found = pickGp200Input(devices);
  if (!found) {
    const inputs = devices.filter((d) => d.kind === 'audioinput');
    const hidden = inputs.length === 0 || inputs.some((d) => d.label === '');
    if (hidden) {
      try {
        const probe = await md.getUserMedia({ audio: true });
        probe.getTracks().forEach((track) => track.stop());
      } catch {
        throw new Error(
          'The browser was not allowed to use the microphone, so the GP-200 audio input cannot be listened to. ' +
          'Allow microphone access for this page and try again.',
        );
      }
      devices = await md.enumerateDevices();
      found = pickGp200Input(devices);
    }
  }
  if (!found) throw new Error(NO_GP200_MESSAGE);
  return found;
}

function abortError(): Error {
  const err = new Error('Stopped');
  err.name = 'AbortError';
  return err;
}

const loaded = new WeakMap<BaseAudioContext, Promise<void>>();

async function loadRecorder(ctx: AudioContext, url: string): Promise<void> {
  let pending = loaded.get(ctx);
  if (!pending) {
    pending = ctx.audioWorklet.addModule(url);
    loaded.set(ctx, pending);
  }
  await pending;
}

function levelFrom(analyser: AnalyserNode, buf: Float32Array<ArrayBuffer>): number {
  analyser.getFloatTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i]! * buf[i]!;
  const db = 20 * Math.log10(Math.sqrt(sum / buf.length) || 1e-6);
  return Math.min(1, Math.max(0, (db + 60) / 60));
}

interface Session {
  ctx: AudioContext;
  source: AudioNode;
  recorder: AudioWorkletNode;
  analyser: AnalyserNode;
  silent: GainNode;
  buf: Float32Array<ArrayBuffer>;
  label: string;
  stream: MediaStream | null;
  ownsContext: boolean;
}

/** The real capture: see the file header. */
export function createGp200Capture(env: CaptureEnvironment): LoudnessCapture {
  let session: Session | null = null;
  let starting: Promise<{ label: string }> | null = null;

  async function open(): Promise<Session> {
    const engine = env.engine();
    let ctx: AudioContext | null = null;
    let source: AudioNode | null = null;
    let stream: MediaStream | null = null;
    let label = '';
    let ownsContext = false;

    if (engine && engine.active && engine.deviceLabel && GP200_INPUT_LABEL.test(engine.deviceLabel)) {
      ctx = engine.getContext();
      source = engine.getSource();
      label = engine.deviceLabel;
    }
    if (!ctx || !source) {
      const md = env.mediaDevices();
      if (!md) throw new Error('This browser cannot record audio.');
      const input = await findGp200Input(md);
      stream = await md.getUserMedia({
        audio: {
          deviceId: { exact: input.deviceId },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      ctx = env.createContext();
      ownsContext = true;
      source = ctx.createMediaStreamSource(stream);
      label = input.label;
    }
    try {
      if (ctx.state === 'suspended') await ctx.resume();
      // The looper may have loaded the same module on a shared context already,
      // which makes a second load fail; what matters is whether the node exists.
      let loadError: unknown = null;
      await loadRecorder(ctx, env.workletUrl).catch((err: unknown) => { loadError = err; });
      let recorder: AudioWorkletNode;
      try {
        recorder = new AudioWorkletNode(ctx, 'looper-recorder');
      } catch (err) {
        throw loadError ?? err;
      }
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      source.connect(recorder);
      const silent = ctx.createGain();
      silent.gain.value = 0;
      recorder.connect(silent);
      silent.connect(ctx.destination);
      return {
        ctx, source, recorder, analyser, silent, label, stream, ownsContext,
        buf: new Float32Array(analyser.fftSize),
      };
    } catch (err) {
      stream?.getTracks().forEach((track) => track.stop());
      if (ownsContext) void ctx.close().catch(() => {});
      throw err;
    }
  }

  function teardown() {
    const s = session;
    session = null;
    starting = null;
    if (!s) return;
    try {
      s.source.disconnect(s.analyser);
      s.source.disconnect(s.recorder);
    } catch { /* already gone */ }
    try {
      s.recorder.port.onmessage = null;
      s.recorder.disconnect();
      s.silent.disconnect();
    } catch { /* already gone */ }
    if (s.ownsContext) {
      s.stream?.getTracks().forEach((track) => track.stop());
      void s.ctx.close().catch(() => {});
    }
  }

  return {
    start() {
      if (session) return Promise.resolve({ label: session.label });
      if (!starting) {
        starting = open().then(
          (s) => { session = s; return { label: s.label }; },
          (err: unknown) => { starting = null; throw err; },
        );
      }
      return starting;
    },

    getLevel() {
      return session ? levelFrom(session.analyser, session.buf) : 0;
    },

    record(seconds: number, signal: AbortSignal): Promise<RecordedTake> {
      const s = session;
      if (!s) return Promise.reject(new Error('Audio is not connected.'));
      if (signal.aborted) return Promise.reject(abortError());
      const sampleRate = s.ctx.sampleRate;
      const bodyFrames = Math.round(seconds * sampleRate);
      return new Promise<RecordedTake>((resolve, reject) => {
        const chunks: Float32Array[] = [];
        let finished = false;
        const done = (fn: () => void) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          s.recorder.port.onmessage = null;
          fn();
        };
        const onAbort = () => {
          s.recorder.port.postMessage({ type: 'cancel' });
          done(() => reject(abortError()));
        };
        const timer = setTimeout(() => {
          s.recorder.port.postMessage({ type: 'cancel' });
          done(() => reject(new Error('The GP-200 stopped sending audio. Check the USB cable and try again.')));
        }, (seconds + 4) * 1000);
        signal.addEventListener('abort', onAbort, { once: true });
        s.recorder.port.onmessage = (event: MessageEvent) => {
          const msg = event.data as { type?: string; samples?: Float32Array } | null;
          if (!msg) return;
          if (msg.type === 'chunk' && msg.samples) {
            chunks.push(msg.samples);
          } else if (msg.type === 'ended') {
            done(() => {
              const total = chunks.reduce((n, c) => n + c.length, 0);
              const samples = new Float32Array(total);
              let at = 0;
              for (const c of chunks) {
                samples.set(c, at);
                at += c.length;
              }
              resolve({ samples, sampleRate });
            });
          } else if (msg.type === 'cancelled') {
            done(() => reject(abortError()));
          }
        };
        s.recorder.port.postMessage({
          type: 'arm', mode: 'frame', startFrame: 0, bodyFrames, tailFrames: 0,
        });
      });
    },

    stop() {
      teardown();
    },
  };
}

/** The capture wired to the browser and (when running) the app's audio engine. */
export function createBrowserCapture(engine: () => AudioMeterApi | null): LoudnessCapture {
  return createGp200Capture({
    mediaDevices: () => (typeof navigator === 'undefined' ? undefined : navigator.mediaDevices),
    createContext: () => new AudioContext({ latencyHint: 'interactive' }),
    workletUrl: recorderWorkletUrl,
    engine,
  });
}
