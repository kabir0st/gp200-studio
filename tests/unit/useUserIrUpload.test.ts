import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMidiDevice } from '@/hooks/useMidiDevice';
import { FakePedal, type FakePedalOptions } from '../support/fakePedal';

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

function someIr(): Int32Array {
  return Int32Array.from({ length: 1024 }, (_, i) => ((i * 7919) % 20001) - 10000);
}

describe('readUserIrSlots', () => {
  it('shares one read between callers that ask at the same time', async () => {
    const { pedal, device } = await connected();
    const before = pedal.irNameQueries.length;
    const [a, b] = await settle(() => Promise.all([
      device.current.readUserIrSlots(),
      device.current.readUserIrSlots(),
    ]));
    expect(a).toHaveLength(20);
    expect(b).toEqual(a);
    expect(pedal.irNameQueries.length - before).toBe(20);
  });

  it('reads all 20 slots, flagging the ones never loaded', async () => {
    const { pedal, device } = await connected();
    pedal.irSlots[3] = { name: 'Fender Twin', flag: 0 };
    const slots = await settle(() => device.current.readUserIrSlots());
    expect(slots).toHaveLength(20);
    expect(slots[0]).toEqual({ slot: 0, name: 'User IR', flag: 1, empty: true, sum: 0 });
    expect(slots[3]).toEqual({ slot: 3, name: 'Fender Twin', flag: 0, empty: false, sum: 0 });
    expect(device.current.userIrNames[3]).toBe('Fender Twin');
    expect(device.current.userIrNames).toHaveLength(20);
  });

  it('shows the names after an upload', async () => {
    const { device } = await connected();
    await settle(() => device.current.uploadUserIr(5, 'Marshall', someIr()));
    const slots = await settle(() => device.current.readUserIrSlots());
    expect(slots[5]).toMatchObject({ name: 'Marshall', empty: false });
  });

  it('keeps the names after slot 19 as they were', async () => {
    const { device } = await connected();
    await settle(() => device.current.readUserIrSlots());
    expect(device.current.userIrNames.slice(20)).toEqual([]);
  });

  it('throws a plain message when the pedal does not answer', async () => {
    const { pedal, device } = await connected({ silentIrNameReads: true });
    await expect(settle(() => device.current.readUserIrSlots()))
      .rejects.toThrow('did not answer when asked for its User IR names');
    expect(pedal.irNameQueries).toEqual([0, 0]); // one try and one retry, then it gives up
  });

  it('is refused while an upload runs, and the upload is not disturbed', async () => {
    const { pedal, device } = await connected();
    const [upload, read] = await settle(() => Promise.allSettled([
      device.current.uploadUserIr(2, 'Busy', someIr()),
      device.current.readUserIrSlots(),
    ]));
    expect(read.status).toBe('rejected');
    expect(upload.status === 'fulfilled' && upload.value.status).toBe('done');
    expect(pedal.irSlots[2].name).toBe('Busy');
  });
});

