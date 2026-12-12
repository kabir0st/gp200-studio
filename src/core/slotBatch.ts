// Reading and writing many slots in a row. No React and no MIDI here: the
// device is a narrow interface, so the order of things can be tested.

import { PRSTEncoder } from './PRSTEncoder';
import { clearUninitializedBytes } from './controlRecords';
import { SysExCodec } from './SysExCodec';
import { slotFilename, type SlotWrite } from './patchBackup';
import type { GP200Preset } from './types';
import type { ZipEntry } from './zipStore';

export interface SlotBatchDevice {
  /** Read a stored slot. Rejects when the pedal doesn't answer. */
  readPatch: (slot: number) => Promise<GP200Preset>;
  /** Write a slot and confirm it by reading it back. Rejects when it didn't take. */
  pushPreset: (preset: GP200Preset, slot: number) => Promise<GP200Preset>;
}

export interface SlotBatchProgress {
  phase: 'Reading' | 'Writing';
  done: number;
  total: number;
  /** Slot being worked on. */
  slot: number;
}

export interface SlotBatchOptions {
  signal: AbortSignal;
  onProgress: (progress: SlotBatchProgress) => void;
}

export interface SlotFailure {
  slot: number;
  reason: string;
}

export interface SlotReadResult {
  /** Each slot's patch as a file, ready for a ZIP. */
  files: Map<number, ZipEntry>;
  /** Each slot's patch as decoded. */
  presets: Map<number, GP200Preset>;
  failed: SlotFailure[];
}

export interface SlotWriteResult {
  written: number[];
  failed: SlotFailure[];
  /** Slots never tried, because of a cancel or a pedal that stopped responding. */
  skipped: number[];
}

/** Failed writes in a row before giving up. Each one takes the pedal three
 *  tries already, so going on would only keep the user waiting. */
const MAX_FAILURES_IN_A_ROW = 3;

function reasonOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Read slots as .prst files. Carries on past one that fails. */
export async function readSlots(
  slots: number[],
  device: Pick<SlotBatchDevice, 'readPatch'>,
  { signal, onProgress }: SlotBatchOptions,
): Promise<SlotReadResult> {
  const result: SlotReadResult = { files: new Map(), presets: new Map(), failed: [] };
  for (const [i, slot] of slots.entries()) {
    if (signal.aborted) break;
    onProgress({ phase: 'Reading', done: i, total: slots.length, slot });
    try {
      const patch = await device.readPatch(slot);
      result.presets.set(slot, patch);
      result.files.set(slot, {
        name: slotFilename(slot, patch.patchName),
        data: new Uint8Array(new PRSTEncoder().encode({ ...patch, slotIndex: slot })),
      });
    } catch (err) {
      console.warn(`[GP-200] reading ${SysExCodec.slotToLabel(slot)} failed`, err);
      result.failed.push({ slot, reason: reasonOf(err) });
    }
  }
  return result;
}

/** Whether writing `preset` would leave the slot that `file` was read from as it
 *  is. Compares what goes over the wire, so nothing the app doesn't model can
 *  slip through, except the bytes the pedal fills at random. */
export function isAlreadyStored(preset: GP200Preset, file: Uint8Array): boolean {
  const comparable = (bytes: Uint8Array) => {
    const copy = bytes.slice();
    clearUninitializedBytes(copy);
    return SysExCodec.buildUploadImage(copy, 0);
  };
  const wanted = comparable(new Uint8Array(new PRSTEncoder().encode(preset)));
  const stored = comparable(file);
  return wanted.length === stored.length && wanted.every((byte, i) => byte === stored[i]);
}

/** Write patches one by one. A cancel takes effect between two patches. */
export async function writeSlots(
  writes: SlotWrite[],
  device: Pick<SlotBatchDevice, 'pushPreset'>,
  { signal, onProgress }: SlotBatchOptions,
): Promise<SlotWriteResult> {
  const result: SlotWriteResult = { written: [], failed: [], skipped: [] };
  let failuresInARow = 0;
  for (const [i, { slot, preset }] of writes.entries()) {
    if (signal.aborted || failuresInARow >= MAX_FAILURES_IN_A_ROW) {
      result.skipped.push(slot);
      continue;
    }
    onProgress({ phase: 'Writing', done: i, total: writes.length, slot });
    try {
      await device.pushPreset({ ...preset, slotIndex: slot }, slot);
      result.written.push(slot);
      failuresInARow = 0;
    } catch (err) {
      result.failed.push({ slot, reason: reasonOf(err) });
      failuresInARow++;
    }
  }
  return result;
}

export interface MoveWriteResult extends SlotWriteResult {
  /** The slot whose old patch now exists only in memory, because its group of
   *  writes began but did not finish. null when nothing is in that state. */
  held: number | null;
}

