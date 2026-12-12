// Backups as files: how a patch in a slot is named on disk, and what a pile of
// .prst files would write to which slot. Pure; the device side is slotBatch.ts.

import { PRSTDecoder } from './PRSTDecoder';
import { SysExCodec } from './SysExCodec';
import { SLOT_COUNT } from './bulkApply';
import { createDefaultPreset } from './defaultPreset';
import type { GP200Preset } from './types';
import { listZip } from './zipStore';

export interface SlotWrite {
  slot: number;
  preset: GP200Preset;
}

export interface RejectedFile {
  name: string;
  reason: string;
}

/** What a restore, import or erase would do, for the user to confirm. */
export interface WritePlan {
  writes: SlotWrite[];
  rejected: RejectedFile[];
}

export interface PatchFile {
  name: string;
  data: Uint8Array;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Slot filename like "63B American Idiot.prst" (path separators stripped). */
export function slotFilename(slot: number, name: string | null): string {
  const label = SysExCodec.slotToLabel(slot);
  const safeName = (name ?? 'preset').replace(/[/\\]/g, '_').trim() || 'preset';
  return `${label} ${safeName}.prst`;
}

/**
 * The slot a file was exported from, going by its name: "7B Name.prst" from this
 * app, "07-B_Name.prst" from others. null when the name doesn't start with one.
 * "10 Amps.prst" and "1Amp.prst" don't: the letter has to end there.
 */
export function slotFromFilename(path: string): number | null {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  const match = /^(\d{1,2})-?([A-D])(?![A-Za-z0-9])/i.exec(name);
  if (!match) return null;
  const bank = Number(match[1]);
  if (bank < 1 || bank > SLOT_COUNT / 4) return null;
  return (bank - 1) * 4 + 'ABCD'.indexOf(match[2].toUpperCase());
}

/** Real patch files only: not the "._x.prst" twins macOS puts into ZIPs. */
function isPatchFile(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return /\.prst$/i.test(name) && !name.startsWith('.');
}

/** Plan putting every patch in a backup ZIP back into the slot its file name
 *  gives. Files that can't be used are listed, and don't stop the others. */
export async function planRestore(zip: Uint8Array): Promise<WritePlan> {
  const files = listZip(zip).filter((file) => isPatchFile(file.name));
  if (files.length === 0) throw new Error('no .prst files in this ZIP');

  const claims = new Map<number, number>();
  for (const file of files) {
    const slot = slotFromFilename(file.name);
    if (slot !== null) claims.set(slot, (claims.get(slot) ?? 0) + 1);
  }

  const plan: WritePlan = { writes: [], rejected: [] };
  for (const file of files) {
    const slot = slotFromFilename(file.name);
    try {
      if (slot === null) throw new Error('its name doesn\'t start with a slot, like 7B');
      // Which of them belongs there is anyone's guess, so take neither.
      if (claims.get(slot)! > 1) {
        throw new Error(`more than one file for ${SysExCodec.slotToLabel(slot)}`);
      }
      plan.writes.push({ slot, preset: new PRSTDecoder(await file.read()).decode() });
    } catch (err) {
      plan.rejected.push({ name: file.name, reason: errorText(err) });
    }
  }
  plan.writes.sort((a, b) => a.slot - b.slot);
  return plan;
}

/**
 * Plan writing files one after another from `startSlot` on, in name order. All
 * or nothing: leaving a file out would shift every patch after it.
 */
export function planImport(files: PatchFile[], startSlot: number): WritePlan {
  const ordered = [...files].sort((a, b) => (
    a.name.localeCompare(b.name, undefined, { numeric: true })
  ));
  const plan: WritePlan = { writes: [], rejected: [] };
  ordered.forEach((file, i) => {
    const slot = startSlot + i;
    try {
      const preset = new PRSTDecoder(file.data).decode();
      if (slot >= SLOT_COUNT) {
        throw new Error(`no room: ${SysExCodec.slotToLabel(SLOT_COUNT - 1)} is the last slot`);
      }
      plan.writes.push({ slot, preset });
    } catch (err) {
      plan.rejected.push({ name: file.name, reason: errorText(err) });
    }
  });
  if (plan.rejected.length > 0) plan.writes = [];
  return plan;
}

/** Plan replacing slots with a blank patch. The pedal has no empty slots. */
export function planErase(slots: number[]): WritePlan {
  return {
    writes: slots.map((slot) => ({ slot, preset: createDefaultPreset() })),
    rejected: [],
  };
}

/** "gp200-before-2026-12-12-110409.zip", in local time. */
export function backupFilename(now: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  const date = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join('');
  return `gp200-before-${date}-${time}.zip`;
}
