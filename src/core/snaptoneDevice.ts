/**
 * Sending a SnapTone to the pedal. Pure logic over send/receive callbacks, so
 * useMidiDevice only has to wire its port, its busy flags and its input handler.
 * Types follow userIrDevice.ts.
 */
import { USER_IR_NAME_MAX, sanitizeIrName } from './userIr';
import { SNAPTONE_SLOTS } from './toneSlots';
import { validateGp200SnapTone } from './snaptone/container';
import { buildSnapToneUploadFrames } from './snaptoneProtocol';

export type SnapToneUploadStatus =
  /** The pedal confirmed the upload and the name reads back as sent. */
  | 'done'
  /** The pedal confirmed (or the name changed) but the check could not be completed. Counts as loaded. */
  | 'done-unchecked'
  /** The pedal refused or never confirmed. */
  | 'failed'
  /** The player cancelled before the whole SnapTone was sent. */
  | 'cancelled';

export interface SnapToneUploadResult {
  status: SnapToneUploadStatus;
  /** Plain English, ready to show to the player. */
  message: string;
  /** What the pedal calls the slot now, when it could be read; null when it could not. */
  nameNow: string | null;
  /** The name the slot had before the upload, null if unknown. */
  nameBefore: string | null;
}

export interface SnapToneUploadOptions {
  /** Called after each frame: frames sent so far, frames in total. */
  onProgress?: (sent: number, total: number) => void;
  /** Abort between frames. Once every frame is sent the upload can no longer be cancelled. */
  signal?: AbortSignal;
}

/** Gap between frames (the pedal needs at least 10 ms). */
export const SNAPTONE_FRAME_GAP_MS = 10;
/** The pedal confirms about 200 ms after the last frame; give it this long. */
export const SNAPTONE_RESULT_WAIT_MS = 8000;
/** After a multi-frame message the pedal needs about a second before it answers queries. */
export const SNAPTONE_SETTLE_MS = 1000;
/** After a partial upload the pedal ignores queries for 1 to 2 s. */
export const SNAPTONE_DEAF_WAIT_MS = 2500;

/** Why this SnapTone cannot be sent, or null when it can. Plain words. */
export function checkSnapToneUpload(slot: number, name: string, blob: Uint8Array): string | null {
  if (!Number.isInteger(slot) || slot < 0 || slot >= SNAPTONE_SLOTS) {
    return `There is no SnapTone slot ${slot + 1}; the pedal has ${SNAPTONE_SLOTS}.`;
  }
  const trimmed = name.trim();
  if (!trimmed || !sanitizeIrName(trimmed)) return 'The SnapTone needs a name.';
  if (trimmed.length > USER_IR_NAME_MAX) return `The name can be at most ${USER_IR_NAME_MAX} characters.`;
  const bad = validateGp200SnapTone(blob);
  if (bad) return `This is not a SnapTone the pedal can take (${bad}).`;
  return null;
}

/** The ways the upload talks to the pedal; the hook provides them. */
export interface SnapToneIo {
  send: (frame: Uint8Array) => void;
  wait: (ms: number) => Promise<void>;
  /** Read the slot's name (with the hook's own retry); null = no answer. */
  readName: (slot: number) => Promise<string | null>;
  /** Starts listening for the 0x1014 result of this slot, already active when called. */
  listenForResult: (slot: number) => {
    /** Resolves with the status, or null after `ms` without one. */
    wait: (ms: number) => Promise<number | null>;
  };
  /** Called once with the number of frames and the time they take, before sending. */
  beforeSend?: (frames: number) => void;
  /** Called after the last frame was sent or the upload was cancelled; the plain input handler must be back. */
  afterSend?: () => void;
}

/**
 * Send a SnapTone: validate, send paced frames, wait for the 0x1014 result,
 * read the name back. Never throws for a pedal problem.
 */
export async function runSnapToneUpload(
  io: SnapToneIo,
  slot: number,
  name: string,
  blob: Uint8Array,
  options: SnapToneUploadOptions = {},
): Promise<SnapToneUploadResult> {
  const where = `slot ${slot + 1}`;
  const result = (
    status: SnapToneUploadStatus, message: string, nameNow: string | null, nameBefore: string | null,
  ): SnapToneUploadResult => ({ status, message, nameNow, nameBefore });
  const problem = checkSnapToneUpload(slot, name, blob);
  if (problem) return result('failed', `${problem} Nothing was sent.`, null, null);

  const sentName = sanitizeIrName(name);
  const frames = buildSnapToneUploadFrames(slot, sentName, blob);
  const nameBefore = await io.readName(slot);
  const listener = io.listenForResult(slot);
  io.beforeSend?.(frames.length);

  let sent = 0;
  let aborted = false;
  for (const frame of frames) {
    if (options.signal?.aborted) { aborted = true; break; }
    io.send(frame);
    sent += 1;
    options.onProgress?.(sent, frames.length);
    await io.wait(SNAPTONE_FRAME_GAP_MS);
  }

  if (aborted) {
    io.afterSend?.();
    if (sent > 0) await io.wait(SNAPTONE_DEAF_WAIT_MS);
    const now = await io.readName(slot);
    if (now === null) {
      return result('cancelled',
        `Cancelled. The pedal did not answer afterwards, so ${where} could not be checked; it may be unchanged.`,
        null, nameBefore);
    }
    if (nameBefore !== null && now === nameBefore) {
      return result('cancelled', `Cancelled. Slot ${slot + 1} was not changed: it is still "${now}".`, now, nameBefore);
    }
    return result('cancelled', `Cancelled. Slot ${slot + 1} now reads "${now}".`, now, nameBefore);
  }

  const status = await listener.wait(SNAPTONE_RESULT_WAIT_MS);
  io.afterSend?.();
  await io.wait(SNAPTONE_SETTLE_MS);

  if (status !== null && status !== 1) {
    const now = await io.readName(slot);
    const state = now === null
      ? "The pedal didn't answer when asked what the slot holds."
      : `It reads "${now}".`;
    return result('failed',
      `The pedal refused the SnapTone (code ${status}). Slot ${slot + 1} may be unchanged. ${state}`,
      now, nameBefore);
  }

  if (status === null) {
    const now = await io.readName(slot);
    if (now !== null && now === sentName && nameBefore !== sentName) {
      return result('done-unchecked',
        `The pedal did not send its confirmation, but slot ${slot + 1} now reads "${now}", so the SnapTone was stored.`,
        now, nameBefore);
    }
    const state = now === null
      ? 'The pedal did not answer when asked what the slot holds.'
      : `Slot ${slot + 1} still reads "${now}".`;
    return result('failed',
      `The pedal did not confirm the SnapTone, so some of it may have been lost on the way. ${state} Try again.`,
      now, nameBefore);
  }

  const now = await io.readName(slot);
  if (now === null) {
    return result('done-unchecked',
      `The pedal confirmed the SnapTone for slot ${slot + 1}, but its name could not be checked afterwards.`,
      null, nameBefore);
  }
  if (now === sentName) return result('done', `Sent to slot ${slot + 1} as "${now}".`, now, nameBefore);
  return result('done-unchecked',
    `The pedal confirmed the SnapTone for slot ${slot + 1}, but calls it "${now}" instead of "${sentName}".`,
    now, nameBefore);
}
