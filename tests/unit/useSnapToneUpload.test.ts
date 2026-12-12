import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMidiDevice } from '@/hooks/useMidiDevice';
import { SysExCodec } from '@/core/SysExCodec';
import { buildSnapTone, type SnapToneParams } from '@/core/snaptone/container';
import { buildSnapToneUploadMessage } from '@/core/snaptoneProtocol';
import { FakePedal, type FakePedalOptions } from '../support/fakePedal';

vi.setConfig({ testTimeout: 90000 });

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'requestMIDIAccess');
});

async function settle<T>(action: () => Promise<T>): Promise<T> {
  let outcome: { value: T } | { error: unknown } | null = null;
  await act(async () => {
    action().then(
      (value) => { outcome = { value }; },
      (error: unknown) => { outcome = { error }; },
    );
    for (let i = 0; i < 20000 && !outcome; i++) await vi.advanceTimersByTimeAsync(10);
  });
  if (!outcome) throw new Error('action never settled');
  if ('error' in outcome) throw (outcome as { error: unknown }).error;
  return (outcome as { value: T }).value;
}

async function connected(options: FakePedalOptions = {}) {
  const pedal = new FakePedal(options);
  Object.defineProperty(navigator, 'requestMIDIAccess', {
    configurable: true,
    value: async () => pedal.access(),
  });
  const { result } = renderHook(() => useMidiDevice());
  await settle(() => result.current.connect());
  expect(result.current.status).toBe('connected');
  return { pedal, device: result };
}

function someBlob(seed = 1): Uint8Array {
  const p: SnapToneParams = {
    biquadA: { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 },
    biquadB: { b0: 0.996, b1: -1.992, b2: 0.996, a1: -1.9925, a2: 0.9926 },
    curve: [0.04, 0.05, 61.5, 50.25],
    arr1: new Float32Array(128).map((_, i) => Math.fround(Math.sin(i * seed) / (1 + i))),
    arr2: new Float32Array(1024).map((_, i) => Math.fround(Math.cos(i * 0.3 * seed) / (1 + i))),
  };
  return buildSnapTone(p);
}

