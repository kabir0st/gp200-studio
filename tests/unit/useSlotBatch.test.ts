import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRSTEncoder } from '@/core/PRSTEncoder';
import { createDefaultPreset } from '@/core/defaultPreset';
import { planErase, planImport, planRestore } from '@/core/patchBackup';
import { describeMoveOutcome, describeOutcome } from '@/core/slotBatch';
import { useMidiDevice } from '@/hooks/useMidiDevice';
import { useSlotBatch } from '@/hooks/useSlotBatch';
import { downloadBlob } from '@/lib/download';
import { FakePedal, withoutNoise, type FakePedalOptions } from '../support/fakePedal';

vi.mock('@/lib/download', () => ({ downloadBlob: vi.fn() }));
const downloads = vi.mocked(downloadBlob);

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  downloads.mockReset();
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
  const { result } = renderHook(() => {
    const device = useMidiDevice();
    return { device, batch: useSlotBatch(device) };
  });
  await settle(() => result.current.device.connect());
  return { pedal, hook: result };
}

const prst = (patchName: string) => ({
  name: patchName,
  data: new Uint8Array(new PRSTEncoder().encode({ ...createDefaultPreset(), patchName })),
});
const imported = (startSlot: number, ...names: string[]) => (
  planImport(names.map(prst), startSlot).writes
);
/** The ZIP handed to the browser in the nth download. */
const zipOf = (call: number) => new Uint8Array(downloads.mock.calls[call][0]);

