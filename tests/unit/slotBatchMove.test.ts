import { describe, expect, it, vi } from 'vitest';
import { createDefaultPreset } from '@/core/defaultPreset';
import { describeMoveOutcome, writeCycles, type SlotMoveOutcome } from '@/core/slotBatch';

const write = (slot: number) => ({ slot, preset: { ...createDefaultPreset(), patchName: `P${slot}` } });
const progress = () => ({ onProgress: vi.fn() });

describe('writeCycles', () => {
  it('writes every cycle in order and reports progress over all writes', async () => {
    const pushed: number[] = [];
    const options = { signal: new AbortController().signal, ...progress() };
    const result = await writeCycles(
      [[write(1), write(2), write(3)], [write(7), write(8)]],
      { pushPreset: async (preset, slot) => { pushed.push(slot); return preset; } },
      options,
    );
    expect(pushed).toEqual([1, 2, 3, 7, 8]);
    expect(result).toEqual({ written: [1, 2, 3, 7, 8], failed: [], skipped: [], held: null });
    expect(options.onProgress).toHaveBeenLastCalledWith({ phase: 'Writing', done: 4, total: 5, slot: 8 });
  });

  it('finishes the cycle it is in when cancelled, and skips the rest', async () => {
    const abort = new AbortController();
    const pushed: number[] = [];
    const result = await writeCycles(
      [[write(1), write(2), write(3)], [write(7), write(8)]],
      {
        pushPreset: async (preset, slot) => {
          pushed.push(slot);
          if (slot === 1) abort.abort();
          return preset;
        },
      },
      { signal: abort.signal, ...progress() },
    );
    expect(pushed).toEqual([1, 2, 3]);
    expect(result).toEqual({ written: [1, 2, 3], failed: [], skipped: [7, 8], held: null });
  });

  it('stops at the first failure and names the patch that is only in memory', async () => {
    const result = await writeCycles(
      [[write(1), write(2), write(3)], [write(7), write(8)]],
      {
        pushPreset: async (preset, slot) => {
          if (slot === 2) throw new Error('did not land');
          return preset;
        },
      },
      { signal: new AbortController().signal, ...progress() },
    );
    expect(result.written).toEqual([1]);
    expect(result.failed).toEqual([{ slot: 2, reason: 'did not land' }]);
    expect(result.skipped).toEqual([3, 7, 8]);
    expect(result.held).toBe(1);
  });
});

describe('describeMoveOutcome', () => {
  const base: SlotMoveOutcome = {
    written: [1, 2], failed: [], skipped: [], held: null, unchanged: [], backupName: null, heldName: null,
  };

  it('says a complete move in a line', () => {
    expect(describeMoveOutcome({ ...base, unchanged: [5], backupName: 'b.zip' })).toEqual({
      complete: true,
      message: '2 patches moved. 1 patch already in place. The old contents are in b.zip.',
    });
  });

  it('says what failed, where it stopped, and where the lost patch is', () => {
    const { complete, message } = describeMoveOutcome({
      ...base,
      written: [1],
      failed: [{ slot: 2, reason: 'no answer' }],
      skipped: [3],
      held: 1,
      heldName: 'Clean',
    });
    expect(complete).toBe(false);
    expect(message).toBe(
      '1 of 3 patches moved. 1C failed: no answer. Stopped before 1D. '
      + '“Clean” from 1B is on the clipboard: paste it to get it back.',
    );
  });
});
