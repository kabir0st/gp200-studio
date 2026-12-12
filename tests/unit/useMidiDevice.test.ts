import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gearOf } from '@/core/patchGear';
import { SysExCodec } from '@/core/SysExCodec';
import { createDefaultPreset } from '@/core/defaultPreset';
import { useMidiDevice } from '@/hooks/useMidiDevice';
import { FakePedal, withoutNoise, type FakePedalOptions } from '../support/fakePedal';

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

describe('useMidiDevice: gear read with the names', () => {
  /** A patch whose AMP block holds a different model than the default's. */
  const withAmp = (name: string, effectId: number) => {
    const preset = { ...createDefaultPreset(), patchName: name };
    preset.effects = preset.effects.map((fx) => (fx.slotIndex === 3 ? { ...fx, effectId } : fx));
    return preset;
  };

  it('has the gear of every slot after the name scan, as stored in the pedal', async () => {
    const odd = withAmp('Odd amp', 77);
    const { pedal, device } = await connectedTo();
    pedal.place(7, odd);
    await settle(() => device.current.loadPresetNames());
    expect(device.current.slotGear).toHaveLength(256);
    expect(device.current.slotGear.every((gear) => gear !== null)).toBe(true);
    for (const slot of [0, 7, 8, 200]) {
      expect(device.current.slotGear[slot]).toEqual(gearOf(pedal.stored(slot)));
    }
    expect(device.current.slotGear[7]?.ids[3]).not.toBe(device.current.slotGear[8]?.ids[3]);
  });

  it('follows a patch written to a slot, and keeps it in the cache for next time', async () => {
    const { device } = await connectedTo();
    await settle(() => device.current.loadPresetNames());
    await settle(() => device.current.pushPreset(withAmp('Pushed', 55), 20));
    expect(device.current.slotGear[20]?.ids[3]).toBe(55);
    const next = await connectedTo();
    expect(next.device.current.slotGear[20]?.ids[3]).toBe(55);
  });

  it('leaves the gear unknown when a patch will not parse, and still gives the name', async () => {
    const { device } = await connectedTo();
    const spy = vi.spyOn(SysExCodec, 'parseReadChunks').mockImplementation(() => {
      throw new Error('bad');
    });
    await settle(() => device.current.loadPresetNames());
    spy.mockRestore();
    expect(device.current.presetNames[50]).toBe('Patch 50');
    expect(device.current.slotGear[50]).toBeNull();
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

describe('useMidiDevice: writing a whole patch (#9)', () => {
  const patch = (name: string) => {
    const preset = { ...createDefaultPreset(), patchName: name, patchVolume: 81, patchPan: -12 };
    preset.effects = [...preset.effects].reverse();
    return preset;
  };

  it.each([1, 9, 10, 130, 255])('stores it in slot %i and nowhere else', async (slot) => {
    const { pedal, device } = await connectedTo();
    const stored = await settle(() => device.current.pushPreset(patch('Pushed'), slot));
    expect(stored.patchName).toBe('Pushed');
    expect(pedal.stored(slot).patchVolume).toBe(81);
    expect(pedal.stored(slot).effects[0].slotIndex).toBe(10);
    expect(pedal.slots.filter((_, i) => pedal.nameOf(i) === 'Pushed')).toHaveLength(1);
    expect(device.current.presetNames[slot]).toBe('Pushed');
    expect(device.current.currentSlot).toBe(slot);
    expect(pedal.saves).toEqual([]); // a save would put the old edit buffer back
  });

  it('loads what it wrote when the target is the active slot', async () => {
    const { pedal, device } = await connectedTo();
    await settle(() => device.current.pushPreset(patch('Pushed'), 0));
    expect(pedal.current).toBe(0);
    expect(SysExCodec.parsePresetFromDecoded(pedal.editBuffer).patchName).toBe('Pushed');
  });

  it('writes again when the pedal drops the first one', async () => {
    const { pedal, device } = await connectedTo({ dropUploads: 1 });
    await settle(() => device.current.pushPreset(patch('Pushed'), 20));
    expect(pedal.nameOf(20)).toBe('Pushed');
  });

  it('fails, and leaves the list showing the truth, when the pedal never takes it', async () => {
    const { pedal, device } = await connectedTo({ dropUploads: 99 });
    await expect(settle(() => device.current.pushPreset(patch('Pushed'), 20)))
      .rejects.toThrow(/different name.*after 3 tries/);
    expect(pedal.nameOf(20)).toBe('Patch 20');
    expect(device.current.presetNames[20]).toBe('Patch 20');
    expect(device.current.status).toBe('connected');
  });

  it('fails when the slot cannot be read back', async () => {
    const { pedal, device } = await connectedTo();
    pedal.deadSlots.add(20);
    await expect(settle(() => device.current.pushPreset(patch('Pushed'), 20)))
      .rejects.toThrow(/didn't answer/);
    expect(device.current.status).toBe('connected');
  });

  it('copies a patch to another slot without losing anything', async () => {
    const { pedal, device } = await connectedTo();
    pedal.slots[7][0x3E - 0x28] = 33; // send level, which the app doesn't model
    const pulled = await settle(() => device.current.pullPreset(7));
    await settle(() => device.current.pushPreset({ ...pulled, slotIndex: 160 }, 160));
    const blank = (dump: Uint8Array) => {
      const copy = withoutNoise(dump);
      for (const slotByte of [6, 12, 104]) copy[slotByte] = 0;
      return copy;
    };
    expect(blank(pedal.slots[160])).toEqual(blank(pedal.slots[7]));
  });
});
