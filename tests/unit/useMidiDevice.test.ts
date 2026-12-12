import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SysExCodec } from '@/core/SysExCodec';
import { useMidiDevice } from '@/hooks/useMidiDevice';
import { FakePedal, type FakePedalOptions } from '../support/fakePedal';

beforeEach(() => {
  localStorage.clear(); // the slot-name cache would otherwise hide a failed read
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'requestMIDIAccess');
});

/** Run `action` to completion under fake timers; rethrows what it throws. */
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

async function connectedTo(options?: FakePedalOptions) {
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

describe('useMidiDevice: reading names (#9)', () => {
  it('reads every one of the 256 names', async () => {
    const { device } = await connectedTo();
    await settle(() => device.current.loadPresetNames());
    expect(device.current.presetNames).toEqual(
      Array.from({ length: 256 }, (_, slot) => `Patch ${slot}`),
    );
  });

  it('leaves a slot that never answers blank, and still reads the rest', async () => {
    const { pedal, device } = await connectedTo();
    pedal.deadSlots.add(100);
    await settle(() => device.current.loadPresetNames());
    expect(device.current.presetNames[100]).toBeNull();
    expect(device.current.presetNames[99]).toBe('Patch 99');
    expect(device.current.presetNames[101]).toBe('Patch 101');
  });

  it('pulls the slot that was asked for, even mid-scan', async () => {
    const { device } = await connectedTo();
    let scan: Promise<void> | undefined;
    act(() => { scan = device.current.loadPresetNames(); });
    const pulled = await settle(() => device.current.pullPreset(42));
    expect(pulled.patchName).toBe('Patch 42');
    await settle(() => scan!);
  });
});

describe('useMidiDevice: saving (#9)', () => {
  const volumeOf = (pedal: FakePedal, slot: number) => pedal.stored(slot).patchVolume;

  it('stores the edit buffer under the given name', async () => {
    const { pedal, device } = await connectedTo();
    act(() => device.current.sendPatchVolume(77));
    await settle(() => device.current.saveToSlot('Saved', 0));
    expect(pedal.saves).toEqual([{ slot: 0, name: 'Saved', accepted: true }]);
    expect(pedal.nameOf(0)).toBe('Saved');
    expect(volumeOf(pedal, 0)).toBe(77);
    expect(device.current.presetNames[0]).toBe('Saved');
  });

  it('reports a save the pedal ignored, and shows the name it really has', async () => {
    const { pedal, device } = await connectedTo();
    vi.spyOn(SysExCodec, 'buildSaveCommit').mockReturnValue(new Uint8Array([0xF0, 0xF7]));
    await expect(settle(() => device.current.saveToSlot('Saved', 0))).rejects.toThrow(/Patch 0/);
    expect(device.current.presetNames[0]).toBe('Patch 0');
    expect(pedal.saves).toEqual([]);
  });

  it('accepts a name longer than the pedal can hold, or with odd characters', async () => {
    const { pedal, device } = await connectedTo();
    await settle(() => device.current.saveToSlot('A name of twenty-two c', 0));
    expect(pedal.nameOf(0)).toBe('A name of twenty');
    await settle(() => device.current.saveToSlot(' Caf\u00e9 ', 0));
  });

  it('renames another slot and goes back to the one that was active', async () => {
    const { pedal, device } = await connectedTo();
    await settle(() => device.current.renameSlot(9, 'Renamed'));
    expect(pedal.nameOf(9)).toBe('Renamed');
    expect(pedal.current).toBe(0);
    expect(device.current.currentSlot).toBe(0);
    expect(pedal.nameOf(0)).toBe('Patch 0');
  });

  it('does not report its own slot hops as the player changing patch', async () => {
    const { device } = await connectedTo();
    const onChange = vi.fn();
    device.current.setOnDeviceChange(onChange);
    await settle(() => device.current.renameSlot(9, 'Renamed'));
    await settle(() => device.current.bulkApply([3, 4], { volume: 60 }));
    await settle(() => vi.advanceTimersByTimeAsync(500).then(() => undefined));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('bulk apply keeps every name, even ones that were never loaded', async () => {
    const { pedal, device } = await connectedTo();
    expect(device.current.presetNames[5]).toBeNull();
    const result = await settle(() => device.current.bulkApply([0, 4, 5, 200], { volume: 60 }));
    expect(result).toEqual({ done: 4, cancelled: false, failed: [] });
    for (const slot of [0, 4, 5, 200]) {
      expect(pedal.nameOf(slot)).toBe(`Patch ${slot}`);
      expect(volumeOf(pedal, slot)).toBe(60);
    }
    expect(volumeOf(pedal, 6)).not.toBe(60);
    expect(device.current.currentSlot).toBe(0);
  });

  it('bulk apply does not save unsaved edits of the active slot', async () => {
    const { pedal, device } = await connectedTo();
    const before = volumeOf(pedal, 0);
    act(() => device.current.sendPatchVolume(13));
    await settle(() => device.current.bulkApply([0], {
      ctrlAssignments: [{ ctrlIndex: 0, blockMask: 5, state: 1 }],
    }));
    expect(volumeOf(pedal, 0)).toBe(before);
    expect(pedal.stored(0).ctrlAssignments?.[0].blockMask).toBe(5);
  });

  it('bulk apply leaves a slot it cannot read alone, and carries on', async () => {
    const { pedal, device } = await connectedTo();
    const before = volumeOf(pedal, 4);
    pedal.deadSlots.add(4);
    const result = await settle(() => device.current.bulkApply([3, 4, 5], { volume: 60 }));
    expect(result).toEqual({ done: 2, cancelled: false, failed: [4] });
    expect(volumeOf(pedal, 4)).toBe(before);
    expect(pedal.nameOf(4)).toBe('Patch 4');
    expect(volumeOf(pedal, 5)).toBe(60);
  });
});