describe('useSlotBatch', () => {
  it('gives back every byte when the automatic backup is restored', async () => {
    const { pedal, hook } = await connectedTo();
    // The pedal keeps a second copy of the slot number, which a factory-fresh
    // FakePedal lacks.
    pedal.slots.forEach((dump, slot) => { dump[104] = slot; });
    // A Quick Access knob. The app doesn't model these, so they have to survive
    // as bytes.
    pedal.slots[9][0x448 - 0x28 + 4] = 7;
    const before = pedal.slots.map((dump) => dump.slice());

    const outcome = await settle(() => hook.current.batch.writeSlots(
      imported(8, 'One', 'Two', 'Three'), true,
    ));
    expect(outcome.written).toEqual([8, 9, 10]);
    expect([8, 9, 10, 11].map((slot) => pedal.nameOf(slot)))
      .toEqual(['One', 'Three', 'Two', 'Patch 11']);
    expect(downloads).toHaveBeenCalledOnce();
    expect(downloads.mock.calls[0][1]).toBe(outcome.backupName);

    const { writes, rejected } = await planRestore(zipOf(0));
    expect(rejected).toEqual([]);
    await settle(() => hook.current.batch.writeSlots(writes, false));
    expect(pedal.slots.map(withoutNoise)).toEqual(before.map(withoutNoise));
    expect(downloads).toHaveBeenCalledOnce();
  });

  it('writes only the patches that differ when a full export is restored', async () => {
    const { pedal, hook } = await connectedTo();
    const slots = Array.from({ length: 256 }, (_, slot) => slot);
    await settle(() => hook.current.batch.exportSlots(slots));
    await settle(() => hook.current.batch.writeSlots(planErase([200]).writes, false));
    expect(pedal.nameOf(200)).toBe('INIT');

    const { writes } = await planRestore(zipOf(0));
    const outcome = await settle(() => hook.current.batch.writeSlots(writes, true));
    expect(outcome.written).toEqual([200]);
    expect(outcome.unchanged).toHaveLength(255);
    expect(pedal.nameOf(200)).toBe('Patch 200');
    expect(describeOutcome(outcome).message).toMatch(/^1 patch written\. 255 patches already matched\./);

    downloads.mockClear();
    const again = await settle(() => hook.current.batch.writeSlots(writes, true));
    expect(again.written).toEqual([]);
    expect(downloads).not.toHaveBeenCalled();
    expect(describeOutcome(again)).toMatchObject({ complete: true });
  });

  it('writes nothing when a slot cannot be backed up, and stays connected', async () => {
    const { pedal, hook } = await connectedTo();
    pedal.deadSlots.add(9);
    const writes = imported(8, 'One', 'Two');
    await expect(settle(() => hook.current.batch.writeSlots(writes, true))).rejects.toThrow(/3B/);
    await expect(settle(() => hook.current.batch.backUp([8, 9]))).rejects.toThrow(/3B/);
    expect(pedal.nameOf(8)).toBe('Patch 8');
    expect(downloads).not.toHaveBeenCalled();
    expect(hook.current.device.status).toBe('connected');
    expect(hook.current.batch.progress).toBeNull();
  });

  it('says which slots failed, and gives up on a pedal that takes nothing', async () => {
    const { pedal, hook } = await connectedTo({ dropUploads: 1000 });
    const outcome = await settle(() => hook.current.batch.writeSlots(
      imported(8, 'a', 'b', 'c', 'd', 'e'), true,
    ));
    expect(outcome.failed.map(({ slot }) => slot)).toEqual([8, 9, 10]);
    expect(outcome.skipped).toEqual([11, 12]);
    expect(pedal.nameOf(8)).toBe('Patch 8');
    const { complete, message } = describeOutcome(outcome);
    expect(complete).toBe(false);
    expect(message).toMatch(/^0 of 5 patches written\. 3A failed: .*Stopped before 3D/);
    expect(message).toContain(outcome.backupName);
  });

  it('stops between patches when cancelled', async () => {
    const { pedal, hook } = await connectedTo();
    const outcome = await settle(() => {
      const run = hook.current.batch.writeSlots(imported(8, 'a', 'b', 'c'), true);
      const poll = setInterval(() => {
        if (pedal.nameOf(8) === 'a') hook.current.batch.cancel();
      }, 10);
      return run.finally(() => clearInterval(poll));
    });
    expect(outcome.written).toEqual([8]);
    expect(outcome.skipped).toEqual([9, 10]);
    expect(pedal.nameOf(9)).toBe('Patch 9');
  });

  it('writes nothing when cancelled while reading', async () => {
    const { pedal, hook } = await connectedTo();
    const outcome = await settle(() => {
      const run = hook.current.batch.writeSlots(imported(8, 'a', 'b'), true);
      hook.current.batch.cancel();
      return run;
    });
    expect(outcome).toMatchObject({ written: [], skipped: [8, 9], backupName: null });
    expect(downloads).not.toHaveBeenCalled();
    expect(pedal.nameOf(8)).toBe('Patch 8');
  });

  it('runs one transfer at a time', async () => {
    const { hook } = await connectedTo();
    await settle(async () => {
      const first = hook.current.batch.exportSlots([0, 1]);
      await expect(hook.current.batch.backUp([2])).rejects.toThrow('still running');
      await first;
    });
  });

  it('exports what it can and names the slot it could not read', async () => {
    const { pedal, hook } = await connectedTo();
    pedal.deadSlots.add(2);
    const { saved, failed } = await settle(() => hook.current.batch.exportSlots([1, 2, 3]));
    expect(saved).toBe(2);
    expect(failed.map(({ slot }) => slot)).toEqual([2]);
    expect(hook.current.device.status).toBe('connected');
  });
});

