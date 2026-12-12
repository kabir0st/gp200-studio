import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createGp200Capture,
  findGp200Input,
  NO_GP200_MESSAGE,
  pickGp200Input,
  type CaptureEnvironment,
} from '@/audio/loudness-capture';

const dev = (kind: MediaDeviceKind, label: string, deviceId: string) => (
  { kind, label, deviceId, groupId: '', toJSON: () => ({}) } as MediaDeviceInfo
);

const stream = () => {
  const track = { stop: vi.fn() };
  return { track, stream: { getTracks: () => [track] } as unknown as MediaStream };
};

afterEach(() => vi.unstubAllGlobals());

describe('findGp200Input', () => {
  it('picks the GP-200 input and ignores everything else', async () => {
    const devices = [
      dev('audioinput', 'Built-in Microphone', 'mic'),
      dev('audiooutput', 'GP-200 Analog Surround 4.0', 'out'),
      dev('audioinput', 'GP-200 Analog Surround 2.1', 'gp'),
    ];
    const md = { enumerateDevices: vi.fn().mockResolvedValue(devices), getUserMedia: vi.fn() };
    await expect(findGp200Input(md)).resolves.toEqual({ deviceId: 'gp', label: 'GP-200 Analog Surround 2.1' });
    expect(md.getUserMedia).not.toHaveBeenCalled();
    expect(pickGp200Input([dev('audioinput', 'gp200 usb', 'x')])?.deviceId).toBe('x');
  });

  it('refuses when only other inputs exist, without opening any', async () => {
    const md = {
      enumerateDevices: vi.fn().mockResolvedValue([dev('audioinput', 'Built-in Microphone', 'mic')]),
      getUserMedia: vi.fn(),
    };
    await expect(findGp200Input(md)).rejects.toThrow(NO_GP200_MESSAGE);
    expect(md.getUserMedia).not.toHaveBeenCalled();
  });

  it('asks for permission once when labels are hidden, stops that stream, then looks again', async () => {
    const probe = stream();
    const md = {
      enumerateDevices: vi.fn()
        .mockResolvedValueOnce([dev('audioinput', '', 'a')])
        .mockResolvedValueOnce([dev('audioinput', 'GP-200 Analog Surround 2.1', 'a')]),
      getUserMedia: vi.fn().mockResolvedValue(probe.stream),
    };
    await expect(findGp200Input(md)).resolves.toMatchObject({ deviceId: 'a' });
    expect(md.getUserMedia).toHaveBeenCalledTimes(1);
    expect(md.getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(probe.track.stop).toHaveBeenCalled();
  });

  it('says so when permission is denied', async () => {
    const md = {
      enumerateDevices: vi.fn().mockResolvedValue([dev('audioinput', '', 'a')]),
      getUserMedia: vi.fn().mockRejectedValue(new Error('denied')),
    };
    await expect(findGp200Input(md)).rejects.toThrow(/Allow microphone access/);
  });
});

function fakeContext() {
  const worklet = {
    port: { postMessage: vi.fn(), onmessage: null as ((e: MessageEvent) => void) | null },
    connect: vi.fn(), disconnect: vi.fn(),
  };
  const node = () => ({ connect: vi.fn(), disconnect: vi.fn() });
  const ctx = {
    sampleRate: 16000,
    state: 'running',
    destination: { name: 'speakers' },
    audioWorklet: { addModule: vi.fn().mockResolvedValue(undefined) },
    createMediaStreamSource: vi.fn(() => ({ ...node(), kind: 'source' })),
    createAnalyser: vi.fn(() => ({ ...node(), fftSize: 2048, getFloatTimeDomainData: vi.fn() })),
    createGain: vi.fn(() => ({ ...node(), gain: { value: 1 } })),
    close: vi.fn().mockResolvedValue(undefined),
    resume: vi.fn(),
  };
  return { ctx, worklet };
}

describe('createGp200Capture', () => {
  function setup(devices: MediaDeviceInfo[], engine: CaptureEnvironment['engine'] = () => null) {
    const { ctx, worklet } = fakeContext();
    const media = stream();
    const md = {
      enumerateDevices: vi.fn().mockResolvedValue(devices),
      getUserMedia: vi.fn().mockResolvedValue(media.stream),
    };
    vi.stubGlobal('AudioWorkletNode', vi.fn(function () { return worklet; }));
    const capture = createGp200Capture({
      mediaDevices: () => md,
      createContext: () => ctx as unknown as AudioContext,
      workletUrl: 'worklet.js',
      engine,
    });
    return { capture, ctx, worklet, md, media };
  }

  it('opens exactly the GP-200 device with processing switched off', async () => {
    const { capture, md, ctx } = setup([
      dev('audioinput', 'Built-in Microphone', 'mic'),
      dev('audioinput', 'GP-200 Analog Surround 2.1', 'gp'),
    ]);
    await expect(capture.start()).resolves.toEqual({ label: 'GP-200 Analog Surround 2.1' });
    expect(md.getUserMedia).toHaveBeenCalledTimes(1);
    expect(md.getUserMedia).toHaveBeenCalledWith({
      audio: {
        deviceId: { exact: 'gp' },
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    expect(ctx.audioWorklet.addModule).toHaveBeenCalledWith('worklet.js');
  });

  it('never asks for a non-GP-200 device and opens nothing when there is none', async () => {
    const { capture, md, ctx } = setup([dev('audioinput', 'Built-in Microphone', 'mic')]);
    await expect(capture.start()).rejects.toThrow(NO_GP200_MESSAGE);
    expect(md.getUserMedia).not.toHaveBeenCalled();
    expect(ctx.createMediaStreamSource).not.toHaveBeenCalled();
  });

  it('keeps the input away from the speakers', async () => {
    const { capture, ctx } = setup([dev('audioinput', 'GP-200 Analog Surround 2.1', 'gp')]);
    await capture.start();
    const source = ctx.createMediaStreamSource.mock.results[0]!.value as { connect: ReturnType<typeof vi.fn> };
    const targets = source.connect.mock.calls.map((c) => c[0] as unknown);
    expect(targets).not.toContain(ctx.destination);
    expect(targets).toHaveLength(2);
  });

  it('records an exact number of frames in frame mode and joins the chunks', async () => {
    const { capture, worklet } = setup([dev('audioinput', 'GP-200 Analog Surround 2.1', 'gp')]);
    await capture.start();
    const pending = capture.record(2, new AbortController().signal);
    expect(worklet.port.postMessage).toHaveBeenCalledWith({
      type: 'arm', mode: 'frame', startFrame: 0, bodyFrames: 32000, tailFrames: 0,
    });
    const send = (data: unknown) => worklet.port.onmessage!({ data } as MessageEvent);
    send({ type: 'chunk', samples: new Float32Array([1, 2]) });
    send({ type: 'chunk', samples: new Float32Array([3]) });
    send({ type: 'ended', bodyFrames: 3, tailFrames: 0, reason: 'length' });
    const take = await pending;
    expect([...take.samples]).toEqual([1, 2, 3]);
    expect(take.sampleRate).toBe(16000);
  });

  it('cancels the take when aborted', async () => {
    const { capture, worklet } = setup([dev('audioinput', 'GP-200 Analog Surround 2.1', 'gp')]);
    await capture.start();
    const abort = new AbortController();
    const pending = capture.record(2, abort.signal);
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(worklet.port.postMessage).toHaveBeenCalledWith({ type: 'cancel' });
  });

  it('releases the stream and its own context on stop', async () => {
    const { capture, ctx, media } = setup([dev('audioinput', 'GP-200 Analog Surround 2.1', 'gp')]);
    await capture.start();
    capture.stop();
    expect(media.track.stop).toHaveBeenCalled();
    expect(ctx.close).toHaveBeenCalled();
    expect(capture.getLevel()).toBe(0);
  });

  it('reuses the running engine only when it is on the GP-200, and leaves it open', async () => {
    const shared = fakeContext();
    const engine = (label: string) => () => ({
      active: true,
      deviceLabel: label,
      getContext: () => shared.ctx as unknown as AudioContext,
      getSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }) as unknown as MediaStreamAudioSourceNode,
    }) as never;

    const good = setup([dev('audioinput', 'GP-200 Analog Surround 2.1', 'gp')], engine('GP-200 Analog Surround 2.1'));
    vi.stubGlobal('AudioWorkletNode', vi.fn(function () { return shared.worklet; }));
    await good.capture.start();
    expect(good.md.getUserMedia).not.toHaveBeenCalled();
    good.capture.stop();
    expect(shared.ctx.close).not.toHaveBeenCalled();

    const other = setup([dev('audioinput', 'Built-in Microphone', 'mic')], engine('Built-in Microphone'));
    await expect(other.capture.start()).rejects.toThrow(NO_GP200_MESSAGE);
    expect(other.md.getUserMedia).not.toHaveBeenCalled();
  });
});
