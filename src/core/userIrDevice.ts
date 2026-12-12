/** Types shared by the pedal side (useMidiDevice) and the IR loader dialog. */

/** One of the pedal's 20 User IR slots as read by the 0x1009 name query. */
export interface UserIrSlotInfo {
  slot: number;
  /** The pedal's own name for the slot ("User IR" when nothing was loaded). */
  name: string;
  /** Raw flag word of the 0x1009 reply: 1 on every default-named, never loaded slot, 0 after a load (GP-200, 2026-12). */
  flag: number;
  /** True when the pedal says nothing was ever loaded into the slot (flag === 1). */
  empty: boolean;
  /** The pedal's data check of the slot's audio, when read (does not change when the slot is renamed). */
  sum?: number;
}

export type UserIrUploadStatus =
  /** The pedal confirmed the upload and the name reads back as sent. */
  | 'done'
  /** The pedal confirmed the upload but did not answer (or answered another name to) the name read afterwards. Counts as loaded. */
  | 'done-unchecked'
  /** The pedal refused or never confirmed. */
  | 'failed'
  /** The player cancelled before the whole IR was sent. */
  | 'cancelled';

export interface UserIrUploadResult {
  status: UserIrUploadStatus;
  /** Plain English, ready to show to the player. */
  message: string;
  /** What the pedal calls the slot now, when it could be read; null when it could not. */
  nameNow: string | null;
  /** The name the slot had before the upload (from the read just before sending), null if unknown. */
  nameBefore: string | null;
}

export interface UserIrUploadOptions {
  /** Called after each frame: frames sent so far, frames in total. */
  onProgress?: (sent: number, total: number) => void;
  /** Abort between frames. Once every frame is sent the upload can no longer be cancelled. */
  signal?: AbortSignal;
}

export type ToneRenameStatus =
  /** The name reads back as sent and the slot's data check is unchanged (or the name was already that). */
  | 'done'
  /** Sent, but it could not be confirmed (no answer to the read), or the data check changed. */
  | 'done-unchecked'
  /** Refused with nothing sent, or the pedal did not take the name. */
  | 'failed';

export interface ToneRenameResult {
  status: ToneRenameStatus;
  /** Plain English, ready to show to the player. */
  message: string;
  /** What the pedal calls the slot now, when it could be read; null when it could not. */
  nameNow: string | null;
  /** The name before the rename, null if it was not read. */
  nameBefore: string | null;
  /** Whether the slot's data check differs before and after; null when not both read. */
  sumChanged: boolean | null;
}
