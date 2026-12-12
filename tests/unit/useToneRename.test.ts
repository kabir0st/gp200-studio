import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMidiDevice } from '@/hooks/useMidiDevice';
import { createDefaultPreset } from '@/core/defaultPreset';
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


describe('readSnapToneSlots', () => {
  it('reads the 10 slots in order with their filled flags and keeps userIrNames[20..29] in step', async () => {
    const { pedal, device } = await connected();
    pedal.snapToneSlots[2] = { name: 'Plexi', flag: 0, sum: 77 };
    const slots = await settle(() => device.current.readSnapToneSlots());
    expect(slots).toHaveLength(10);
    expect(slots.map((s) => s.slot)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(slots[2]).toEqual({ slot: 2, name: 'Plexi', filled: true });
    expect(slots[0]).toEqual({ slot: 0, name: 'SnapTone', filled: false });
    expect(device.current.userIrNames).toHaveLength(30);
    expect(device.current.userIrNames[22]).toBe('Plexi');
    expect(pedal.snapToneNameQueries.length).toBe(10);
  });

  it('shares one read, and says so plainly when the pedal is silent', async () => {
    const { pedal, device } = await connected();
    const [a, b] = await settle(() => Promise.all([
      device.current.readSnapToneSlots(), device.current.readSnapToneSlots(),
    ]));
    expect(b).toEqual(a);
    expect(pedal.snapToneNameQueries.length).toBe(10);
    pedal.silentIrNameReads = true;
    await expect(settle(() => device.current.readSnapToneSlots()))
      .rejects.toThrow('did not answer when asked for its SnapTone names');
  });
});

describe('renameToneSlot', () => {
  it('renames a User IR, confirms it on the pedal and leaves everything else alone', async () => {
    const { pedal, device } = await connected();
    pedal.irSlots[3] = { name: 'Old Cab', flag: 0 };
    pedal.irSums[3] = 4242;
    const result = await settle(() => device.current.renameToneSlot('ir', 3, 'Fender Twin'));
    expect(result.status).toBe('done');
    expect(result.message).toBe('User IR slot 4 is now "Fender Twin" (checked on the pedal).');
    expect(result).toMatchObject({ nameNow: 'Fender Twin', nameBefore: 'Old Cab', sumChanged: false });
    expect(pedal.toneRenames).toEqual([{ kind: 'ir', slot: 3, name: 'Fender Twin' }]);
    expect(pedal.irUploads).toEqual([]);
    expect(pedal.irSums[3]).toBe(4242);
    expect(pedal.irSlots[3]).toEqual({ name: 'Fender Twin', flag: 0 });
    expect(device.current.userIrNames[3]).toBe('Fender Twin');
  });

  it('renames a SnapTone in the DST bank', async () => {
    const { pedal, device } = await connected();
    pedal.snapToneSlots[7] = { name: 'Old Snap', flag: 0, sum: 9 };
    const result = await settle(() => device.current.renameToneSlot('snaptone', 7, 'Big Muff'));
    expect(result.status).toBe('done');
    expect(result.message).toContain('SnapTone DST 3');
    expect(pedal.toneRenames).toEqual([{ kind: 'snaptone', slot: 7, name: 'Big Muff' }]);
    expect(pedal.snapToneSlots[7]).toEqual({ name: 'Big Muff', flag: 0, sum: 9 });
    expect(device.current.userIrNames[27]).toBe('Big Muff');
  });

  it('sends nothing when the name is already the same', async () => {
    const { pedal, device } = await connected();
    pedal.irSlots[1] = { name: 'Same', flag: 0 };
    const result = await settle(() => device.current.renameToneSlot('ir', 1, ' Same '));
    expect(result.status).toBe('done');
    expect(result.message).toContain('already called "Same"');
    expect(pedal.toneRenames).toEqual([]);
  });

  it('refuses an empty slot and an empty name without sending', async () => {
    const { pedal, device } = await connected();
    pedal.irSlots[2] = { name: 'Filled', flag: 0 };
    const empty = await settle(() => device.current.renameToneSlot('ir', 0, 'Name'));
    expect(empty.status).toBe('failed');
    expect(empty.message).toContain('is empty');
    const blank = await settle(() => device.current.renameToneSlot('ir', 2, '   '));
    expect(blank.status).toBe('failed');
    expect(blank.message).toContain('name is empty');
    const range = await settle(() => device.current.renameToneSlot('snaptone', 10, 'x'));
    expect(range.status).toBe('failed');
    expect(pedal.toneRenames).toEqual([]);
  });

  it('says it failed when the pedal ignores the rename', async () => {
    const { pedal, device } = await connected({ ignoreRenames: true });
    pedal.irSlots[3] = { name: 'Old Cab', flag: 0 };
    const result = await settle(() => device.current.renameToneSlot('ir', 3, 'New Cab'));
    expect(result.status).toBe('failed');
    expect(result.message).toContain('still reads "Old Cab"');
    expect(result.nameNow).toBe('Old Cab');
    expect(device.current.userIrNames[3]).toBe('Old Cab');
  });

  it('is honest when the pedal does not answer the read afterwards', async () => {
    const { pedal, device } = await connected({ silentReadsAfterRename: true });
    pedal.irSlots[3] = { name: 'Old Cab', flag: 0 };
    const result = await settle(() => device.current.renameToneSlot('ir', 3, 'New Cab'));
    expect(result.status).toBe('done-unchecked');
    expect(result.message).toContain('could not be confirmed');
    expect(result.nameNow).toBeNull();
    expect(result.sumChanged).toBeNull();
    expect(pedal.toneRenames).toHaveLength(1);
    expect(device.current.userIrNames[3]).toBe('New Cab');
  });

  it('reports the name the pedal stored when it differs', async () => {
    const { pedal, device } = await connected({ renameStoresAs: (n) => n.toUpperCase() });
    pedal.snapToneSlots[1] = { name: 'Old', flag: 0, sum: 1 };
    const result = await settle(() => device.current.renameToneSlot('snaptone', 1, 'New Tone'));
    expect(result.status).toBe('failed');
    expect(result.message).toContain('reads "NEW TONE" instead of "New Tone"');
    expect(result.nameNow).toBe('NEW TONE');
    expect(device.current.userIrNames[21]).toBe('NEW TONE');
  });

  it('warns when the name changed but the slot data check changed too', async () => {
    const { pedal, device } = await connected({ renameChangesSum: true });
    pedal.irSlots[3] = { name: 'Old Cab', flag: 0 };
    const result = await settle(() => device.current.renameToneSlot('ir', 3, 'Moved'));
    expect(result.nameNow).toBe('Moved');
    expect(result.sumChanged).toBe(true);
    expect(result.status).toBe('done-unchecked');
    expect(result.message).toContain("data check for the slot also changed");
  });

  it('is refused while a read runs, while disconnected, and while a patch is written', async () => {
    const { pedal, device } = await connected();
    pedal.irSlots[3] = { name: 'Old Cab', flag: 0 };
    const [read, rename] = await settle(() => Promise.allSettled([
      device.current.readUserIrSlots(),
      device.current.renameToneSlot('ir', 3, 'Busy'),
    ]));
    expect(read.status).toBe('fulfilled');
    expect(rename.status === 'fulfilled' && rename.value.status).toBe('failed');
    expect(rename.status === 'fulfilled' && rename.value.message).toContain('nothing was sent');
    expect(pedal.toneRenames).toEqual([]);

    const [write, during] = await settle(() => Promise.allSettled([
      device.current.pushPreset(createDefaultPreset(), 40),
      device.current.renameToneSlot('ir', 3, 'During Write'),
    ]));
    void write;
    expect(during.status === 'fulfilled' && during.value.status).toBe('failed');
    expect(pedal.toneRenames).toEqual([]);

    act(() => device.current.disconnect());
    const gone = await settle(() => device.current.renameToneSlot('ir', 3, 'Gone'));
    expect(gone.status).toBe('failed');
    expect(gone.message).toContain('not connected');
  });
});