/** Write groups of patches, each group in the order given. A cancel takes effect
 *  between groups, never inside one: that would leave a patch nowhere. The first
 *  failed write stops everything. */
export async function writeCycles(
  cycles: SlotWrite[][],
  device: Pick<SlotBatchDevice, 'pushPreset'>,
  { signal, onProgress }: SlotBatchOptions,
): Promise<MoveWriteResult> {
  const result: MoveWriteResult = { written: [], failed: [], skipped: [], held: null };
  const total = cycles.reduce((sum, cycle) => sum + cycle.length, 0);
  let done = 0;
  let stopped = false;
  for (const cycle of cycles) {
    if (stopped || signal.aborted) {
      result.skipped.push(...cycle.map(({ slot }) => slot));
      continue;
    }
    for (const { slot, preset } of cycle) {
      if (stopped) {
        result.skipped.push(slot);
        continue;
      }
      onProgress({ phase: 'Writing', done, total, slot });
      try {
        await device.pushPreset({ ...preset, slotIndex: slot }, slot);
        result.written.push(slot);
        done++;
      } catch (err) {
        result.failed.push({ slot, reason: reasonOf(err) });
        result.held = cycle[0].slot;
        stopped = true;
      }
    }
  }
  return result;
}

/** What a whole write run did: see useSlotBatch. */
export interface SlotWriteOutcome extends SlotWriteResult {
  /** Slots left alone because they already held the patch. */
  unchanged: number[];
  /** File name of the backup that was downloaded first, if any. */
  backupName: string | null;
}

export function slotLabels(slots: number[]): string {
  return slots.map((slot) => SysExCodec.slotToLabel(slot)).join(', ');
}

function patchCount(count: number): string {
  return count === 1 ? '1 patch' : `${count} patches`;
}

/** The outcome in words, and whether everything asked for is on the pedal. */
export function describeOutcome(outcome: SlotWriteOutcome): { complete: boolean; message: string } {
  const { written, failed, skipped, unchanged, backupName } = outcome;
  const complete = failed.length === 0 && skipped.length === 0;
  const total = written.length + failed.length + skipped.length;
  const parts: string[] = [];
  if (total === 0) {
    parts.push(`Nothing to write, ${patchCount(unchanged.length)} already matched`);
  } else if (complete) {
    parts.push(`${patchCount(written.length)} written`);
  } else {
    parts.push(`${written.length} of ${patchCount(total)} written`);
  }
  if (total > 0 && unchanged.length > 0) {
    parts.push(`${patchCount(unchanged.length)} already matched`);
  }
  for (const { slot, reason } of failed) {
    parts.push(`${SysExCodec.slotToLabel(slot)} failed: ${reason}`);
  }
  if (skipped.length > 0) parts.push(`Stopped before ${SysExCodec.slotToLabel(skipped[0])}`);
  if (backupName) parts.push(`The old contents are in ${backupName}`);
  return { complete, message: `${parts.join('. ')}.` };
}

/** What a whole move did: see useSlotBatch. */
export interface SlotMoveOutcome extends MoveWriteResult {
  unchanged: number[];
  backupName: string | null;
  /** Name of the patch that was in `held`, for the message. */
  heldName: string | null;
}

/** The outcome of a move in words, and whether every patch got where it should. */
export function describeMoveOutcome(outcome: SlotMoveOutcome): { complete: boolean; message: string } {
  const { written, failed, skipped, unchanged, backupName, held, heldName } = outcome;
  const complete = failed.length === 0 && skipped.length === 0;
  const total = written.length + failed.length + skipped.length;
  const parts: string[] = [];
  if (total === 0) {
    parts.push(`Nothing to move, ${patchCount(unchanged.length)} already in place`);
  } else if (complete) {
    parts.push(`${patchCount(written.length)} moved`);
  } else {
    parts.push(`${written.length} of ${patchCount(total)} moved`);
  }
  if (total > 0 && unchanged.length > 0) {
    parts.push(`${patchCount(unchanged.length)} already in place`);
  }
  for (const { slot, reason } of failed) {
    parts.push(`${SysExCodec.slotToLabel(slot)} failed: ${reason}`);
  }
  if (skipped.length > 0) parts.push(`Stopped before ${SysExCodec.slotToLabel(skipped[0])}`);
  if (backupName) parts.push(`The old contents are in ${backupName}`);
  if (held !== null) {
    const name = heldName ? `“${heldName}”` : 'a patch';
    parts.push(
      `${name} from ${SysExCodec.slotToLabel(held)} is on the clipboard: paste it to get it back`,
    );
  }
  return { complete, message: `${parts.join('. ')}.` };
}