describe('useSlotBatch.moveSlots', () => {
  /** order with the patches of the given slots shifted: slot -> patch it should hold. */
  const orderOf = (changes: Record<number, number>) => {
    const order = Array.from({ length: 256 }, (_, slot) => slot);
    for (const [slot, from] of Object.entries(changes)) order[Number(slot)] = from;
    return order;
  };
  // 20 <- 22, 22 <- 21, 21 <- 20 is a 3-cycle, written as 20, 22, 21; 30 and 31 swap.
  const MOVES = { 20: 22, 21: 20, 22: 21, 30: 31, 31: 30 };

  /** The pedal made to differ in every slot, so a mix-up cannot go unseen. */
  async function pedalWithNames() {
    const connected = await connectedTo();
    const names = Array.from({ length: 256 }, (_, slot) => `Name ${slot}`);
    await settle(() => connected.hook.current.batch.writeSlots(
      names.map((name, slot) => ({ slot, preset: { ...createDefaultPreset(), patchName: name } }))
        .filter(({ slot }) => slot >= 20 && slot <= 31),
      false,
    ));
    return connected;
  }

  it('moves patches byte for byte, and backs up the old contents first', async () => {
    const { pedal, hook } = await pedalWithNames();
    const before = pedal.slots.map((dump) => dump.slice());
    const order = orderOf(MOVES);

    const outcome = await settle(() => hook.current.batch.moveSlots(order, true));
    expect(outcome.written.sort((a, b) => a - b)).toEqual([20, 21, 22, 30, 31]);
    expect(outcome).toMatchObject({ failed: [], skipped: [], held: null, heldPreset: null });
    pedal.slots.forEach((dump, slot) => {
      // The slot number is stored inside the dump too, so blank it.
      const comparable = (bytes: Uint8Array) => {
        const copy = withoutNoise(bytes);
        copy[6] = 0;
        copy[12] = 0;
        copy[104] = 0;
        return copy;
      };
      expect(comparable(dump)).toEqual(comparable(before[order[slot]]));
    });
    expect(describeMoveOutcome(outcome).complete).toBe(true);

    expect(downloads).toHaveBeenCalledOnce();
    const { writes } = await planRestore(zipOf(0));
    expect(writes.map(({ slot }) => slot)).toEqual([20, 21, 22, 30, 31]);
    expect(writes.map(({ preset }) => preset.patchName))
      .toEqual(['Name 20', 'Name 21', 'Name 22', 'Name 30', 'Name 31']);
  });

  it('does not touch slots that already hold the patch', async () => {
    const { hook } = await connectedTo();
    await settle(() => hook.current.batch.writeSlots(planErase([4, 5]).writes, false));
    const outcome = await settle(() => hook.current.batch.moveSlots(orderOf({ 4: 5, 5: 4 }), true));
    expect(outcome).toMatchObject({ written: [], unchanged: [4, 5], held: null });
    expect(describeMoveOutcome(outcome).message).toMatch(/^Nothing to move, 2 patches already in place/);
  });

  it('finishes the group it is in when cancelled, and leaves the next one alone', async () => {
    const { pedal, hook } = await pedalWithNames();
    const outcome = await settle(() => {
      const run = hook.current.batch.moveSlots(orderOf(MOVES), false);
      const poll = setInterval(() => {
        if (pedal.nameOf(20) === 'Name 22') hook.current.batch.cancel();
      }, 10);
      return run.finally(() => clearInterval(poll));
    });
    expect(outcome.written).toEqual([20, 22, 21]);
    expect(outcome.skipped).toEqual([30, 31]);
    expect(outcome.held).toBeNull();
    const names = [20, 21, 22, 30, 31].map((slot) => pedal.nameOf(slot));
    expect(names).toEqual(['Name 22', 'Name 20', 'Name 21', 'Name 30', 'Name 31']);
    // every original patch is still there exactly once
    expect([...names].sort()).toEqual(['Name 20', 'Name 21', 'Name 22', 'Name 30', 'Name 31'].sort());
  });

  it('stops at a write that does not land and hands back the patch held in memory', async () => {
    const { pedal, hook } = await pedalWithNames();
    pedal.failUploadsTo.add(22);
    const outcome = await settle(() => hook.current.batch.moveSlots(orderOf(MOVES), false));
    expect(outcome.written).toEqual([20]);
    expect(outcome.failed.map(({ slot }) => slot)).toEqual([22]);
    expect(outcome.skipped).toEqual([21, 30, 31]);
    expect(outcome.held).toBe(20);
    expect(outcome.heldName).toBe('Name 20');
    expect(outcome.heldPreset?.patchName).toBe('Name 20');
    expect(pedal.nameOf(30)).toBe('Name 30');
    const { complete, message } = describeMoveOutcome(outcome);
    expect(complete).toBe(false);
    expect(message).toContain('“Name 20” from 6A is on the clipboard');
  });

  it('writes nothing when a patch cannot be read', async () => {
    const { pedal, hook } = await pedalWithNames();
    pedal.deadSlots.add(22);
    await expect(settle(() => hook.current.batch.moveSlots(orderOf(MOVES), true)))
      .rejects.toThrow(/couldn't read .*so nothing was moved/);
    expect(downloads).not.toHaveBeenCalled();
    expect(pedal.nameOf(30)).toBe('Name 30');
    expect(pedal.nameOf(20)).toBe('Name 20');
  });
});
