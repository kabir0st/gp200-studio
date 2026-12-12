import { useCallback, useRef, useState } from 'react';
import { backupFilename, type SlotWrite } from '@/core/patchBackup';
import {
  isAlreadyStored,
  readSlots,
  slotLabels,
  writeSlots as writeSlotsTo,
  type SlotBatchDevice,
  type SlotBatchOptions,
  type SlotBatchProgress,
  type SlotFailure,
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
}

function assertAllRead({ failed }: SlotReadResult) {
  if (failed.length === 0) return;
  throw new Error(`couldn't back up ${slotLabels(failed.map(({ slot }) => slot))}`);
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

  return { progress, cancel, exportSlots, backUp, writeSlots };
}