describe('readSnapToneSlots', () => {
  it('reads all 10 slots, flagging the ones never loaded', async () => {
    const { pedal, device } = await connected();
    pedal.snapToneSlots[4] = { name: 'Plexi Lead', flag: 0, sum: 0 };
    const slots = await settle(() => device.current.readSnapToneSlots());
    expect(slots).toHaveLength(10);
    expect(slots[0]).toEqual({ slot: 0, name: '', filled: false });
    expect(slots[4]).toEqual({ slot: 4, name: 'Plexi Lead', filled: true });
    expect(pedal.snapToneNameQueries).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('throws a plain message when the pedal does not answer', async () => {
    const { device } = await connected({ silentSnapToneNameReads: true });
    await expect(settle(() => device.current.readSnapToneSlots()))
      .rejects.toThrow('did not answer when asked for its SnapTone names');
  });
});

describe('uploadSnapTone', () => {
  it('stores the blob under the name, reports progress and confirms', async () => {
    const { pedal, device } = await connected();
    const blob = someBlob();
    const progress: [number, number][] = [];
    const result = await settle(() => device.current.uploadSnapTone(7, 'Plexi NAM', blob, {
      onProgress: (sent, total) => progress.push([sent, total]),
    }));
    expect(result.status).toBe('done');
    expect(result.message).toBe('Sent to slot 8 as "Plexi NAM".');
    expect(result.nameBefore).toBe('');
    expect(result.nameNow).toBe('Plexi NAM');
    expect(pedal.snapToneSlots[7]).toMatchObject({ name: 'Plexi NAM', flag: 0 });
    expect(Array.from(pedal.snapToneBlobs[7].subarray(0, blob.length))).toEqual(Array.from(blob));
    expect(pedal.snapToneUploads).toEqual([{ slot: 7, name: 'Plexi NAM', accepted: true }]);
    expect(progress).toHaveLength(69);
    expect(progress[68]).toEqual([69, 69]);
    // and a later name query sees the new name
    const slots = await settle(() => device.current.readSnapToneSlots());
    expect(slots[7]).toEqual({ slot: 7, name: 'Plexi NAM', filled: true });
  });

  it('keeps the replies and the pedal echoes out of the editor', async () => {
    const { device } = await connected();
    const onToggle = vi.fn();
    const onChange = vi.fn();
    const onEffect = vi.fn(() => true);
    device.current.setOnDeviceToggle(onToggle);
    device.current.setOnDeviceChange(onChange);
    device.current.setOnDeviceEffectChange(onEffect);
    await settle(() => device.current.uploadSnapTone(0, 'Quiet', someBlob()));
    await settle(() => device.current.readSnapToneSlots());
    expect(onToggle).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(onEffect).not.toHaveBeenCalled();
  });

  it('says so when the pedal answers with another status', async () => {
    const { pedal, device } = await connected({ snapToneStatus: 2 });
    const result = await settle(() => device.current.uploadSnapTone(4, 'Nope', someBlob()));
    expect(result.status).toBe('failed');
    expect(result.message).toContain('refused the SnapTone (code 2)');
    expect(result.message).toContain('may be unchanged');
    expect(pedal.snapToneSlots[4].name).toBe('');
  });

  it('fails after waiting when the pedal never answers, leaving the slot alone', async () => {
    const { pedal, device } = await connected({ snapToneFailSlots: [3] });
    pedal.snapToneSlots[3] = { name: 'Old one', flag: 0, sum: 0 };
    const started = Date.now();
    const result = await settle(() => device.current.uploadSnapTone(3, 'New one', someBlob()));
    expect(Date.now() - started).toBeGreaterThanOrEqual(8000);
    expect(result.status).toBe('failed');
    expect(result.message).toContain('did not confirm');
    expect(result.message).toContain('"Old one"');
    expect(pedal.snapToneSlots[3].name).toBe('Old one');
  });

  it('counts a stored but unconfirmed upload as done, unchecked', async () => {
    const { pedal, device } = await connected({ silentSnapToneResult: true });
    const result = await settle(() => device.current.uploadSnapTone(6, 'Quiet one', someBlob()));
    expect(result.status).toBe('done-unchecked');
    expect(result.message).toContain('did not send its confirmation');
    expect(pedal.snapToneSlots[6].name).toBe('Quiet one');
  });

  it('is done-unchecked, not failed, when the name cannot be read after a good result', async () => {
    const { device } = await connected({ silentSnapToneNameReads: true });
    const result = await settle(() => device.current.uploadSnapTone(2, 'Unread', someBlob()));
    expect(result.status).toBe('done-unchecked');
    expect(result.nameNow).toBeNull();
  });

  it('cancels at frame 10: slot unchanged, and says so', async () => {
    const { pedal, device } = await connected();
    pedal.snapToneSlots[1] = { name: 'Old name', flag: 0, sum: 0 };
    const controller = new AbortController();
    const sent: number[] = [];
    const result = await settle(() => device.current.uploadSnapTone(1, 'Replacement', someBlob(), {
      signal: controller.signal,
      onProgress: (n) => { sent.push(n); if (n === 10) controller.abort(); },
    }));
    expect(result.status).toBe('cancelled');
    expect(result.message).toBe('Cancelled. Slot 2 was not changed: it is still "Old name".');
    expect(sent.at(-1)).toBe(10);
    expect(pedal.snapToneUploads).toEqual([]);
  });

  it('cannot be cancelled once the last frame is out, and can be used again after a cancel', async () => {
    const { pedal, device } = await connected();
    const late = new AbortController();
    const done = await settle(() => device.current.uploadSnapTone(1, 'Too late', someBlob(), {
      signal: late.signal,
      onProgress: (n, total) => { if (n === total) late.abort(); },
    }));
    expect(done.status).toBe('done');
    const early = new AbortController();
    await settle(() => device.current.uploadSnapTone(0, 'Aborted', someBlob(), {
      signal: early.signal,
      onProgress: (n) => { if (n === 3) early.abort(); },
    }));
    const again = await settle(() => device.current.uploadSnapTone(0, 'Whole', someBlob()));
    expect(again.status).toBe('done');
    expect(pedal.snapToneSlots[0].name).toBe('Whole');
  });

  it('refuses a bad blob, an empty or long name and a bad slot, sending nothing', async () => {
    const { pedal, device } = await connected();
    const bad = someBlob();
    bad[40] ^= 0xFF; // breaks the CRC
    const cases: [number, string, Uint8Array][] = [
      [0, 'Fine', bad],
      [0, 'Fine', new Uint8Array(100)],
      [0, '   ', someBlob()],
      [0, '\u65E5\u672C', someBlob()],
      [0, 'Sixteen chars!!!', someBlob()],
      [10, 'Nowhere', someBlob()],
      [-1, 'Nowhere', someBlob()],
    ];
    for (const [slot, name, blob] of cases) {
      const result = await settle(() => device.current.uploadSnapTone(slot, name, blob));
      expect(result.status).toBe('failed');
      expect(result.message).toContain('Nothing was sent');
    }
    expect(pedal.snapToneNameQueries).toEqual([]);
    expect(pedal.snapToneUploads).toEqual([]);
  });

  it('refuses a second upload while one runs, and when not connected', async () => {
    const { pedal, device } = await connected();
    const [first, second] = await settle(() => Promise.all([
      device.current.uploadSnapTone(0, 'First', someBlob()),
      device.current.uploadSnapTone(1, 'Second', someBlob()),
    ]));
    expect(first.status).toBe('done');
    expect(second.status).toBe('failed');
    expect(pedal.snapToneUploads).toHaveLength(1);
    const { result } = renderHook(() => useMidiDevice());
    const none = await result.current.uploadSnapTone(0, 'Nobody home', someBlob());
    expect(none.status).toBe('failed');
    expect(none.message).toContain('not connected');
  });
});

describe('the fake pedal, like the real one, ignores a message with a frame over 256 bytes', () => {
  it('stores nothing and never confirms', async () => {
    const { pedal } = await connected();
    const message = buildSnapToneUploadMessage(2, 'Big frames', someBlob());
    const confirmations = vi.fn();
    pedal.input.onmidimessage = confirmations;
    for (let off = 0; off < message.length; off += 130) { // 130 bytes -> 274 byte frames
      const frame = SysExCodec.buildFrame(0x12, message.subarray(off, off + 130), off, message.length);
      if (off === 0) expect(frame.length).toBeGreaterThan(256);
      pedal.output.send(frame);
    }
    await vi.advanceTimersByTimeAsync(1000);
    expect(pedal.snapToneUploads).toEqual([]);
    expect(pedal.snapToneSlots[2].name).toBe('');
    expect(confirmations).not.toHaveBeenCalled();
  });
});
