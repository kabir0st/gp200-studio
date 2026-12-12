// The guard around writing a patch to a GP-150 / GP-180. We do not own either pedal, so a write to a stranger's pedal
// must never be able to lose a patch: nothing is sent unless the player switched writing on and the model is sure; the
// old patch is read and handed to the player as a file BEFORE anything is written; the slot is ALWAYS read back after
// the write (even when the write call failed or timed out); and if the new patch is not there, the old one is written
// back (once) and checked again. Pure TypeScript, no DOM. Never throws: every outcome is a GuardedWriteResult.

import type { Bytes } from './protocol';
import { SLOTS } from './protocol';
import { type Gp1x0Model, imagesMatch, misfit, parsePrst } from './prst';
import { Gp1x0Error, type Gp1x0Session } from './session';

export type GuardedWriteResult =
  /** The new patch was read back and equals what we sent. */
  | { status: 'written'; backupName: string; message: string }
  /** Nothing was sent to the pedal. */
  | { status: 'refused'; reason: 'off' | 'model-unsure' | 'bad-slot' | 'misfit' | 'read-failed' | 'no-backup'; message: string }
  /** The new patch did not stick or the write failed; the old patch was put back and read back equal. */
  | { status: 'restored'; backupName: string; message: string }
  /** The pedal may hold neither patch; the caller must turn writing off. */
  | { status: 'restore-failed'; backupName: string; message: string };

export interface GuardedWriteOptions {
  /** 0..199 */
  slot: number;
  /** The image to write. */
  prst: Uint8Array;
  /** The player's switch (off by default in the UI). */
  enabled: boolean;
  /** The model was clearly recognised from the port name, or confirmed by the player. */
  modelSure: boolean;
  /** Hands the old patch to the player as a downloaded .prst. false = failed or cancelled. */
  saveBackup: (fileName: string, bytes: Uint8Array) => Promise<boolean>;
  onStep?: (text: string) => void;
}

const MODEL_LABEL: Readonly<Record<Gp1x0Model, string>> = { gp150: 'GP-150', gp180: 'GP-180' };

/** e.g. "GP-180 backup slot 042 Old Name.prst" (slot counted from 1, as on the pedal); only safe filename characters. */
export function backupFileName(model: 'gp150' | 'gp180', slot: number, oldName: string): string {
  const label = MODEL_LABEL[model] ?? 'GP-1x0';
  const num = Number.isInteger(slot) && slot >= 0 && slot < 1000 ? String(slot + 1).padStart(3, '0') : '000';
  const name = String(oldName ?? '')
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9 _-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim();
  return `${label} backup slot ${num}${name ? ` ${name}` : ''}.prst`;
}

const refuse = (reason: Extract<GuardedWriteResult, { status: 'refused' }>['reason'], message: string): GuardedWriteResult => ({
  status: 'refused',
  reason,
  message: `${message} Nothing was sent to the pedal.`,
});

/** One try plus one retry; null when both fail. */
async function readTwice(session: Gp1x0Session, slot: number): Promise<Bytes | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await session.readPreset(slot);
    } catch {
      // try again once
    }
  }
  return null;
}

const same = (a: Bytes | null, b: Uint8Array): boolean => {
  if (!a) return false;
  try {
    return imagesMatch(a, b);
  } catch {
    return false;
  }
};

export async function guardedWriteSlot(session: Gp1x0Session, opts: GuardedWriteOptions): Promise<GuardedWriteResult> {
  const step = (text: string): void => {
    try {
      opts.onStep?.(text);
    } catch {
      // a broken progress callback must not break the guard
    }
  };
  try {
    // 1. Refusals: nothing is sent.
    if (opts.enabled !== true) return refuse('off', 'Writing to the pedal is switched off.');
    if (opts.modelSure !== true) return refuse('model-unsure', "I'm not sure which pedal this is (GP-150 or GP-180), so I won't write to it.");
    const { slot, prst } = opts;
    if (!Number.isInteger(slot) || slot < 0 || slot >= SLOTS.PRESETS) return refuse('bad-slot', `Slot ${String(slot)} is not one of the pedal's 200 slots.`);
    let why: string | null;
    try {
      why = misfit(prst, session.model);
    } catch (e) {
      why = e instanceof Error ? e.message : 'not a patch file';
    }
    if (why) return refuse('misfit', `This patch doesn't fit a ${MODEL_LABEL[session.model]} (${why}).`);

    // 2. Read what is in the slot now (without selecting it).
    step('Reading the patch that is in the slot now...');
    const old = await readTwice(session, slot);
    if (!old) return refuse('read-failed', "I couldn't read the slot's current patch, so I won't overwrite it.");

    // 3. The player keeps the old patch before anything is written.
    let oldName = '';
    try {
      oldName = parsePrst(old).name;
    } catch {
      // unnamed
    }
    const backupName = backupFileName(session.model, slot, oldName);
    step('Saving a backup of the old patch...');
    let saved = false;
    try {
      saved = (await opts.saveBackup(backupName, old.slice())) === true;
    } catch {
      saved = false;
    }
    if (!saved) return refuse('no-backup', "The backup of the old patch wasn't saved, so I won't overwrite it.");

    // 4. The write. writePreset takes the session's lock itself (wrapping it in session.exclusive would deadlock).
    step('Writing the new patch...');
    try {
      await session.writePreset(slot, prst, { confirm: true, verify: false });
    } catch (e) {
      // Refused by the session before sending anything (model check): nothing changed.
      if (e instanceof Gp1x0Error && e.code === 'unsafe') {
        return refuse('misfit', `The pedal connection refused this patch (${e.message}).`);
      }
      // The write may have reached the pedal even though the call failed: the read-back below decides.
    }

    // 5. Always read back.
    step('Checking what the pedal now holds...');
    const back = await readTwice(session, slot);
    if (same(back, prst)) {
      return {
        status: 'written',
        backupName,
        message: `Done. The new patch is in slot ${slot + 1} and I checked it on the pedal. Your old patch is saved as "${backupName}".`,
      };
    }

    // Not there: put the old patch back, once.
    step('The new patch did not stick. Putting the old patch back...');
    try {
      await session.writePreset(slot, old, { confirm: true, verify: false });
    } catch {
      // checked below
    }
    const after = await readTwice(session, slot);
    if (same(after, old)) {
      return {
        status: 'restored',
        backupName,
        message: `The new patch did not stick, so I put your old patch back and checked it. The pedal is as it was before. The old patch is also saved as "${backupName}".`,
      };
    }
    return {
      status: 'restore-failed',
      backupName,
      message: `Something went wrong and I could not confirm what is in slot ${slot + 1} now. Your old patch is saved as "${backupName}". Load it back with the pedal's own software. Writing to the pedal is now turned off.`,
    };
  } catch (e) {
    // Should not happen; never throw out of the guard. Nothing is known about the pedal's state here.
    const detail = e instanceof Error ? e.message : String(e);
    return {
      status: 'restore-failed',
      backupName: '',
      message: `Something unexpected went wrong (${detail}). Check the slot on the pedal. If you saved a backup file, load it with the pedal's own software. Writing to the pedal is now turned off.`,
    };
  }
}