describe('uploadUserIr', () => {
  it('stores the samples under the name, reports progress and confirms', async () => {
    const { pedal, device } = await connected();
    const samples = someIr();
    const progress: [number, number][] = [];
    const result = await settle(() => device.current.uploadUserIr(12, 'Twin Reverb', samples, {
      onProgress: (sent, total) => progress.push([sent, total]),
    }));
    expect(result.status).toBe('done');
    expect(result.message).toBe('Loaded into slot 13 as "Twin Reverb".');
    expect(result.nameBefore).toBe('User IR');
    expect(result.nameNow).toBe('Twin Reverb');
    expect(pedal.irSlots[12]).toEqual({ name: 'Twin Reverb', flag: 0 });
    expect(pedal.irSamples[12]).toEqual(samples);
    expect(pedal.irUploads).toEqual([{ slot: 12, name: 'Twin Reverb', accepted: true }]);
    expect(progress).toHaveLength(35);
    expect(progress[0]).toEqual([1, 35]);
    expect(progress[34]).toEqual([35, 35]);
    expect(device.current.userIrNames[12]).toBe('Twin Reverb');
  });

  it('keeps the pedal echoes out of the editor', async () => {
    const { device } = await connected();
    const onToggle = vi.fn();
    const onChange = vi.fn();
    const onEffect = vi.fn(() => true);
    device.current.setOnDeviceToggle(onToggle);
    device.current.setOnDeviceChange(onChange);
    device.current.setOnDeviceEffectChange(onEffect);
    await settle(() => device.current.uploadUserIr(0, 'Quiet', someIr()));
    expect(onToggle).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(onEffect).not.toHaveBeenCalled();
  });

  it('says so when the pedal refuses', async () => {
    const { pedal, device } = await connected({ irStatus: 2 });
    const result = await settle(() => device.current.uploadUserIr(4, 'Nope', someIr()));
    expect(result.status).toBe('failed');
    expect(result.message).toContain('refused the IR (code 2)');
    expect(result.message).toContain('"User IR"');
    expect(pedal.irSlots[4].name).toBe('User IR');
  });

  it('counts a stored but unconfirmed upload as done, unchecked', async () => {
    const { pedal, device } = await connected({ silentIrResult: true });
    const result = await settle(() => device.current.uploadUserIr(6, 'Quiet one', someIr()));
    expect(result.status).toBe('done-unchecked');
    expect(result.message).toContain('did not send its confirmation');
    expect(result.message).toContain('"Quiet one"');
    expect(pedal.irSlots[6].name).toBe('Quiet one');
  });

  it('is done-unchecked, not failed, when the name cannot be read after a good result', async () => {
    const { device } = await connected({ silentIrNameReads: true });
    const result = await settle(() => device.current.uploadUserIr(7, 'Unread', someIr()));
    expect(result.status).toBe('done-unchecked');
    expect(result.nameNow).toBeNull();
    expect(result.nameBefore).toBeNull();
    expect(result.message).toContain('confirmed');
    expect(device.current.userIrNames[7]).toBe('Unread');
  });

  it('still uploads when the pedal does not answer the first name read', async () => {
    const { pedal, device } = await connected({ silentIrNameReads: true });
    const result = await settle(() => device.current.uploadUserIr(8, 'Late reply', someIr(), {
      onProgress: (sent) => { if (sent === 1) pedal.silentIrNameReads = false; },
    }));
    expect(result.status).toBe('done');
    expect(result.nameBefore).toBeNull();
  });

  it('fails, leaving the slot alone, when a frame is lost', async () => {
    const { pedal, device } = await connected({ dropIrFrames: [20] });
    pedal.irSlots[9] = { name: 'Old one', flag: 0 };
    const result = await settle(() => device.current.uploadUserIr(9, 'New one', someIr()));
    expect(result.status).toBe('failed');
    expect(result.message).toContain('did not confirm');
    expect(result.message).toContain('lost');
    expect(result.message).toContain('"Old one"');
    expect(pedal.irSlots[9].name).toBe('Old one');
    expect(pedal.irUploads).toEqual([]);
  });

  it('recovers after a lost frame: the next upload works', async () => {
    const { pedal, device } = await connected({ dropIrFrames: [20] });
    await settle(() => device.current.uploadUserIr(9, 'First', someIr()));
    pedal.dropIrFrames.clear();
    const result = await settle(() => device.current.uploadUserIr(9, 'Second', someIr()));
    expect(result.status).toBe('done');
    expect(pedal.irSlots[9].name).toBe('Second');
  });

  it('cancels at frame 10: slot unchanged, and says so', async () => {
    const { pedal, device } = await connected();
    pedal.irSlots[11] = { name: 'Old name', flag: 0 };
    const controller = new AbortController();
    const sentCounts: number[] = [];
    const result = await settle(() => device.current.uploadUserIr(11, 'Replacement', someIr(), {
      signal: controller.signal,
      onProgress: (sent) => {
        sentCounts.push(sent);
        if (sent === 10) controller.abort();
      },
    }));
    expect(result.status).toBe('cancelled');
    expect(result.message).toBe('Cancelled. Slot 12 was not changed: it is still "Old name".');
    expect(result.nameNow).toBe('Old name');
    expect(sentCounts.at(-1)).toBe(10);
    expect(pedal.irSlots[11].name).toBe('Old name');
    expect(pedal.irUploads).toEqual([]);
  });

  it('cannot be cancelled once the last frame is out', async () => {
    const { pedal, device } = await connected();
    const controller = new AbortController();
    const result = await settle(() => device.current.uploadUserIr(1, 'Too late', someIr(), {
      signal: controller.signal,
      onProgress: (sent, total) => { if (sent === total) controller.abort(); },
    }));
    expect(result.status).toBe('done');
    expect(pedal.irSlots[1].name).toBe('Too late');
  });

  it('can be used again after a cancel', async () => {
    const { pedal, device } = await connected();
    const controller = new AbortController();
    await settle(() => device.current.uploadUserIr(0, 'Aborted', someIr(), {
      signal: controller.signal,
      onProgress: (sent) => { if (sent === 3) controller.abort(); },
    }));
    const result = await settle(() => device.current.uploadUserIr(0, 'Whole', someIr()));
    expect(result.status).toBe('done');
    expect(pedal.irSlots[0].name).toBe('Whole');
  });

  it('refuses a second upload while one runs', async () => {
    const { pedal, device } = await connected();
    const [first, second] = await settle(() => Promise.all([
      device.current.uploadUserIr(0, 'First', someIr()),
      device.current.uploadUserIr(1, 'Second', someIr()),
    ]));
    expect(first.status).toBe('done');
    expect(second.status).toBe('failed');
    expect(second.message).toContain('nothing was sent');
    expect(pedal.irSlots[1].name).toBe('User IR');
    expect(pedal.irUploads).toHaveLength(1);
  });

  it('refuses while a footswitch operation runs', async () => {
    const { pedal, device } = await connected();
    const [tables, upload] = await settle(() => Promise.all([
      device.current.readFootswitchTables(),
      device.current.uploadUserIr(0, 'Blocked', someIr()),
    ]));
    expect(tables.activeMode).toBe(1);
    expect(upload.status).toBe('failed');
    expect(pedal.irNameQueries).toEqual([]);
    expect(pedal.irUploads).toEqual([]);
  });

  it('makes a footswitch read refuse while it runs', async () => {
    const { device } = await connected();
    const [upload, tables] = await settle(() => Promise.allSettled([
      device.current.uploadUserIr(0, 'Busy', someIr()),
      device.current.readFootswitchTables(),
    ]));
    expect(upload.status === 'fulfilled' && upload.value.status).toBe('done');
    expect(tables.status).toBe('rejected');
  });

  it('refuses a slot the pedal does not have, sending nothing', async () => {
    const { pedal, device } = await connected();
    for (const slot of [-1, 20, 1.5]) {
      const result = await settle(() => device.current.uploadUserIr(slot, 'Nowhere', someIr()));
      expect(result.status).toBe('failed');
    }
    expect(pedal.irNameQueries).toEqual([]);
    expect(pedal.irUploads).toEqual([]);
  });

  it('refuses when not connected', async () => {
    const { result } = renderHook(() => useMidiDevice());
    const outcome = await result.current.uploadUserIr(0, 'Nobody home', someIr());
    expect(outcome.status).toBe('failed');
    expect(outcome.message).toContain('not connected');
  });

  it('turns samples the pedal cannot take into a failed result, not an exception', async () => {
    const { pedal, device } = await connected();
    const result = await settle(() => device.current.uploadUserIr(0, 'Short', new Int32Array(10)));
    expect(result.status).toBe('failed');
    expect(pedal.irUploads).toEqual([]);
    // and the busy flag is released
    const again = await settle(() => device.current.uploadUserIr(0, 'Fine', someIr()));
    expect(again.status).toBe('done');
  });
});
