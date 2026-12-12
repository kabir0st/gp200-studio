import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
