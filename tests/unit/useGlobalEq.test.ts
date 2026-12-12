import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultPreset } from '@/core/defaultPreset';
import { diffGlobalEq } from '@/core/globalEq';
import { clearSavedEqBefore, loadSavedEqBefore } from '@/hooks/useGlobalEq';
import { useMidiDevice } from '@/hooks/useMidiDevice';
import { FakePedal, seedGlobalEq } from '../support/fakePedal';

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

/** Let time pass, as the page would while nobody touches anything. */
async function pass(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

async function connected(setup?: (pedal: FakePedal) => void) {
  const pedal = new FakePedal();
  setup?.(pedal);
  Object.defineProperty(navigator, 'requestMIDIAccess', {
    configurable: true,
    value: async () => pedal.access(),
  });
  const { result } = renderHook(() => useMidiDevice());
  await settle(() => result.current.connect());
  expect(result.current.status).toBe('connected');
  return { pedal, device: result };
}

type Device = Awaited<ReturnType<typeof connected>>['device'];
const eq = (device: Device) => device.current.globalEq;

describe('read', () => {
  it('has the Global EQ from the connect-time dump and does not write anything', async () => {
    const { pedal, device } = await connected();
    expect(eq(device).state?.values).toEqual(seedGlobalEq());
    expect(eq(device).state?.masterOn).toBe(true);
    expect(eq(device).before?.values).toEqual(seedGlobalEq());
    expect(eq(device).pending).toBe(false);
    expect(eq(device).canRestore).toBe(false);
    expect(pedal.globalEqWrites).toEqual([]);
    expect(pedal.globalEqMasterWrites).toEqual([]);
  });

  it('reads a fresh dump on request and sees what changed on the pedal', async () => {
    const { pedal, device } = await connected();
    pedal.globalEq[10] = 3;
    pedal.globalEqMaster = false;
    const requests = pedal.stateDumpRequests;
    await settle(() => eq(device).read());
    expect(pedal.stateDumpRequests).toBe(requests + 1);
    expect(eq(device).state?.values[10]).toBeCloseTo(3);
    expect(eq(device).state?.masterOn).toBe(false);
    expect(eq(device).status).toBe('idle');
    expect(eq(device).message).toBe('Read from the pedal.');
    // "before" stays what it was at connect, so restore has something to go back to.
    expect(eq(device).before?.values[10]).toBe(0);
    expect(eq(device).canRestore).toBe(true);
    expect(pedal.globalEqWrites).toEqual([]);
  });

  it('says so when the pedal does not answer, and keeps what it had', async () => {
    const { pedal, device } = await connected();
    pedal.answerStateDumps = pedal.stateDumpRequests;
    await settle(() => eq(device).read());
    expect(eq(device).status).toBe('error');
    expect(eq(device).message).toMatch(/didn't answer/);
    expect(eq(device).state?.values).toEqual(seedGlobalEq());
    expect(pedal.stateDumpRequests).toBeGreaterThanOrEqual(3); // one try plus one retry
  });

  it('is empty before connecting and after disconnecting', async () => {
    const { device } = await connected();
    act(() => device.current.disconnect());
    expect(eq(device).state).toBeNull();
    expect(eq(device).before).toBeNull();
    expect(eq(device).status).toBe('idle');
    expect(eq(device).pending).toBe(false);
  });

  it('keeps a copy of the first values for a reload, and can forget it', async () => {
    await connected();
    const saved = loadSavedEqBefore();
    expect(saved?.values).toEqual(seedGlobalEq());
    expect(saved?.masterOn).toBe(true);
    clearSavedEqBefore();
    expect(loadSavedEqBefore()).toBeNull();
  });
});

describe('setValue', () => {
  it('sends nothing when the same value is set twice in a row (a range input can report a key press twice)', async () => {
    const { pedal, device } = await connected();
    act(() => { eq(device).setValue(10, 3.5); eq(device).setValue(10, 3.5); });
    await pass(1500);
    expect(pedal.globalEqWrites).toHaveLength(1);
  });

  it('reaches the pedal and is confirmed by a read-back', async () => {
    const { pedal, device } = await connected();
    act(() => eq(device).setValue(10, 3.5));
    expect(eq(device).state?.values[10]).toBe(3.5); // at once, before the pedal answers
    expect(eq(device).pending).toBe(true);
    expect(eq(device).status).toBe('writing');
    await pass(1500);
    expect(pedal.globalEqWrites).toEqual([{ index: 10, value: 3.5, applied: true }]);
    expect(pedal.globalEq[10]).toBe(3.5);
    expect(eq(device).status).toBe('confirmed');
    expect(eq(device).message).toBe('The pedal now holds your change.');
    expect(eq(device).pending).toBe(false);
    expect(eq(device).canRestore).toBe(true);
    expect(eq(device).before?.values[10]).toBe(0);
  });

  it('clamps, rounds to a float32, and ignores floats the app does not edit', async () => {
    const { pedal, device } = await connected();
    act(() => eq(device).setValue(10, 99));
    act(() => eq(device).setValue(3, 5));
    act(() => eq(device).setValue(40, 5));
    act(() => eq(device).setValue(9, Number.NaN));
    await pass(1500);
    expect(pedal.globalEqWrites.map((w) => [w.index, w.value])).toEqual([[10, 20]]);
    expect(pedal.globalEq[3]).toBe(1);
    expect(eq(device).status).toBe('confirmed');
  });

  it('sends few writes for a drag, and the last value wins', async () => {
    const { pedal, device } = await connected();
    for (let v = 1; v <= 40; v++) {
      act(() => eq(device).setValue(10, v / 4));
      await pass(10);
    }
    await pass(1500);
    const writes = pedal.globalEqWrites.filter((w) => w.index === 10);
    expect(writes.length).toBeGreaterThan(1);
    expect(writes.length).toBeLessThanOrEqual(10); // 40 moves over 400 ms, one write per ~60 ms
    expect(writes[writes.length - 1].value).toBe(10);
    expect(pedal.globalEq[10]).toBe(10);
    expect(eq(device).state?.values[10]).toBe(10);
    expect(eq(device).status).toBe('confirmed');
  });

  it('reads back once after a drag, not after every move', async () => {
    const { pedal, device } = await connected();
    const requests = pedal.stateDumpRequests;
    for (let v = 1; v <= 10; v++) {
      act(() => eq(device).setValue(14, v));
      await pass(100);
    }
    await pass(1500);
    expect(pedal.stateDumpRequests).toBe(requests + 1);
  });

  it('says which value the pedal did not keep when a write is lost', async () => {
    const { pedal, device } = await connected((p) => p.dropGlobalEqWrites.add(1));
    act(() => eq(device).setValue(10, 5));
    await pass(1500);
    expect(eq(device).status).toBe('differs');
    expect(eq(device).message).toContain('Band 1 gain');
    expect(eq(device).state?.values[10]).toBe(0); // what the pedal really holds
    expect(eq(device).pending).toBe(false);
    expect(pedal.globalEqWrites[0].applied).toBe(false);
  });

  it('names a value the pedal stored differently', async () => {
    const { pedal, device } = await connected((p) => p.garbleGlobalEqWrites.set(1, 7));
    act(() => eq(device).setValue(GLOBAL_LEVEL, 80));
    await pass(1500);
    expect(eq(device).status).toBe('differs');
    expect(eq(device).message).toContain('Level');
    expect(eq(device).state?.values[GLOBAL_LEVEL]).toBe(7);
    expect(pedal.globalEq[GLOBAL_LEVEL]).toBe(7);
  });

  it('says the change cannot be confirmed when the pedal does not answer the read-back', async () => {
    const { pedal, device } = await connected();
    pedal.answerStateDumps = pedal.stateDumpRequests;
    act(() => eq(device).setValue(10, 5));
    await pass(8000);
    expect(pedal.globalEq[10]).toBe(5);
    expect(eq(device).status).toBe('error');
    expect(eq(device).message).toMatch(/can't be confirmed/);
    expect(eq(device).pending).toBe(true);
  });

  it('is refused while a patch is being written, and nothing is sent', async () => {
    const { pedal, device } = await connected();
    let writing: Promise<unknown> = Promise.resolve();
    await act(async () => {
      writing = device.current.pushPreset(createDefaultPreset(), 5).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(50);
    });
    act(() => eq(device).setValue(10, 5));
    expect(eq(device).status).toBe('error');
    expect(eq(device).message).toMatch(/patch is being written/);
    expect(eq(device).state?.values[10]).toBe(0);
    expect(pedal.globalEqWrites).toEqual([]);
    await settle(() => writing);
  });

  it('is refused when the pedal is not connected', async () => {
    const { device } = await connected();
    act(() => device.current.disconnect());
    act(() => eq(device).setValue(10, 5));
    expect(eq(device).state).toBeNull();
  });
});

describe('setMaster', () => {
  it('turns the Global EQ off and on and confirms it', async () => {
    const { pedal, device } = await connected();
    act(() => eq(device).setMaster(false));
    expect(eq(device).state?.masterOn).toBe(false);
    await pass(1500);
    expect(pedal.globalEqMasterWrites).toEqual([{ on: false, applied: true }]);
    expect(pedal.globalEqMaster).toBe(false);
    expect(eq(device).status).toBe('confirmed');
    act(() => eq(device).setMaster(true));
    await pass(1500);
    expect(pedal.globalEqMaster).toBe(true);
    expect(eq(device).state?.masterOn).toBe(true);
    expect(eq(device).status).toBe('confirmed');
    expect(pedal.globalEqWrites).toEqual([]);
  });

  it('names the master when the pedal ignores it', async () => {
    const { pedal, device } = await connected();
    pedal.dropGlobalEqMaster = true;
    act(() => eq(device).setMaster(false));
    await pass(1500);
    expect(eq(device).status).toBe('differs');
    expect(eq(device).message).toContain('Master on/off');
    expect(eq(device).state?.masterOn).toBe(true);
  });
});

describe('restore', () => {
  it('brings every changed value and the master back, then confirms', async () => {
    const { pedal, device } = await connected();
    act(() => { eq(device).setValue(10, 6); eq(device).setValue(8, 250); eq(device).setValue(GLOBAL_LEVEL, 70); eq(device).setMaster(false); });
    await pass(2000);
    expect(eq(device).canRestore).toBe(true);
    const sent = pedal.globalEqWrites.length;
    await settle(() => eq(device).restore());
    expect(pedal.globalEq).toEqual(seedGlobalEq());
    expect(pedal.globalEqMaster).toBe(true);
    expect(pedal.globalEqWrites.length - sent).toBe(3);
    expect(pedal.globalEqWrites.slice(sent).every((w) => w.applied)).toBe(true);
    expect(eq(device).status).toBe('confirmed');
    expect(eq(device).canRestore).toBe(false);
    expect(diffGlobalEq(eq(device).state!, eq(device).before!)).toEqual([]);
  });

  it('after a change made on the pedal itself, writes only that value back', async () => {
    const { pedal, device } = await connected();
    pedal.setGlobalEqOnPedal(16, 2500);
    await pass(50);
    expect(eq(device).state?.values[16]).toBe(2500); // applied to the screen, nothing written
    expect(pedal.globalEqWrites).toEqual([]);
    expect(eq(device).canRestore).toBe(true);
    await settle(() => eq(device).restore());
    expect(pedal.globalEqWrites.map((w) => [w.index, w.value])).toEqual([[16, 1000]]);
    expect(pedal.globalEq).toEqual(seedGlobalEq());
    expect(eq(device).status).toBe('confirmed');
  });

  it('restores a change the app was never told about, by reading first', async () => {
    const { pedal, device } = await connected();
    pedal.globalEq[22] = -6; // no frame was sent for this one
    await settle(() => eq(device).restore());
    expect(pedal.globalEq[22]).toBe(0);
    expect(eq(device).status).toBe('confirmed');
  });

  it('writes nothing when nothing differs', async () => {
    const { pedal, device } = await connected();
    await settle(() => eq(device).restore());
    expect(pedal.globalEqWrites).toEqual([]);
    expect(eq(device).status).toBe('confirmed');
  });
});

describe('Global EQ frames and effect changes', () => {
  it('are not taken for an effect change, whether an echo or from the pedal', async () => {
    const { pedal, device } = await connected();
    const onEffect = vi.fn(() => true);
    const onParam = vi.fn();
    device.current.setOnDeviceEffectChange(onEffect);
    device.current.setOnDeviceParamChange(onParam);
    act(() => eq(device).setValue(10, 5));
    await pass(1500);
    pedal.setGlobalEqOnPedal(12, 800);
    await pass(100);
    expect(pedal.globalEqWrites).toHaveLength(1);
    expect(onEffect).not.toHaveBeenCalled();
    expect(onParam).not.toHaveBeenCalled();
    expect(eq(device).state?.values[12]).toBe(800);
  });
});

const GLOBAL_LEVEL = 30;
