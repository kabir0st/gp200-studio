import { useCallback, useRef, useState } from 'react';
import { backupFilename, type SlotWrite } from '@/core/patchBackup';
import { planCycles } from '@/core/slotOrder';
import type { GP200Preset } from '@/core/types';
import {
  isAlreadyStored,
  readSlots,
  slotLabels,
  writeCycles,
  writeSlots as writeSlotsTo,
  type SlotBatchDevice,
  type SlotBatchOptions,
  type SlotBatchProgress,
  type SlotFailure,
  type SlotMoveOutcome,
  type SlotReadResult,
  type SlotWriteOutcome,
} from '@/core/slotBatch';
import { createZip } from '@/core/zipStore';
import { downloadBlob } from '@/lib/download';

export interface UseSlotBatchReturn {
  /** null when nothing is running. */
  progress: SlotBatchProgress | null;
  /** Stop after the slot being worked on. */
  cancel: () => void;
  /** Download slots as a ZIP. A cancel downloads what was read until then. */
  exportSlots: (slots: number[]) => Promise<{ saved: number; failed: SlotFailure[] }>;
  /** Download slots as a backup ZIP. Resolves to false if cancelled, and rejects
   *  unless every slot is in it. */
  backUp: (slots: number[]) => Promise<boolean>;
  /** Write patches, skipping slots that already hold theirs. With `backup`, what
   *  is about to be replaced is downloaded first, and nothing is written unless
   *  all of it could be read. */
  writeSlots: (writes: SlotWrite[], backup: boolean) => Promise<SlotWriteOutcome>;
  /** Rearrange patches: `order[i]` is the slot whose patch should end up in slot
   *  i. Everything moved is read first, and nothing is written unless all of it
   *  could be. With `backup`, those slots are downloaded before the first write.
   *  A cancel takes effect between groups of patches, never inside one. `heldPreset`
   *  is the one patch that may exist only in memory after a failure. */
  moveSlots: (
    order: readonly number[],
    backup: boolean,
  ) => Promise<SlotMoveOutcome & { heldPreset: GP200Preset | null }>;
}

function assertAllRead({ failed }: SlotReadResult) {
  if (failed.length === 0) return;
  throw new Error(`couldn't back up ${slotLabels(failed.map(({ slot }) => slot))}`);
}

function assertAllReadForMove({ failed }: SlotReadResult) {
  if (failed.length === 0) return;
  throw new Error(`couldn't read ${slotLabels(failed.map(({ slot }) => slot))}, so nothing was moved`);
}

/** Runs of reads and writes over many slots, one run at a time. */
export function useSlotBatch(device: SlotBatchDevice): UseSlotBatchReturn {
  const [progress, setProgress] = useState<SlotBatchProgress | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const { readPatch, pushPreset } = device;

  const cancel = useCallback(() => abortRef.current?.abort(), []);

  const run = useCallback(async <T,>(
    action: (options: SlotBatchOptions) => Promise<T>,
  ): Promise<T> => {
    if (abortRef.current) throw new Error('another transfer is still running');
    const abort = new AbortController();
    abortRef.current = abort;
    try {
      return await action({ signal: abort.signal, onProgress: setProgress });
    } finally {
      abortRef.current = null;
      setProgress(null);
    }
  }, []);

  const exportSlots = useCallback((slots: number[]) => run(async (options) => {
    const { files, failed } = await readSlots(slots, { readPatch }, options);
    if (files.size > 0) downloadBlob(createZip([...files.values()]), 'gp200-patches.zip');
    return { saved: files.size, failed };
  }), [run, readPatch]);

  const backUp = useCallback((slots: number[]) => run(async (options) => {
    const read = await readSlots(slots, { readPatch }, options);
    if (options.signal.aborted) return false;
    assertAllRead(read);
    downloadBlob(createZip([...read.files.values()]), backupFilename(new Date()));
    return true;
  }), [run, readPatch]);

  const writeSlots = useCallback((writes: SlotWrite[], backup: boolean) => run(async (options) => {
    // Read even without a backup. It takes a fraction of the time of a write,
    // and restoring a full backup usually changes only a few patches.
    const read = await readSlots(writes.map(({ slot }) => slot), { readPatch }, options);
    const outcome: SlotWriteOutcome = {
      written: [], failed: [], skipped: [], unchanged: [], backupName: null,
    };
    if (options.signal.aborted) {
      return { ...outcome, skipped: writes.map(({ slot }) => slot) };
    }
    if (backup) assertAllRead(read);

    const pending = writes.filter(({ slot, preset }) => {
      const stored = read.files.get(slot);
      if (!stored || !isAlreadyStored(preset, stored.data)) return true;
      outcome.unchanged.push(slot);
      return false;
    });
    if (backup && pending.length > 0) {
      outcome.backupName = backupFilename(new Date());
      downloadBlob(
        createZip(pending.map(({ slot }) => read.files.get(slot)!)),
        outcome.backupName,
      );
    }
    return { ...outcome, ...await writeSlotsTo(pending, { pushPreset }, options) };
  }), [run, readPatch, pushPreset]);

  const moveSlots = useCallback((order: readonly number[], backup: boolean) => run(async (options) => {
    const cycles = planCycles(order);
    const slots = cycles.flat();
    const read = await readSlots(slots, { readPatch }, options);
    const outcome: SlotMoveOutcome & { heldPreset: GP200Preset | null } = {
      written: [], failed: [], skipped: [], held: null,
      unchanged: [], backupName: null, heldName: null, heldPreset: null,
    };
    if (options.signal.aborted) return { ...outcome, skipped: slots };
    assertAllReadForMove(read);

    if (backup && slots.length > 0) {
      outcome.backupName = backupFilename(new Date());
      downloadBlob(
        createZip([...slots].sort((a, b) => a - b).map((slot) => read.files.get(slot)!)),
        outcome.backupName,
      );
    }
    const writes = cycles.map((cycle) => cycle.flatMap((slot, j) => {
      const source = cycle[(j + 1) % cycle.length];
      const preset = read.presets.get(source)!;
      if (isAlreadyStored(preset, read.files.get(slot)!.data)) {
        outcome.unchanged.push(slot);
        return [];
      }
      return [{ slot, preset }];
    })).filter((cycle) => cycle.length > 0);

    const result = await writeCycles(writes, { pushPreset }, options);
    const heldPreset = result.held === null ? null : read.presets.get(result.held)!;
    return { ...outcome, ...result, heldPreset, heldName: heldPreset?.patchName ?? null };
  }), [run, readPatch, pushPreset]);

  return { progress, cancel, exportSlots, backUp, writeSlots, moveSlots };
}
