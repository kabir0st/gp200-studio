import { useState, useRef, useCallback, useEffect } from 'react';
import { SysExCodec, type DeviceStateDump } from '@/core/SysExCodec';
import { parseGlobalEqFrame } from '@/core/globalEq';
import { useGlobalEq, type UseGlobalEqReturn } from '@/hooks/useGlobalEq';
import { decodeControlChange } from '@/core/midiControlMap';
import {
  isAssignmentDumpEnabled,
  isMidiMonitorEnabled,
  isNameWriteEnabled,
} from '@/core/debugFlags';
import { hexOfBytes } from '@/core/looperTriggers';
import type { GP200Preset } from '@/core/types';
import type { CCCommand } from '@/core/ccControl';
import { presetNameCacheKey, loadCachedNames, saveCachedNames } from '@/core/presetNameCache';
import { gearCacheKey, gearOf, loadCachedGear, saveCachedGear, type PatchGear } from '@/core/patchGear';
import { patchDifferences } from '@/core/patchVerify';
import type { BulkApplyOptions, BulkApplyProgress, BulkApplyResult } from '@/core/bulkApply';
import { createPresetReadCollector } from '@/core/presetRead';
import { track } from '@/core/analytics';
import { PRSTEncoder } from '@/core/PRSTEncoder';
import {
  describeHandshakeSilence,
  describeMidiAccessDenied,
  describeMissingDevice,
  describeSysexDenied,
} from '@/core/midiPortDiagnostics';
import {
  FS_MODE_NAMES,
  describeFsRecord,
  parseFsTables,
  verifyFsTables,
  type FsEdit,
  type FsModeIndex,
  type FsTables,
  type FsWriteResult,
} from '@/core/footswitchTables';
import { fsActionLabel } from '@/core/deviceSettings';
import {
  USER_IR_SLOTS,
  buildUserIrFrames,
  parseIrResult,
  sanitizeIrName,
} from '@/core/userIr';
import {
  SNAPTONE_SLOTS,
  buildToneNameQuery,
  buildToneRenameFrame,
  isToneSlotEmpty,
  parseToneNameReply,
  toneSlotCount,
  type ToneKind,
  type ToneSlot,
} from '@/core/toneSlots';
import type {
  ToneRenameResult,
  UserIrSlotInfo,
  UserIrUploadOptions,
  UserIrUploadResult,
} from '@/core/userIrDevice';
import {
  buildSnapToneNameQuery,
  parseSnapToneNameReply,
  parseSnapToneResult,
} from '@/core/snaptoneProtocol';
import {
  SNAPTONE_RESULT_WAIT_MS,
  SNAPTONE_FRAME_GAP_MS,
  checkSnapToneUpload,
  runSnapToneUpload,
  type SnapToneIo,
  type SnapToneUploadOptions,
  type SnapToneUploadResult,
} from '@/core/snaptoneDevice';
import { useMidiSend } from './useMidiSend';

const READ_TIMEOUT_MS = 3000;
/** Per attempt, for reads that happen many times over. Replies take ~20 ms. */
const SLOT_READ_TIMEOUT_MS = 500;
/** Pause between back-to-back reads, as the official editor leaves. */
const READ_GAP_MS = 20;
/** Writes to try before telling the user the pedal won't take a patch. */
const PUSH_ATTEMPTS = 3;
/** The upload's first record, which a read doesn't have. */
const UPLOAD_RECORD_LENGTH = 8;

/** Gap between footswitch-table frames; each is tiny, but the pedal is not fast. */
const FS_FRAME_GAP_MS = 40;
/** After the last footswitch write, before reading the tables back. */
const FS_SETTLE_MS = 300;
/** Footswitch dump reads: first try, then one more. */
const FS_READ_ATTEMPTS = 2;

/** User IR name query: how long to wait for the reply, and tries per slot. */
const IR_NAME_TIMEOUT_MS = 600;
const IR_NAME_ATTEMPTS = 2;
/** After a rename, wait this long before reading the name back (the pedal may not answer the rename itself). */
const TONE_RENAME_GAP_MS = 200;
/** Gap between the upload's frames (GP-200, 2026-12: 10 ms works, 35 frames in about 0.4 s). */
const IR_FRAME_GAP_MS = 10;
/** The pedal confirms about 200 ms after the last frame; give it this long. */
const IR_RESULT_WAIT_MS = 8000;
/** After a partial upload the pedal ignores every query for 1 to 2 s (GP-200, 2026-12). */
const IR_DEAF_WAIT_MS = 2500;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The record type a single-frame message starts with, or null when it is not one. */
function firstRecordType(data: Uint8Array): number | null {
  if (data.length < 18 || data[0] !== 0xF0) return null;
  const head = SysExCodec.nibbleDecode(data.subarray(13, 17));
  return head[0] | (head[1] << 8);
}

/** The pedal's answers to the User IR / SnapTone name queries (0x1009, 0x1012), the upload result (0x100B), and any echo of a rename (0x100C, 0x1015). */
function isUserIrReply(data: Uint8Array): boolean {
  if (data[8] !== 0x12) return false;
  const type = firstRecordType(data);
  if (type === 0x100C || type === 0x1015) return true;
  if (data[9] !== 0x1C && data[9] !== 0x0C) return false;
  // 0x1014 is the SnapTone upload result.
  return type === 0x1009 || type === 0x1012 || type === 0x100B || type === 0x1014;
}

function isSysEx(data: Uint8Array, cmd: number, sub: number): boolean {
  return (
    data.length > 10 &&
    data[0] === 0xF0 &&
    data[1] === 0x21 && data[2] === 0x25 && data[3] === 0x7E &&
    data[4] === 0x47 && data[5] === 0x50 && data[6] === 0x2D && data[7] === 0x32 &&
    data[8] === cmd && data[9] === sub
  );
}

/** Safely extract a Uint8Array from a MIDI message event's data field.
 *  The real MIDIMessageEvent.data is Uint8Array; our mock also passes a Uint8Array. */
function getBytes(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof DataView) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return new Uint8Array(data as ArrayBuffer);
}

/** A real MIDIPort types `name` as `string | null`; our mocks match it. */
function portName(port: unknown): string | null {
  return (port as { name: string | null }).name;
}

/** The GP-200 identifies itself by name on every platform we support. */
function isGP200Port(port: unknown): boolean {
  const name = portName(port);
  return typeof name === 'string' && name.includes('GP-200');
}

/** `name` as the pedal's 16-byte field will hold it. */
function asStoredName(name: string): string {
  const bytes = name.slice(0, 16).split('').map((char) => char.charCodeAt(0) & 0xFF);
  const end = bytes.indexOf(0);
  return String.fromCharCode(...(end < 0 ? bytes : bytes.slice(0, end))).trim();
}

/** `navigator.userAgent`, or '' under the prerender's bare Node environment. */
function currentUserAgent(): string {
  if (typeof navigator === 'undefined') return '';
  return navigator.userAgent;
}

/**
 * Whether this is Brave.
 *
 * Brave ships Chrome's user-agent string byte for byte, so the injected
 * `navigator.brave` object is the only tell, and it answers asynchronously.
 * Called on the failure paths only: a connect that works must not pay for a
 * question that only changes the wording of an error.
 */
async function detectBrave(): Promise<boolean> {
  const { brave } = navigator as { brave?: { isBrave?: () => Promise<boolean> } };
  if (!brave?.isBrave) return false;
  try {
    return await brave.isBrave();
  } catch {
    return false;
  }
}

/**
 * requestMIDIAccess, with the browser's two refusals turned into advice.
 *
 * Both are otherwise dead ends. A stored Block stops the browser prompting at
 * all, so the failure is instant, popup-less, and explained only by a
 * DOMException that does not say where the switch is; and an access granted
 * without SysEx looks like a total success right up until the handshake times
 * out twice for no visible reason. Checking sysexEnabled turns the second one
 * into a one-second failure with a fix in it.
 */
async function requestGP200Access(): Promise<GP200Access> {
  if (!('requestMIDIAccess' in navigator)) {
    throw new Error('Web MIDI API not supported in this browser');
  }
  const midiNavigator = navigator as unknown as {
    requestMIDIAccess: (opts: { sysex: boolean }) => Promise<GP200Access>;
  };
  let access: GP200Access;
  try {
    access = await midiNavigator.requestMIDIAccess({ sysex: true });
  } catch (err) {
    // Only the permission refusals get reworded; AbortError and friends mean
    // something else entirely and keep their own message.
    const { name } = err as { name?: string };
    if (name !== 'SecurityError' && name !== 'NotAllowedError') throw err;
    const message = describeMidiAccessDenied({ isBrave: await detectBrave() });
    throw new Error(message, { cause: err });
  }
  if (!access.sysexEnabled) {
    throw new Error(describeSysexDenied({ isBrave: await detectBrave() }));
  }
  return access;
}

/**
 * The message for a handshake that started and then failed.
 *
 * A timeout here is the costliest failure in the app: both ports opened, so
 * every "GP-200 not found" hint is wrong, and "Response timeout" alone names
 * none of the causes that actually explain it. Anything that is not a timeout
 * already carries its own message and keeps it.
 */
async function describeHandshakeFailure(err: unknown, sawAnyBytes: boolean): Promise<string> {
  if (!(err instanceof Error)) return 'Handshake failed';
  if (!/timeout/i.test(err.message)) return err.message;
  return describeHandshakeSilence({
    userAgent: currentUserAgent(),
    isBrave: await detectBrave(),
    sawAnyBytes,
  });
}

export type { FsWriteResult };

/** "FS3 hold in Stomp", for messages. */
function describeFsEdit(edit: FsEdit): string {
  const info = describeFsRecord(edit.record);
  const where = info.kind === 'combo' ? info.label : `FS${info.fs} ${info.kind}`;
  return `${where} in ${FS_MODE_NAMES[edit.mode]}`;
}

function describeFsMismatches(mismatches: FsEdit[]): string {
  const shown = mismatches.slice(0, 3).map((m) => (
    `${describeFsEdit(m)} is ${fsActionLabel(m.to)}, not ${fsActionLabel(m.from)}`
  ));
  const more = mismatches.length - shown.length;
  return shown.join('; ') + (more > 0 ? `; and ${more} more` : '');
}

export interface UseMidiDeviceReturn {
  status: 'disconnected' | 'connecting' | 'handshaking' | 'connected' | 'error';
  handshakeStep: string | null;
  errorMessage: string | null;
  deviceName: string | null;
  currentSlot: number | null;
  presetNames: (string | null)[];
  /** What each slot's patch is built from (null = not read yet), read with the names. */
  slotGear: (PatchGear | null)[];
  namesLoadProgress: number;
  /** True while the background re-scan is verifying cache-seeded names against
   *  the device. Distinct from namesLoadProgress (which drives the first-load bar). */
  namesSyncing: boolean;
  deviceInfo: { deviceType: number; firmwareValues: number[]; versionAccepted: boolean } | null;
  currentPreset: GP200Preset | null;
  /** User-IR slot names enumerated during the handshake (0x11/0x1C query →
   *  0x12/0x1C response; re-identified 2026-08-08 as User-IR enumeration, see
   *  docs/protocol-capture.md §3). 30 entries in device slot order; empty
   *  array until the sweep runs (or when the device didn't answer). */
  userIrNames: string[];
  /** Typed view of the connect-time 0x4E state dump (tuner A4, global-EQ
   *  floats, drum style-group names, raw TLV records). Null until the
   *  handshake completes; see DeviceStateDump for per-field caveats. */
  deviceState: DeviceStateDump | null;
  /** The pedal's Global EQ: read, edit, confirm by read-back. */
  globalEq: UseGlobalEqReturn;

  connect: () => Promise<void>;
  disconnect: () => void;
  loadPresetNames: () => Promise<void>;
  /** Force re-read every slot and correct any that drifted from the cache-seeded
   *  values, persisting the result. Runs silently in the background after connect. */
  syncPresetNames: () => Promise<void>;
  /** Clear cached names (except the already-pulled current bank) and re-enumerate. */
  refreshNames: () => Promise<void>;
  pullPreset: (slot: number) => Promise<GP200Preset>;
  /** Like pullPreset, but a slot that won't answer only rejects: the connection
   *  isn't marked as broken. For reading many slots in a row. */
  readPatch: (slot: number) => Promise<GP200Preset>;
  /** Write a whole patch into a slot and switch the pedal to it. Resolves to the
   *  patch as read back; rejects when the slot doesn't end up holding it. */
  pushPreset: (preset: GP200Preset, slot: number) => Promise<GP200Preset>;
  writePresetToSlot: (preset: GP200Preset, slot: number) => Promise<void>;
  /** Store the pedal's edit buffer into a slot under a name, then read the name
   *  back. Rejects when the pedal didn't keep it. No-op while disconnected. */
  saveToSlot: (presetName: string, slot?: number) => Promise<void>;
  /** Rename a slot. Briefly switches the device to the target slot (required to
   *  load the editing buffer), saves it under the new name and restores the
   *  previous slot. Renaming the active slot also saves its pending edits, as
   *  renaming on the pedal does. */
  renameSlot: (slot: number, name: string) => Promise<void>;
  /** Write the same CTRL assignments and/or patch volume into every listed
   *  slot (preset-change → live writes → save-commit per slot). Progress in
   *  bulkApplyProgress; cancel with cancelBulkApply (finishes current slot). */
  bulkApply: (
    slots: number[],
    options: BulkApplyOptions,
  ) => Promise<BulkApplyResult>;
  bulkApplyProgress: BulkApplyProgress | null;
  cancelBulkApply: () => void;
  sendToggle: (blockIndex: number, enabled: boolean) => void;
  sendParamChange: (blockIndex: number, paramIndex: number, effectId: number, value: number) => void;
  sendReorder: (order: number[], send: number, ret: number) => void;
  sendFxLoopMove: (order: number[], send: number, ret: number, which: 'send' | 'return') => void;
  sendSlotChange: (slot: number) => void;
  sendAuthor: (author: string) => void;
  sendNote: (note: string) => void;
  sendEffectChange: (blockIndex: number, effectId: number) => void;
  sendPatchVolume: (value: number) => void;
  sendPatchPan: (deviceValue: number) => void;
  sendPatchTempo: (bpm: number) => void;
  sendRawChunks: (chunks: Uint8Array[], delayMs: number, onProgress?: (i: number, total: number) => void) => Promise<void>;
  sendExpParamSelect: (page: number, item: number, blockIndex: number, paramIdx: number) => void;
  sendExpMinMax: (page: number, item: number, min: number, max: number) => void;
  /** Per-patch CTRL footswitch → effect-block mask (whole mask, not per-bit). */
  sendCtrlAssignment: (ctrlIndex: number, blockMask: number, state?: number) => void;
  // Device-global settings (0x12/0x08 settings-write family, docs §0.2)
  sendFsMode: (mode: number) => void;
  /** Ask the pedal for the names of its 20 User IR slots, one at a time (each
   *  with one retry). Returns all 20 or throws an Error with a plain message.
   *  Keeps userIrNames[0..19] in step. Throws while a patch write, a footswitch
   *  operation or an IR upload is running. */
  readUserIrSlots: () => Promise<UserIrSlotInfo[]>;
  /** Same for the 10 SnapTone slots (0-4 AMP bank, 5-9 DST bank); keeps userIrNames[20..29] in step. */
  readSnapToneSlots: () => Promise<ToneSlot[]>;
  /** Rename a filled User IR or SnapTone slot. Only the name is sent; the name is
   *  read back (the new name must match). Never throws
   *  for a pedal problem: the result says what happened, in words for the player.
   *  Refused (status 'failed', nothing sent) while anything else is writing. */
  renameToneSlot: (kind: ToneKind, slot: number, name: string) => Promise<ToneRenameResult>;
  /** Load a 1024-sample IR into a User IR slot (0..19), confirm the pedal
   *  stored it and read its name back. Never throws for a pedal problem: the
   *  result says what happened, in words for the player. Aborting the signal
   *  stops between frames; the slot is then read back to say what it holds.
   *  Refused (status 'failed', nothing sent) while anything else is writing. */
  uploadUserIr: (
    slot: number,
    name: string,
    samples: Int32Array,
    options?: UserIrUploadOptions,
  ) => Promise<UserIrUploadResult>;
  /** Send a GP-200 SnapTone blob (0x1288 bytes) to a SnapTone slot (0..9),
   *  wait for the pedal's 0x1014 result and read the name back. Never throws
   *  for a pedal problem; refuses (status 'failed', nothing sent) a bad blob,
   *  an empty or over-long name, or while anything else is writing. */
  uploadSnapTone: (
    slot: number,
    name: string,
    blob: Uint8Array,
    options?: SnapToneUploadOptions,
  ) => Promise<SnapToneUploadResult>;
  /** Read the three footswitch tables (and the active mode) fresh from the
   *  pedal. Throws an Error with a plain message when the pedal doesn't answer,
   *  the data is malformed, a patch write is running or another footswitch
   *  operation is. Keeps deviceState in step. */
  readFootswitchTables: () => Promise<FsTables>;
  /** Write the edits (and the active mode, when given), read every table back
   *  and check all of it; on any difference write the edited records back and
   *  say what the pedal holds. Never throws for a pedal problem. A call made
   *  while another footswitch operation runs returns ok=false, untouched. */
  writeFootswitchChanges: (
    edits: FsEdit[],
    activeMode?: FsModeIndex | null,
  ) => Promise<FsWriteResult>;
  sendFsTarget: (fs: number, kind: 'tap' | 'hold', actionId: number) => void;
  sendFsCombo: (comboIndex: number, actionId: number) => void;
  sendAutoCabMatch: (on: boolean) => void;
  // Plain MIDI CC (built-in looper / drums / tuner; src/core/ccControl.ts)
  sendCC: (command: CCCommand | CCCommand[]) => void;
  ccChannel: number;
  setCcChannel: (channel: number) => void;
  setOnDeviceChange: (cb: ((slot: number | null) => void) | null) => void;
  setOnDeviceToggle: (cb: ((blockIndex: number, enabled: boolean) => void) | null) => void;
  // Callback returns whether the change was applied (drives FX-state suppression)
  setOnDeviceEffectChange: (cb: ((blockIndex: number, effectId: number) => boolean) | null) => void;
  setOnDeviceParamChange: (cb: ((blockIndex: number, paramIndex: number, value: number) => void) | null) => void;
  // Real-time hardware controls for the loop station (wire format pending capture)
  setOnFootswitch: (cb: ((fsNumber: number, state: boolean) => void) | null) => void;
  setOnExpPosition: (cb: ((value: number) => void) | null) => void;
  // Raw-frame tap: the looper's MIDI-learn/hijack path. Runs before every
  // dispatcher branch; a true return consumes the frame.
  setOnLooperFrameTap: (
    cb:
      | ((data: Uint8Array, ctx: { suppressed: boolean; currentSlot: number | null }) => boolean)
      | null,
  ) => void;
}

// Minimal shape we actually use; avoids conflicts with DOM's MIDIInput / MIDIOutput
interface GP200Input {
  name: string | null;
  onmidimessage: ((event: { data: unknown }) => void) | null;
}
interface GP200Output {
  send: (data: Uint8Array | number[]) => void;
}
interface GP200Access {
  inputs: { values: () => Iterable<GP200Input> };
  outputs: { values: () => Iterable<GP200Output> };
  /** A browser can grant plain MIDI and withhold System Exclusive. Every frame
   *  this app sends or expects is SysEx, so a false here is fatal, silently. */
  sysexEnabled: boolean;
}

function waitForResponse(
  input: GP200Input,
  match: (data: Uint8Array) => boolean,
  timeoutMs: number,
  baseHandler: (event: { data: unknown }) => void,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      input.onmidimessage = baseHandler;
      reject(new Error('Response timeout'));
    }, timeoutMs);
    input.onmidimessage = (event: { data: unknown }) => {
      const data = getBytes(event.data);
      baseHandler(event);
      if (match(data)) {
        clearTimeout(timer);
        input.onmidimessage = baseHandler;
        resolve(data);
      }
    };
  });
}

function collectChunks(
  input: GP200Input,
  cmd: number,
  sub: number,
  expectedCount: number,
  timeoutMs: number,
  baseHandler: (event: { data: unknown }) => void,
): Promise<Uint8Array[]> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    const timer = setTimeout(() => {
      input.onmidimessage = baseHandler;
      reject(new Error('Chunk collection timeout'));
    }, timeoutMs);
    input.onmidimessage = (event: { data: unknown }) => {
      const data = getBytes(event.data);
      baseHandler(event);
      if (isSysEx(data, cmd, sub)) {
        chunks.push(new Uint8Array(data));
        if (chunks.length === expectedCount) {
          clearTimeout(timer);
          input.onmidimessage = baseHandler;
          resolve(chunks);
        }
      }
    };
  });
}

/**
 * Read one stored patch: send the request, then wait for that slot's complete
 * reply. Resolving any earlier would let the next request overlap the chunks
 * still arriving, which the pedal answers by going quiet.
 */
function readPresetChunks(
  input: GP200Input,
  output: GP200Output,
  slot: number,
  timeoutMs: number,
  baseHandler: (event: { data: unknown }) => void,
): Promise<Uint8Array[]> {
  return new Promise((resolve, reject) => {
    const collect = createPresetReadCollector(slot);
    const handler = (event: { data: unknown }) => {
      const data = getBytes(event.data);
      baseHandler(event);
      if (!isSysEx(data, 0x12, 0x18)) return;
      const chunks = collect(data);
      if (!chunks) return;
      release();
      resolve(chunks);
    };
    const timer = setTimeout(() => {
      release();
      reject(new Error('Read timeout'));
    }, timeoutMs);
    // Hand the input back only while it is still ours, so a late timeout can't
    // unhook a read that has started since.
    function release() {
      clearTimeout(timer);
      if (input.onmidimessage === handler) input.onmidimessage = baseHandler;
    }
    input.onmidimessage = handler;
    output.send(SysExCodec.buildReadRequest(slot));
  });
}

export function useMidiDevice(): UseMidiDeviceReturn {
  const [status, setStatus] = useState<UseMidiDeviceReturn['status']>('disconnected');
  // Synchronous mirror of `status` for callbacks that must not re-create when it
  // changes (connect is memoised on [] and would otherwise read a stale value).
  const statusRef = useRef(status);
  statusRef.current = status;
  const [handshakeStep, setHandshakeStep] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [deviceName, setDeviceName] = useState<string | null>(null);
  const [currentSlot, setCurrentSlot] = useState<number | null>(null);
  const [presetNames, setPresetNames] = useState<(string | null)[]>(new Array(256).fill(null));
  const [slotGear, setSlotGear] = useState<(PatchGear | null)[]>(new Array(256).fill(null));
  const [namesLoadProgress, setNamesLoadProgress] = useState(0);
  const [namesSyncing, setNamesSyncing] = useState(false);
  const [deviceInfo, setDeviceInfo] = useState<UseMidiDeviceReturn['deviceInfo']>(null);
  const [currentPreset, setCurrentPreset] = useState<GP200Preset | null>(null);
  const wasConnectedRef = useRef(false);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const [userIrNames, setUserIrNames] = useState<string[]>([]);
  const [deviceState, setDeviceState] = useState<DeviceStateDump | null>(null);

  const outputRef          = useRef<GP200Output | null>(null);
  const inputRef           = useRef<GP200Input | null>(null);
  const presetNamesRef     = useRef<(string | null)[]>(new Array(256).fill(null));
  const slotGearRef        = useRef<(PatchGear | null)[]>(new Array(256).fill(null));
  const gearCacheKeyRef    = useRef<string | null>(null);
  const currentSlotRef     = useRef<number | null>(null);
  const namesLoadAbortRef  = useRef<boolean>(false);
  const namesLoadRunningRef = useRef<boolean>(false);
  // Whole-patch / save operations in flight. Footswitch reads would interleave
  // their own request with a write that must hear nothing else.
  const patchWritesRef = useRef(0);
  // One footswitch read or write at a time: both take over the input handler.
  const fsBusyRef = useRef(false);
  // One User IR upload or slot read at a time, likewise.
  const irBusyRef = useRef(false);
  // Set by useGlobalEq: gets each Global EQ float frame the pedal sends.
  const globalEqFrameRef = useRef<((index: number, value: number) => void) | null>(null);
  const irReadRef = useRef<Promise<UserIrSlotInfo[]> | null>(null);
  const snapReadRef = useRef<Promise<ToneSlot[]> | null>(null);
  const fsReadRef = useRef<Promise<FsTables> | null>(null);
  // localStorage cache key for this device's slot names (deviceType + port name),
  // computed during the handshake. null until connected / storage unavailable.
  const cacheKeyRef        = useRef<string | null>(null);
  // While a flash push bounces the device across slots (park → write →
  // return), the device echoes each hop as a preset-change frame. Acting on
  // those would pull the park slot into the editor mid-save; ignore echoes
  // until this timestamp.
  const suppressSlotEchoUntilRef = useRef(0);
  // Whether ANY byte has arrived from the device since CONNECT was pressed.
  // The only thing that separates "another program owns this port" from "the
  // pedal answered, just not with what we asked for" when a handshake step
  // times out; see describeHandshakeSilence in core/midiPortDiagnostics.ts.
  const sawDeviceBytesRef = useRef(false);

  // Delegate all send operations, device-initiated callback registration,
  // and FX-state echo suppression to useMidiSend. The parent hook keeps
  // connection state + preset ops; useMidiSend owns everything else we
  // send to or receive from the pedal.
  //
  // onSlotChange keeps the local currentSlot state in sync whenever the
  // user triggers a slot change via sendSlotChange; previously that was
  // done inline at the end of the send callback.
  const send = useMidiSend({
    outputRef,
    onSlotChange: (slot) => {
      setCurrentSlot(slot);
      currentSlotRef.current = slot;
    },
  });
  const {
    deviceCallbacks: {
      onDeviceChangeRef,
      onDeviceToggleRef,
      onDeviceEffectChangeRef,
      onDeviceParamChangeRef,
      onFootswitchRef,
      onExpPositionRef,
      onLooperFrameTapRef,
    },
    suppressFxCountRef,
    suppressFxFor,
  } = send;

  const onMidiMessage = useCallback((event: { data: unknown }) => {
    const data = getBytes(event.data);
    // Before the tap below, which consumes frames and returns: this records
    // that the device is reachable at all, and a consumed frame proves that
    // just as well as a handled one.
    sawDeviceBytesRef.current = true;
    // Looper MIDI-learn/hijack tap runs before EVERY branch below: a consumed
    // frame (learn capture, hijacked stomp, debounced sibling) must never
    // reach the normal handlers , that's what keeps a hijacked toggle from
    // being mirrored into preset state. The tap passes anything it doesn't
    // own, so real slot changes, knob turns, and effect swaps fall through
    // untouched. See src/hooks/useLooperTriggers.ts.
    const tapConsumed = onLooperFrameTapRef.current?.(data, {
      suppressed: suppressFxCountRef.current > 0,
      currentSlot: currentSlotRef.current,
    });
    if (tapConsumed) return;
    // The User IR name reply and upload confirmation: their sub bytes (0x1C,
    // 0x0C) and lengths look like an assignment answer and an effect-change
    // frame. They are read by readUserIrSlots / uploadUserIr, nothing else.
    if (isUserIrReply(data)) return;
    // A Global EQ float frame has the size and sub byte of an effect change below; it is not one.
    const eqFrame = parseGlobalEqFrame(data);
    if (eqFrame) {
      globalEqFrameRef.current?.(eqFrame.index, eqFrame.value);
      return;
    }
    let handled = false;
    // Real-time hardware controls arrive (per current hypothesis) as standard
    // Control Change messages, NOT SysEx, so they must be routed BEFORE the
    // 0xF0 SysEx checks below, which every downstream branch requires. The exact
    // CC numbers are pending a USB capture; decodeControlChange centralizes them
    // (see src/core/midiControlMap.ts + docs/protocol-capture.md §4).
    const control = decodeControlChange(data);
    if (control) {
      if (control.kind === 'exp') onExpPositionRef.current?.(control.value);
      else onFootswitchRef.current?.(control.fsNumber, control.state);
      return;
    }
    // sub=0x08 D→H: multipurpose, preset change echo vs FX state response
    // Distinguish by data[14]: 0x08 = preset change echo, other = FX state response.
    // CAUTION: hardware footswitch presses ALSO emit data[14]=0x08 frames whose
    // slot nibbles decode to the CURRENT slot, so data[14] alone is not a
    // sufficient discriminator (no capture of the full frame yet; see
    // docs/protocol-capture.md).
    if (isSysEx(data, 0x12, 0x08) && data.length >= 28) {
      handled = true;
      if (data[14] === 0x08 && (data[21] !== 0 || data[22] !== 0)) {
        // Global-settings write echo (FS Mode [21]=01/[22]=08, Auto Cab Match
        // [21]=02/[22]=04, ...): shares data[14]=0x08 with preset changes but
        // carries a nonzero setting address at [21],[22] where preset-change
        // frames have zeros (docs/protocol-capture.md §0.2). Without this
        // guard the value byte at [26] would decode as a bogus slot change.
        console.log(
          `[GP-200] settings echo ignored (addr=${data[21]}/${data[22]} value=${data[26]})`,
        );
      } else if (data[14] === 0x08) {
        // Preset change echo: slot nibble-encoded at data[25:26]
        const slot = ((data[25] & 0x0F) << 4) | (data[26] & 0x0F);
        if (Date.now() < suppressSlotEchoUntilRef.current) {
          console.log(`[GP-200] slot-change echo suppressed during push (slot=${slot})`);
        } else if (slot >= 0 && slot < 256 && slot !== currentSlotRef.current) {
          console.log(`[GP-200] device slot change: ${slot} (${SysExCodec.slotToLabel(slot)})`);
          setCurrentSlot(slot); currentSlotRef.current = slot;
          onDeviceChangeRef.current?.(slot);
        } else if (slot === currentSlotRef.current) {
          // Same-slot "change" frame: emitted on hardware footswitch presses.
          // Acting on it would re-pull the slot's FLASH copy and clobber
          // unsaved live edits (the device's edit buffer keeps them). Ignore.
          // Cost: re-selecting the same patch on the device won't force a
          // re-pull; it re-syncs on the next real slot change or manual LOAD.
          const hex = Array.from(data.subarray(10, 28), (b) => b.toString(16).padStart(2, '0')).join(' ');
          console.log(`[GP-200] same-slot change frame ignored (slot=${slot}, data[10..27]=${hex})`);
        }
      } else if (data[14] === 0x0F && data.length === 30 && data[18] === 0x04) {
        // Footswitch-table write echo (TLV 0x100F, sub=0x08 with data[14]=0x0F
        // and the 4-byte length at [18]): [22] carries the mode and [26] the
        // record, which the FX-state branch below would take for a block and
        // its state. Ignored whether or not the suppression window is up.
        console.log(`[GP-200] footswitch table echo ignored (mode=${data[22]} record=${data[26]})`);
      } else if (suppressFxCountRef.current === 0) {
        // FX state response: device reports effect toggle from hardware
        // data[22]=block_id (0=PRE..10=VOL), data[24]=state (0=OFF, non-zero=ON)
        // Suppressed during our own sends (responses are echoes, not hardware changes)
        const blockId = data[22];
        const state = data[24];
        if (blockId >= 0 && blockId <= 10) {
          console.log(`[GP-200] device FX toggle: block=${blockId} state=${state}`);
          onDeviceToggleRef.current?.(blockId, state !== 0);
        }
      }
    }
    // sub=0x0C D→H: effect change response (user changed effect type on hardware)
    // Format (38B raw): payload[12]=blockIndex, payload[26]=module(high byte),
    // payload[19:21]=variant nibble-encoded: effectId = (module<<24) | (p[19]<<4) | p[20]
    // CAUTION: those module/variant offsets belong to the longer swap frame; on
    // the 38-byte footswitch-ack variant (CTRL 4-8 report a stomp as 0x0C where
    // CTRL 1-3 use 0x08) they land in an all-zero tail, which is precisely the
    // effectId===0 case dropped below. That ack carries block@22 and state@24,
    // the same offsets the 0x08 FX-state frame uses , see isFootswitchAck0c in
    // src/core/looperTriggers.ts, which must stay in step with this check.
    if (isSysEx(data, 0x12, 0x0C) && data.length >= 38) {
      handled = true;
      const p = data.subarray(10); // payload starts after header
      const blockIndex = p[12];
      const moduleType = p[26];
      const variant = (p[19] << 4) | p[20];
      const effectId = (moduleType << 24) | variant;
      console.log(`[GP-200] device effect change: block=${blockIndex} effectId=0x${effectId.toString(16).padStart(8,'0')}`);
      // Hardware footswitch toggles also emit sub=0x0C frames with the
      // module/variant fields zeroed; decoded blindly that's "effect changed
      // to 0x00000000" (COMP) and the pedal morphs. An all-zero id IS that
      // ack shape, so drop it here (cost: a hardware switch to COMP itself
      // isn't mirrored; it re-syncs on the next slot change or pull). The
      // applied-callback further validates (known id, same module, actually
      // different); suppress the follow-up FX-state messages ONLY after a
      // real swap, so hardware toggle messages still reach onDeviceToggle.
      if (effectId !== 0) {
        const applied = onDeviceEffectChangeRef.current?.(blockIndex, effectId) ?? false;
        if (applied) suppressFxFor(500);
      }
    }
    // sub=0x10 D→H: toggle OR knob notification (46 bytes)
    // Discriminator: bytes[29:37] all zeros = knob notification, otherwise = toggle
    if (isSysEx(data, 0x12, 0x10) && data.length >= 45) {
      handled = true;
      const isKnob = data[29] === 0 && data[30] === 0 && data[31] === 0 && data[32] === 0 &&
                     data[33] === 0 && data[34] === 0 && data[35] === 0 && data[36] === 0;
      if (isKnob) {
        // Knob notification: block at [22], param at [24], nibble float32 at [37:45]
        const blockId = data[22];
        const paramIdx = data[24];
        const hi0 = data[37], lo0 = data[38], hi1 = data[39], lo1 = data[40];
        const hi2 = data[41], lo2 = data[42], hi3 = data[43], lo3 = data[44];
        const buf = new Uint8Array([(hi0 << 4) | lo0, (hi1 << 4) | lo1, (hi2 << 4) | lo2, (hi3 << 4) | lo3]);
        const value = new DataView(buf.buffer).getFloat32(0, true);
        if (blockId >= 0 && blockId <= 10) {
          onDeviceParamChangeRef.current?.(blockId, paramIdx, value);
        }
      } else {
        // Toggle notification: block at [38], state at [40]
        const blockId = data[38];
        const state = data[40];
        if (blockId >= 0 && blockId <= 10) {
          console.log(`[GP-200] device toggle: block=${blockId} state=${state}`);
          onDeviceToggleRef.current?.(blockId, state !== 0);
        }
      }
    }
    // Opt-in monitor (src/core/debugFlags.ts): hex-dump any frame no branch
    // above recognized , exactly what the pending USB-capture work needs.
    if (!handled && isMidiMonitorEnabled()) {
      console.debug(`[GP-200] rx unhandled: ${hexOfBytes(data)}`);
    }
  // suppressFxFor is intentionally omitted: it's a plain function (not
  // useCallback-memoised) that only closes over the stable suppressFxCountRef,
  // so its identity changing every render doesn't affect behavior, but
  // including it would make onMidiMessage (and everything that depends on
  // it, e.g. `connect` below) unstable every render.
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [
    onDeviceChangeRef, onDeviceToggleRef, onDeviceEffectChangeRef, onDeviceParamChangeRef,
    onFootswitchRef, onExpPositionRef, onLooperFrameTapRef, suppressFxCountRef,
    sawDeviceBytesRef,
  ]);

  /** Persist the current name list to localStorage under this device's key. */
  const persistNames = useCallback(() => {
    if (cacheKeyRef.current) saveCachedNames(cacheKeyRef.current, presetNamesRef.current);
    if (gearCacheKeyRef.current) saveCachedGear(gearCacheKeyRef.current, slotGearRef.current);
  }, []);

  /** Show the names and gear held in the refs (one batched update for both). */
  const publishNames = useCallback(() => {
    setPresetNames([...presetNamesRef.current]);
    setSlotGear([...slotGearRef.current]);
  }, []);

  /** Remember what a slot's patch is built from; a patch that won't parse leaves it unknown. */
  const recordGear = useCallback((slot: number, read: () => GP200Preset) => {
    let gear: PatchGear | null = null;
    try {
      gear = gearOf(read());
    } catch {
      gear = null;
    }
    slotGearRef.current[slot] = gear;
  }, []);

  const connect = useCallback(async () => {
    // Top of the connect funnel. Instrumented here rather than in the Landing
    // button because the board deck and the phone DEVICE tab call connect too,
    // and all three (plus every retry) need to land in the same denominator.
    track('connect_start', { retry: statusRef.current === 'error' });
    setStatus('connecting');
    setErrorMessage(null);
    sawDeviceBytesRef.current = false;
    try {
      const access = await requestGP200Access();

      const outputs = Array.from(access.outputs.values());
      const inputs = Array.from(access.inputs.values());
      const output = outputs.find(isGP200Port) ?? null;
      const input = inputs.find(isGP200Port) ?? null;

      if (!output || !input) {
        // Both halves of the survey, so "sees the pedal's input but not its
        // output" reads as the half-open port it is rather than as absence.
        throw new Error(describeMissingDevice({
          portNames: [...inputs, ...outputs].map(portName),
          userAgent: currentUserAgent(),
        }));
      }

      outputRef.current = output;
      inputRef.current  = input;
      input.onmidimessage = onMidiMessage;
      setDeviceName(input.name);
      setStatus('handshaking');
      setHandshakeStep(null);

      // --- Handshake sequence ---
      try {
        // Step 1-2: Identity
        setHandshakeStep('Identity…');
        output.send(SysExCodec.buildIdentityQuery());
        const identityMsg = await waitForResponse(
          input, (d) => isSysEx(d, 0x12, 0x08), READ_TIMEOUT_MS, onMidiMessage
        );
        const identity = SysExCodec.parseIdentityResponse(identityMsg);
        // The GP-200 has no unique serial over MIDI, so key the name cache on the
        // generic deviceType byte + MIDI port name (effectively one per machine).
        cacheKeyRef.current = presetNameCacheKey(identity.deviceType, input.name);
        gearCacheKeyRef.current = gearCacheKey(identity.deviceType, input.name);

        // Step 3-4: Enter editor mode
        setHandshakeStep('Editor Mode…');
        output.send(SysExCodec.buildEnterEditorMode());
        await new Promise(r => setTimeout(r, 100));

        // Step 5-6: State dump (0x4E: current slot at decoded[8:10] LE16)
        setHandshakeStep('State Dump…');
        output.send(SysExCodec.buildStateDumpRequest());
        const dumpChunks = await collectChunks(input, 0x12, 0x4E, 5, READ_TIMEOUT_MS, onMidiMessage);
        const stateDump = SysExCodec.parseStateDump(dumpChunks);
        const slot = stateDump.slot;
        setDeviceState(stateDump);
        setCurrentSlot(slot); currentSlotRef.current = slot;

        // Step 7-8: Version check
        setHandshakeStep('Firmware Check…');
        output.send(SysExCodec.buildVersionCheck());
        const versionMsg = await waitForResponse(
          input, (d) => isSysEx(d, 0x12, 0x0A), READ_TIMEOUT_MS, onMidiMessage
        );
        const { accepted } = SysExCodec.parseVersionResponse(versionMsg);
        setDeviceInfo({ ...identity, versionAccepted: accepted });

        // Step 9: User-IR slot enumeration (non-critical, short timeout, bail
        // on first failure). The 0x11/0x1C sweep was long believed to be a
        // controller-assignment readback; decoded 2026-08-08 as the device's
        // 30 User-IR slot names (docs/protocol-capture.md §3). The query plan
        // below mirrors the official editor's own connect sweep verbatim; the
        // flat response order is the IR slot order 0..29.
        setHandshakeStep('User IRs…');
        const ASSIGN_TIMEOUT = 300;
        const assignmentEntries: {
          section: number; page: number; block: number; name: string; rawData: Uint8Array;
        }[] = [];
        const assignmentPlan = [
          { section: 0, pages: [[0, 16], [1, 4]] },
          { section: 1, pages: [[0, 10]] },
        ];
        let assignFailed = false;
        for (const { section, pages } of assignmentPlan) {
          if (assignFailed) break;
          for (const [page, blockCount] of pages) {
            if (assignFailed) break;
            for (let block = 0; block < blockCount; block++) {
              try {
                output.send(SysExCodec.buildAssignmentQuery(section, page, block));
                const resp = await waitForResponse(
                  input, (d) => isSysEx(d, 0x12, 0x1C), ASSIGN_TIMEOUT, onMidiMessage
                );
                assignmentEntries.push(SysExCodec.parseAssignmentResponse(resp, section, page));
              } catch {
                assignFailed = true; break; // bail on first failure: device unresponsive
              }
            }
          }
        }
        setUserIrNames(assignmentEntries.map((entry) => entry.name));

        // Opt-in raw dump (src/core/debugFlags.ts): hex of each 0x12/0x1C
        // response, for eyeballing the record layout beyond the name field.
        if (isAssignmentDumpEnabled()) {
          console.log(`[GP-200] User-IR sweep: ${assignmentEntries.length} responses`);
          for (const entry of assignmentEntries) {
            const hex = [...entry.rawData]
              .map((byte) => byte.toString(16).padStart(2, '0'))
              .join(' ');
            console.log(
              `  s${entry.section} p${entry.page} b${entry.block} ` +
              `name="${entry.name}" raw=${hex}`,
            );
          }
        }

        // Step 10: Pull current bank (4 slots)
        const bankBase = Math.floor(slot / 4) * 4;
        const bankPresets: (GP200Preset | null)[] = [null, null, null, null];
        for (let i = 0; i < 4; i++) {
          const s = bankBase + i;
          const label = SysExCodec.slotToLabel(s);
          setHandshakeStep(`Slot ${label}…`);
          try {
            const chunks = await readPresetChunks(input, output, s, READ_TIMEOUT_MS, onMidiMessage);
            const p = SysExCodec.parseReadChunks(chunks);
            bankPresets[i] = p;
            setHandshakeStep(`Slot ${label} · ${p.patchName}`);
            if (s === slot) setCurrentPreset(p);
            presetNamesRef.current[s] = p.patchName;
            recordGear(s, () => p);
          } catch {
            setHandshakeStep(`Slot ${label} · –`);
          }
          await new Promise(r => setTimeout(r, 20));
        }

        // Step 11: Seed remaining slots from the local cache so the Patch Manager
        // shows names instantly. The bank slots just pulled are device-truth and
        // are kept; only still-null slots are filled. A full cache lets us mark
        // loading complete (progress 256) so no "Loading names…" bar appears; the
        // background sync (syncPresetNames) then re-verifies every slot silently.
        const cached = cacheKeyRef.current ? loadCachedNames(cacheKeyRef.current) : null;
        if (cached) {
          for (let s = 0; s < 256; s++) {
            if (presetNamesRef.current[s] === null) presetNamesRef.current[s] = cached[s];
          }
          const filledCount = presetNamesRef.current.filter((n) => n !== null).length;
          if (filledCount === 256) setNamesLoadProgress(256);
        }
        const cachedGear = gearCacheKeyRef.current ? loadCachedGear(gearCacheKeyRef.current) : null;
        if (cachedGear) {
          for (let s = 0; s < 256; s++) {
            if (slotGearRef.current[s] === null) slotGearRef.current[s] = cachedGear[s];
          }
        }
        publishNames();
        // Persist the freshly-pulled bank names into the cache immediately.
        persistNames();

        // Step 12: Done
        setHandshakeStep(null);
        setStatus('connected');
      } catch (err) {
        setStatus('error');
        setErrorMessage(await describeHandshakeFailure(err, sawDeviceBytesRef.current));
      }
    } catch (err) {
      setStatus('error');
      if (err instanceof Error) setErrorMessage(err.message);
      else setErrorMessage('Connection failed');
    }
  }, [onMidiMessage, persistNames, publishNames, recordGear]);

  const disconnect = useCallback(() => {
    namesLoadAbortRef.current = true;
    namesLoadRunningRef.current = false;
    setNamesSyncing(false);
    if (inputRef.current) inputRef.current.onmidimessage = null;
    outputRef.current = null;
    inputRef.current  = null;
    setStatus('disconnected');
    setDeviceName(null);
    setCurrentSlot(null); currentSlotRef.current = null;
    setErrorMessage(null);
    setDeviceInfo(null);
    setCurrentPreset(null);
    setUserIrNames([]);
    setDeviceState(null);
  }, []);

  /** Run a patch write, counted, so footswitch reads can tell one is running. */
  const trackPatchWrite = useCallback(async <T,>(run: () => Promise<T>): Promise<T> => {
    patchWritesRef.current += 1;
    try {
      return await run();
    } finally {
      patchWritesRef.current -= 1;
    }
  }, []);

  /** Abort background name loading and wait for it to stop */
  const pauseNameLoading = useCallback(async () => {
    if (namesLoadRunningRef.current) {
      namesLoadAbortRef.current = true;
      // Wait for the running loop to finish (max ~600ms for one in-flight request)
      for (let i = 0; i < 20 && namesLoadRunningRef.current; i++) {
        await new Promise(r => setTimeout(r, 50));
      }
    }
  }, []);

  const globalEq = useGlobalEq({
    deviceState, inputRef, outputRef, onMidiMessage, collectChunks, pauseNameLoading,
    suppressFxFor, patchWritesRef, fsBusyRef, irBusyRef, setDeviceState,
    frameRef: globalEqFrameRef,
  });

  const pullPreset = useCallback(async (slot: number): Promise<GP200Preset> => {
    await pauseNameLoading();
    if (!outputRef.current || !inputRef.current) throw new Error('Not connected');
    const input = inputRef.current;
    const output = outputRef.current;
    const read = () => readPresetChunks(input, output, slot, READ_TIMEOUT_MS, onMidiMessage);
    console.log(`[GP-200] pull: slot=${slot} (${SysExCodec.slotToLabel(slot)})`);
    let chunks: Uint8Array[];
    try {
      chunks = await read().catch(read); // one retry
    } catch (err) {
      setStatus('error');
      setErrorMessage('Read timeout');
      throw err;
    }
    return SysExCodec.parseReadChunks(chunks);
  }, [onMidiMessage, pauseNameLoading]);

  /** Read a stored slot, with one retry, or null if it won't answer. Unlike
   *  pullPreset, a failure here doesn't put the connection in its error state. */
  const readSlot = useCallback(async (slot: number): Promise<Uint8Array[] | null> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!inputRef.current || !outputRef.current) return null;
      try {
        return await readPresetChunks(
          inputRef.current, outputRef.current, slot, SLOT_READ_TIMEOUT_MS, onMidiMessage,
        );
      } catch {
        // The flag outlives the scan it stopped, so it only counts during one.
        if (namesLoadRunningRef.current && namesLoadAbortRef.current) return null;
      }
    }
    return null;
  }, [onMidiMessage]);

  const readPatch = useCallback(async (slot: number): Promise<GP200Preset> => {
    await pauseNameLoading();
    const chunks = await readSlot(slot);
    if (!chunks) throw new Error("the pedal didn't answer");
    await wait(READ_GAP_MS);
    return SysExCodec.parseReadChunks(chunks);
  }, [pauseNameLoading, readSlot]);

  /** Read one slot's name off the pedal, or null if it won't answer. There is no
   *  lighter request for this: the "name-only" variant this used to try first
   *  declared twice the length it carried, so the pedal sat waiting for the
   *  rest and every first attempt timed out. */
  const requestSlotName = useCallback(async (slot: number): Promise<string | null> => {
    const chunks = await readSlot(slot);
    if (!chunks) return null;
    // The whole patch is in hand already, so its gear costs no extra traffic.
    recordGear(slot, () => SysExCodec.parseReadChunks(chunks));
    return SysExCodec.parsePresetName(chunks[0]);
  }, [readSlot, recordGear]);

  /** Mute what the pedal says back while we move it between slots. It echoes each
   *  hop as a slot change and re-reports every block's state; acted on, those
   *  would pull patches and flip blocks in the editor mid-operation. */
  function muteEchoes(ms: number) {
    suppressFxFor(ms);
    suppressSlotEchoUntilRef.current = Date.now() + ms;
  }

  const pushPreset = useCallback(async (preset: GP200Preset, slot: number): Promise<GP200Preset> => trackPatchWrite(async () => {
    await pauseNameLoading();
    const label = SysExCodec.slotToLabel(slot);
    console.log(`[GP-200] push: slot=${slot} (${label}) name="${preset.patchName}"`);
    const fileBytes = new Uint8Array(new PRSTEncoder().encode(preset));
    const image = SysExCodec.buildUploadImage(fileBytes, slot);
    const chunks = SysExCodec.buildUploadChunks(image);
    // The image past its first record is laid out like a read, so both sides of
    // the comparison below come out of the same parser.
    const written = SysExCodec.parsePresetFromDecoded(image.slice(UPLOAD_RECORD_LENGTH));
    let problem = '';

    // The sequence and its timings are donpark2000's, proven on hardware, as is
    // the need to check: the pedal now and then drops a write without a word.
    for (let attempt = 1; attempt <= PUSH_ATTEMPTS; attempt++) {
      const output = outputRef.current;
      if (!output) throw new Error('Not connected');
      muteEchoes(5000);

      // Writing the active slot leaves the edit buffer serving the old patch,
      // and selecting it again doesn't reload it. So step onto the neighbour
      // first; coming back is then a real change that loads what was written.
      if (currentSlotRef.current === slot) {
        output.send(SysExCodec.buildPresetChange(slot ^ 1));
        await wait(300);
      }
      for (const chunk of chunks) {
        output.send(chunk);
        await wait(40);
      }
      // The pedal goes deaf while it writes to flash: a preset change 200 ms
      // after the last chunk was lost.
      await wait(1000);
      output.send(SysExCodec.buildPresetChange(slot));
      setCurrentSlot(slot); currentSlotRef.current = slot;
      await wait(300);

      // A read can glitch too, so look twice before writing again.
      for (let look = 0; look < 2; look++) {
        const reply = await readSlot(slot);
        if (!reply) {
          problem = "the pedal didn't answer";
          continue;
        }
        const stored = SysExCodec.parseReadChunks(reply);
        presetNamesRef.current[slot] = stored.patchName;
        recordGear(slot, () => stored);
        publishNames();
        const differences = patchDifferences(written, stored);
        if (differences.length === 0) {
          persistNames();
          return stored;
        }
        problem = `the pedal holds a different ${differences.join(', ')}`;
      }
      console.warn(`[GP-200] push: ${label} not confirmed on try ${attempt}: ${problem}`);
    }
    persistNames();
    throw new Error(`${problem} after ${PUSH_ATTEMPTS} tries`);
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }), [pauseNameLoading, persistNames, publishNames, readSlot, recordGear, trackPatchWrite]);

  const saveToSlot = useCallback(async (presetName: string, slot?: number): Promise<void> => trackPatchWrite(async () => {
    if (!outputRef.current) return;
    await pauseNameLoading();
    const output = outputRef.current;
    if (!output) return;
    // Save-commit persists the device's current editing buffer to flash.
    // Live edits (toggle, param, reorder) already updated the editing buffer.
    // The official editor follows it with a preset change to the same slot.
    const targetSlot = slot ?? currentSlotRef.current ?? 0;
    const label = SysExCodec.slotToLabel(targetSlot);
    console.log(`[GP-200] save-commit: name="${presetName}" slot=${targetSlot} (${label})`);
    muteEchoes(2000);
    output.send(SysExCodec.buildSaveCommit(presetName, targetSlot));
    await wait(50);
    output.send(SysExCodec.buildPresetChange(targetSlot));
    setCurrentSlot(targetSlot); currentSlotRef.current = targetSlot;
    // Wait for device to write to flash
    await wait(300);

    // A save is never acknowledged, and one the pedal ignored looks exactly like
    // one it kept. The name is the part we can check cheaply.
    const stored = await requestSlotName(targetSlot);
    if (stored === null) throw new Error(`couldn't read ${label} back to confirm the save`);
    presetNamesRef.current[targetSlot] = stored;
    publishNames();
    persistNames();
    if (stored.trim() !== asStoredName(presetName)) {
      throw new Error(`the pedal didn't keep the save: ${label} is still "${stored}"`);
    }
    // muteEchoes is a plain function over stable refs, like suppressFxFor.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }), [pauseNameLoading, requestSlotName, persistNames, publishNames, trackPatchWrite]);

  const writePresetToSlot = useCallback(async (preset: GP200Preset, slot: number): Promise<void> => trackPatchWrite(async () => {
    await pauseNameLoading();
    if (!outputRef.current) throw new Error('Not connected');
    const output = outputRef.current;
    const label = SysExCodec.slotToLabel(slot);
    console.log(`[GP-200] writeToSlot: slot=${slot} (${label}) name="${preset.patchName}"`);

    // Step 1: Switch device to the target slot (loads current data into editing buffer)
    output.send(SysExCodec.buildPresetChange(slot));
    await new Promise(r => setTimeout(r, 200));

    // Step 2: Send all effects via live editing for each slot.
    // Per block: set the effect TYPE first (buildEffectChange, sub=0x14), then
    // params, then on/off state. Without the effect change the device keeps the
    // algorithm it already had loaded and the params/toggle apply to the wrong
    // effect, so the saved slot ends up as "whatever was already there" (#80).
    // IMPORTANT: address each block by its fixed slotIndex (0=PRE..10=VOL), NOT
    // the array position. PRSTDecoder returns effects in playback order, so for
    // a reordered preset the array position diverges from slotIndex and array
    // addressing writes every effect to the wrong physical block (#90).
    for (let i = 0; i < preset.effects.length; i++) {
      const eff = preset.effects[i];
      output.send(SysExCodec.buildEffectChange(eff.slotIndex, eff.effectId));
      await new Promise(r => setTimeout(r, 30));
      for (let p = 0; p < eff.params.length; p++) {
        if (eff.params[p] !== undefined) {
          output.send(SysExCodec.buildParamChange(eff.slotIndex, p, eff.effectId, eff.params[p]));
          await new Promise(r => setTimeout(r, 8));
        }
      }
      output.send(SysExCodec.buildToggleEffect(eff.slotIndex, eff.enabled));
      await new Promise(r => setTimeout(r, 15));
    }

    // Step 3: mirror the signal-chain order so the saved slot keeps the preset's
    // routing (the block writes above are slot-addressed and order-independent),
    // then send author + save-commit to persist (#90).
    await new Promise(r => setTimeout(r, 50));
    output.send(SysExCodec.buildReorderEffects(
      preset.effects.map(e => e.slotIndex), preset.fxLoopSend, preset.fxLoopReturn,
    ));
    await new Promise(r => setTimeout(r, 30));
    // Per-patch master VOL/PAN/TEMPO, so the saved slot doesn't inherit the
    // editing buffer's previous values. PAN is device-encoded (left = 256 + signed).
    output.send(SysExCodec.buildPatchSetting(0x00, preset.patchVolume));
    await new Promise(r => setTimeout(r, 30));
    output.send(SysExCodec.buildPatchSetting(0x06, preset.patchPan & 0xFF));
    await new Promise(r => setTimeout(r, 30));
    output.send(SysExCodec.buildPatchSetting(0x01, preset.patchTempo));
    await new Promise(r => setTimeout(r, 30));
    if (preset.author) {
      output.send(SysExCodec.buildAuthorName(preset.author));
      await new Promise(r => setTimeout(r, 30));
    }
    await saveToSlot(preset.patchName, slot);
    console.log(`[GP-200] writeToSlot complete: ${label} → "${preset.patchName}"`);
  }), [pauseNameLoading, saveToSlot, trackPatchWrite]);

  const loadPresetNames = useCallback(async (): Promise<void> => {
    if (!outputRef.current || !inputRef.current) return;
    if (namesLoadRunningRef.current) return; // already running
    namesLoadRunningRef.current = true;
    namesLoadAbortRef.current = false;
    const BATCH_SIZE = 8; // Update UI every 8 slots instead of every slot

    for (let s = 0; s < 256; s++) {
      if (namesLoadAbortRef.current) break;
      if (presetNamesRef.current[s] !== null) {
        setNamesLoadProgress(s + 1);
        continue;
      }
      const name = await requestSlotName(s);
      if (namesLoadAbortRef.current) break;
      presetNamesRef.current[s] = name;
      // Batch UI updates: only re-render every BATCH_SIZE slots or on the last slot
      if ((s + 1) % BATCH_SIZE === 0 || s === 255) {
        publishNames();
      }
      setNamesLoadProgress(s + 1);
      await wait(READ_GAP_MS);
    }
    // Final flush in case we stopped mid-batch
    publishNames();
    namesLoadRunningRef.current = false;
    // Warm the cache with whatever this pass filled in.
    persistNames();
  }, [requestSlotName, persistNames, publishNames]);

  // Force-read every slot and correct any that drifted from the cache-seeded
  // values. Runs silently in the background after a cache hit; the Patch
  // Manager already shows cached names, so this only patches in differences.
  // Shares the run/abort refs with loadPresetNames (both hijack
  // input.onmidimessage, so they must never run concurrently) and is aborted by
  // pauseNameLoading / disconnect.
  const syncPresetNames = useCallback(async (): Promise<void> => {
    if (!outputRef.current || !inputRef.current) return;
    if (namesLoadRunningRef.current) return; // a scan is already running
    namesLoadRunningRef.current = true;
    namesLoadAbortRef.current = false;
    setNamesSyncing(true);
    for (let s = 0; s < 256; s++) {
      if (namesLoadAbortRef.current) break;
      const name = await requestSlotName(s);
      if (namesLoadAbortRef.current) break;
      // A null read is a transient miss (timeout), so keep the cached value rather
      // than blanking a slot we already have a good name for.
      if (name !== null && name !== presetNamesRef.current[s]) {
        presetNamesRef.current[s] = name;
        publishNames();
      }
      await wait(READ_GAP_MS);
    }
    namesLoadRunningRef.current = false;
    setNamesSyncing(false);
    // The scan also re-read each slot's gear, which may differ from the cache.
    publishNames();
    persistNames();
  }, [requestSlotName, persistNames, publishNames]);

  const refreshNames = useCallback(async (): Promise<void> => {
    await pauseNameLoading();
    // Keep the names the handshake already pulled (current bank); those came
    // from full reads moments ago; clear everything else for re-enumeration.
    const bankBase = (() => {
      if (currentSlotRef.current === null) return -1;
      return Math.floor(currentSlotRef.current / 4) * 4;
    })();
    for (let s = 0; s < 256; s++) {
      const inCurrentBank = bankBase >= 0 && s >= bankBase && s < bankBase + 4;
      if (!inCurrentBank) {
        presetNamesRef.current[s] = null;
        slotGearRef.current[s] = null;
      }
    }
    publishNames();
    setNamesLoadProgress(0);
    await loadPresetNames();
  }, [pauseNameLoading, loadPresetNames, publishNames]);

  const renameSlot = useCallback(async (slot: number, name: string): Promise<void> => trackPatchWrite(async () => {
    await pauseNameLoading();
    if (!outputRef.current) throw new Error('Not connected');
    const output = outputRef.current;
    const previousSlot = currentSlotRef.current;
    muteEchoes(4000);
    // Preset-change loads the slot into the device's editing buffer; the
    // save-commit then persists that buffer under the new name. Effect data
    // is untouched because nothing else was edited in between.
    if (previousSlot !== slot) {
      output.send(SysExCodec.buildPresetChange(slot));
      await wait(200);
    }
    // Opt-in experiment (docs §2b): a single-field name write ahead of the save.
    if (isNameWriteEnabled()) {
      output.send(SysExCodec.buildPatchName(name));
      await wait(150);
    }
    try {
      await saveToSlot(name, slot);
    } finally {
      if (previousSlot !== null && previousSlot !== slot) {
        output.send(SysExCodec.buildPresetChange(previousSlot));
        await wait(200);
        setCurrentSlot(previousSlot); currentSlotRef.current = previousSlot;
      }
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }), [pauseNameLoading, saveToSlot, trackPatchWrite]);

  // Bulk apply: write the same CTRL assignments and/or patch volume into many
  // saved patches. Per slot this replays the proven renameSlot sequence —
  // preset-change loads the slot into the edit buffer, live writes mutate it,
  // save-commit persists it , so it inherits that path's hardware guarantees
  // (and its caveats: CTRL mask bit 7/MOD does not apply live, docs §3).
  const bulkApplyAbortRef = useRef(false);
  const [bulkApplyProgress, setBulkApplyProgress] = useState<BulkApplyProgress | null>(null);

  const cancelBulkApply = useCallback(() => {
    bulkApplyAbortRef.current = true;
  }, []);

  const bulkApply = useCallback(async (
    slots: number[],
    options: BulkApplyOptions,
  ): Promise<BulkApplyResult> => trackPatchWrite(async () => {
    await pauseNameLoading();
    if (!outputRef.current) throw new Error('Not connected');
    const output = outputRef.current;
    const previousSlot = currentSlotRef.current;
    bulkApplyAbortRef.current = false;
    const failed: number[] = [];
    let done = 0;

    try {
      for (const slot of slots) {
        if (bulkApplyAbortRef.current) break;
        setBulkApplyProgress({ done, total: slots.length, slot });
        // The save writes a name as well, so it has to be the slot's own. A
        // cached name may be stale or missing, which would rename or blank the
        // patch. If the pedal won't give it, leave the slot alone.
        const name = await requestSlotName(slot);
        if (name === null) {
          failed.push(slot);
          continue;
        }
        muteEchoes(3000);
        // Selecting the active slot doesn't reload it, and its unsaved edits
        // would be saved along with the change. Step off it first.
        if (currentSlotRef.current === slot) {
          output.send(SysExCodec.buildPresetChange(slot ^ 1));
          await wait(300);
        }
        output.send(SysExCodec.buildPresetChange(slot));
        await wait(200);

        if (options.volume !== undefined) {
          output.send(SysExCodec.buildPatchSetting(0x00, options.volume));
          await new Promise(r => setTimeout(r, 30));
        }
        if (options.ctrlAssignments) {
          for (const assignment of options.ctrlAssignments) {
            output.send(SysExCodec.buildCtrlAssignment(
              assignment.ctrlIndex,
              assignment.blockMask,
              assignment.state,
            ));
            await new Promise(r => setTimeout(r, 30));
          }
        }

        try {
          await saveToSlot(name, slot);
          done++;
        } catch (err) {
          console.warn(`[GP-200] bulk apply: ${SysExCodec.slotToLabel(slot)} not confirmed`, err);
          failed.push(slot);
        }
        setBulkApplyProgress({ done, total: slots.length, slot });
      }
    } finally {
      setBulkApplyProgress(null);
      if (previousSlot !== null) {
        muteEchoes(2000);
        output.send(SysExCodec.buildPresetChange(previousSlot));
        await wait(200);
        setCurrentSlot(previousSlot); currentSlotRef.current = previousSlot;
      }
    }
    return { done, cancelled: bulkApplyAbortRef.current, failed };
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }), [pauseNameLoading, requestSlotName, saveToSlot, trackPatchWrite]);

  // Footswitch tables: read from a fresh state dump, written one code per
  // frame. Neither the write nor its echo is acknowledged, so a write is only
  // believed after every table has been read back and compared.

  /** One fresh state-dump read, one retry. Callers hold fsBusyRef. */
  const readFsTablesNow = useCallback(async (): Promise<FsTables> => {
    await pauseNameLoading();
    let problem = 'The pedal is not connected.';
    for (let attempt = 0; attempt < FS_READ_ATTEMPTS; attempt++) {
      const input = inputRef.current;
      const output = outputRef.current;
      if (!input || !output) throw new Error('The pedal is not connected.');
      try {
        const collecting = collectChunks(input, 0x12, 0x4E, 5, READ_TIMEOUT_MS, onMidiMessage);
        // Listen before asking, so no chunk of the answer can be missed.
        collecting.catch(() => undefined); // a failed send must not leave this unhandled
        output.send(SysExCodec.buildStateDumpRequest());
        const dump = SysExCodec.parseStateDump(await collecting);
        const tables = parseFsTables(dump);
        if (tables) {
          // The connect-time dump would otherwise keep showing the old tables.
          setDeviceState(dump);
          return tables;
        }
        problem = "The pedal's footswitch settings came back in a form this app does not understand.";
      } catch {
        problem = "The pedal didn't answer when asked for its footswitch settings.";
      }
      await wait(READ_GAP_MS);
    }
    throw new Error(problem);
  }, [onMidiMessage, pauseNameLoading]);

  const readFootswitchTables = useCallback(async (): Promise<FsTables> => {
    if (!inputRef.current || !outputRef.current) throw new Error('The pedal is not connected.');
    // Two callers asking at once (a re-mounted panel) share one read.
    if (fsReadRef.current) return fsReadRef.current;
    if (fsBusyRef.current) throw new Error('A footswitch change is already in progress.');
    if (patchWritesRef.current > 0) {
      throw new Error('A patch is being written to the pedal. Try again once it has finished.');
    }
    fsBusyRef.current = true;
    const read = readFsTablesNow().finally(() => {
      fsBusyRef.current = false;
      fsReadRef.current = null;
    });
    fsReadRef.current = read;
    return read;
  }, [readFsTablesNow]);

  const writeFootswitchChanges = useCallback(async (
    edits: FsEdit[],
    activeMode?: FsModeIndex | null,
  ): Promise<FsWriteResult> => {
    const refuse = (message: string): FsWriteResult => (
      { ok: false, tables: null, notLanded: [], rolledBack: null, message }
    );
    if (!inputRef.current || !outputRef.current) {
      return refuse('The pedal is not connected, so nothing was changed.');
    }
    if (fsBusyRef.current) {
      return refuse('Another footswitch change is still running, so nothing was changed.');
    }
    if (patchWritesRef.current > 0) {
      return refuse('A patch is being written to the pedal, so nothing was changed. Try again once it has finished.');
    }
    fsBusyRef.current = true;
    let tables: FsTables | null = null;
    try {
      let before: FsTables;
      try {
        before = await readFsTablesNow();
      } catch {
        return refuse("Couldn't read the pedal's current footswitch settings, so nothing was changed.");
      }

      // What every table should hold afterwards: the pedal as it was now, plus the edits.
      const expected: Record<FsModeIndex, number[]> = {
        0: [...before.tables[0].codes],
        1: [...before.tables[1].codes],
        2: [...before.tables[2].codes],
      };
      for (const edit of edits) expected[edit.mode][edit.record] = edit.to;
      // Only edits that change something are sent, and only those can need undoing.
      const changing = edits.filter((edit) => before.tables[edit.mode].codes[edit.record] !== edit.to);
      const wantMode = activeMode ?? null;
      const modeChanges = wantMode !== null && before.activeMode !== wantMode;

      const frames = changing.length + (modeChanges ? 1 : 0);
      // Every frame is echoed, as is every rewrite: keep the echoes out of the editor.
      suppressFxFor(2 * frames * FS_FRAME_GAP_MS + 2 * FS_SETTLE_MS + 1000);
      for (const edit of changing) {
        send.sendFsFunction(edit.mode, edit.record, edit.to);
        await wait(FS_FRAME_GAP_MS);
      }
      if (wantMode !== null && modeChanges) {
        send.sendFsMode(wantMode);
        await wait(FS_FRAME_GAP_MS);
      }

      let problem: string;
      let notLanded: FsEdit[];
      await wait(FS_SETTLE_MS);
      try {
        tables = await readFsTablesNow();
        const mismatches = verifyFsTables(expected, tables);
        const modeWrong = wantMode !== null && tables.activeMode !== wantMode;
        if (mismatches.length === 0 && !modeWrong) {
          const count = changing.length + (modeChanges ? 1 : 0);
          const saved = count === 0 ? 'Nothing needed changing.' : `Saved ${count} change${count === 1 ? '' : 's'} to the pedal.`;
          return { ok: true, tables, notLanded: [], rolledBack: null, message: saved };
        }
        const keys = new Set(mismatches.map((m) => `${m.mode}:${m.record}`));
        notLanded = edits.filter((edit) => keys.has(`${edit.mode}:${edit.record}`));
        const edited = new Set(edits.map((edit) => `${edit.mode}:${edit.record}`));
        notLanded.push(...mismatches.filter((m) => !edited.has(`${m.mode}:${m.record}`)));
        const parts: string[] = [];
        if (mismatches.length > 0) parts.push(describeFsMismatches(mismatches));
        if (modeWrong) {
          const now = tables.activeMode === null ? 'unknown' : FS_MODE_NAMES[tables.activeMode];
          parts.push(`the footswitch mode is ${now}, not ${FS_MODE_NAMES[wantMode]}`);
        }
        problem = `The pedal did not keep every change: ${parts.join('; ')}.`;
      } catch {
        tables = null;
        notLanded = [...edits];
        problem = "The pedal didn't answer when read back, so the changes can't be confirmed.";
      }

      // Put back what we touched, as it was before this call.
      for (const edit of changing) {
        const old = before.tables[edit.mode].codes[edit.record];
        send.sendFsFunction(edit.mode, edit.record, old);
        await wait(FS_FRAME_GAP_MS);
      }
      if (modeChanges && before.activeMode !== null) {
        send.sendFsMode(before.activeMode);
        await wait(FS_FRAME_GAP_MS);
      }
      await wait(FS_SETTLE_MS);
      try {
        tables = await readFsTablesNow();
      } catch {
        tables = null;
        return {
          ok: false, tables: null, notLanded, rolledBack: false,
          message: `${problem} The old settings were written back, but the pedal could not be read to confirm them. Reconnect and check the footswitch settings.`,
        };
      }
      const restored = verifyFsTables(
        { 0: before.tables[0].codes, 1: before.tables[1].codes, 2: before.tables[2].codes },
        tables,
      );
      const modeBack = before.activeMode === null || tables.activeMode === before.activeMode;
      if (restored.length === 0 && modeBack) {
        return {
          ok: false, tables, notLanded, rolledBack: true,
          message: `${problem} Those changes were undone: the pedal holds what it did before.`,
        };
      }
      return {
        ok: false, tables, notLanded, rolledBack: false,
        message: `${problem} Writing the old settings back did not fully work either: ${describeFsMismatches(restored)}. The pedal's footswitches may not be as they were.`,
      };
    } catch (err) {
      // Nothing above should throw; if something does, still say so plainly.
      const reason = err instanceof Error ? err.message : String(err);
      return {
        ok: false, tables, notLanded: [...edits], rolledBack: false,
        message: `The footswitch change failed (${reason}). Reconnect and check the footswitch settings.`,
      };
    } finally {
      fsBusyRef.current = false;
    }
    // suppressFxFor is a plain function over a stable ref, like muteEchoes' use.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [readFsTablesNow, send.sendFsFunction, send.sendFsMode]);

  // User IRs. Names are read with the 0x1009 query (one frame in, one out); an
  // upload is 35 frames of one message, confirmed by one 0x100B frame. Neither
  // reply is a patch frame, so both are read with their own input handler.

  /** One name read, retried once. Callers hold irBusyRef. null = no answer. */
  const readIrName = useCallback(async (
    slot: number, kind: ToneKind = 'ir',
  ): Promise<{ name: string; flag: number } | null> => {
    for (let attempt = 0; attempt < IR_NAME_ATTEMPTS; attempt++) {
      const input = inputRef.current;
      const output = outputRef.current;
      if (!input || !output) return null;
      try {
        const reply = waitForResponse(
          input,
          (d) => d[8] === 0x12 && d[9] === 0x1C && parseToneNameReply(kind, d)?.slot === slot,
          IR_NAME_TIMEOUT_MS,
          onMidiMessage,
        );
        reply.catch(() => undefined); // a failed send must not leave this unhandled
        output.send(buildToneNameQuery(kind, slot));
        const parsed = parseToneNameReply(kind, await reply);
        if (parsed) return { name: parsed.name, flag: parsed.flag };
      } catch {
        // no answer; try once more
      }
      await wait(READ_GAP_MS);
    }
    return null;
  }, [onMidiMessage]);

  /** Show `names` (slot -> name) in userIrNames[0..19] (User IRs) or [20..29] (SnapTones), leaving the rest alone. */
  const setIrNames = useCallback((names: Map<number, string>, kind: ToneKind = 'ir') => {
    setUserIrNames((prev) => {
      const next = [...prev];
      while (next.length < (kind === 'ir' ? USER_IR_SLOTS : USER_IR_SLOTS + SNAPTONE_SLOTS)) {
        next.push(next.length < USER_IR_SLOTS ? 'User IR' : 'SnapTone');
      }
      const base = kind === 'ir' ? 0 : USER_IR_SLOTS;
      for (const [slot, name] of names) next[base + slot] = name;
      return next;
    });
  }, []);

  const readToneSlotsNow = useCallback(async (kind: ToneKind): Promise<UserIrSlotInfo[]> => {
    const what = kind === 'ir' ? 'User IR' : 'SnapTone';
    if (!inputRef.current || !outputRef.current) throw new Error('The pedal is not connected.');
    if (irBusyRef.current) throw new Error(`A ${what} is already being read or loaded.`);
    if (fsBusyRef.current) {
      throw new Error('A footswitch change is in progress. Try again once it has finished.');
    }
    if (patchWritesRef.current > 0) {
      throw new Error('A patch is being written to the pedal. Try again once it has finished.');
    }
    irBusyRef.current = true;
    try {
      return await trackPatchWrite(async () => {
        await pauseNameLoading();
        const slots: UserIrSlotInfo[] = [];
        for (let slot = 0; slot < toneSlotCount(kind); slot++) {
          const read = await readIrName(slot, kind);
          if (!read) throw new Error(`The pedal did not answer when asked for its ${what} names.`);
          slots.push({ slot, name: read.name, flag: read.flag, empty: isToneSlotEmpty(kind, read.flag) });
          await wait(READ_GAP_MS);
        }
        setIrNames(new Map(slots.map((info) => [info.slot, info.name])), kind);
        return slots;
      });
    } finally {
      irBusyRef.current = false;
    }
  }, [pauseNameLoading, readIrName, setIrNames, trackPatchWrite]);

  const readUserIrSlots = useCallback((): Promise<UserIrSlotInfo[]> => {
    // Callers that ask while a read is running (React's dev double mount, a retry
    // click) share it instead of being refused.
    if (irReadRef.current) return irReadRef.current;
    const run = readToneSlotsNow('ir');
    irReadRef.current = run;
    const clear = () => { if (irReadRef.current === run) irReadRef.current = null; };
    run.then(clear, clear);
    return run;
  }, [readToneSlotsNow]);

  const readSnapToneSlots = useCallback((): Promise<ToneSlot[]> => {
    if (snapReadRef.current) return snapReadRef.current;
    const run = readToneSlotsNow('snaptone').then((infos) => (
      infos.map((info) => ({ slot: info.slot, name: info.name, filled: !info.empty }))
    ));
    snapReadRef.current = run;
    const clear = () => { if (snapReadRef.current === run) snapReadRef.current = null; };
    run.then(clear, clear);
    return run;
  }, [readToneSlotsNow]);

  const renameToneSlot = useCallback(async (
    kind: ToneKind, slot: number, name: string,
  ): Promise<ToneRenameResult> => {
    const where = kind === 'ir'
      ? `User IR slot ${slot + 1}`
      : `SnapTone ${slot < 5 ? 'AMP' : 'DST'} ${(slot % 5) + 1}`;
    const result = (
      status: ToneRenameResult['status'], message: string,
      nameNow: string | null, nameBefore: string | null,
    ): ToneRenameResult => ({ status, message, nameNow, nameBefore });
    const refuse = (message: string) => result('failed', message, null, null);
    const sentName = sanitizeIrName(name);
    if (!inputRef.current || !outputRef.current) {
      return refuse('The pedal is not connected, so nothing was sent.');
    }
    if (!Number.isInteger(slot) || slot < 0 || slot >= toneSlotCount(kind)) {
      return refuse(`There is no such slot (${slot + 1}). Nothing was sent.`);
    }
    if (!sentName) {
      return refuse('The name is empty. Use plain letters and numbers, up to 15 characters. Nothing was sent.');
    }
    if (irBusyRef.current) return refuse('Another User IR or SnapTone is still being read or loaded, so nothing was sent.');
    if (fsBusyRef.current) return refuse('A footswitch change is in progress, so nothing was sent. Try again once it has finished.');
    if (patchWritesRef.current > 0) {
      return refuse('A patch is being written to the pedal, so nothing was sent. Try again once it has finished.');
    }
    irBusyRef.current = true;
    let nameBefore: string | null = null;
    try {
      return await trackPatchWrite(async () => {
        await pauseNameLoading();
        const output = outputRef.current;
        if (!output) return refuse('The pedal is not connected, so nothing was sent.');

        const before = await readIrName(slot, kind);
        if (!before) {
          return refuse(`The pedal did not answer when asked what ${where} holds, so nothing was sent.`);
        }
        nameBefore = before.name;
        if (isToneSlotEmpty(kind, before.flag)) {
          return result('failed', `${where} is empty, so it cannot be renamed. Nothing was sent.`, before.name, before.name);
        }
        if (before.name === sentName) {
          return result('done', `${where} is already called "${sentName}". Nothing was sent.`, before.name, before.name);
        }

        suppressFxFor(TONE_RENAME_GAP_MS + 2 * IR_NAME_TIMEOUT_MS);
        output.send(buildToneRenameFrame(kind, slot, sentName));
        await wait(TONE_RENAME_GAP_MS);

        const after = await readIrName(slot, kind);
        if (!after) {
          setIrNames(new Map([[slot, sentName]]), kind);
          return result('done-unchecked',
            `The new name "${sentName}" was sent to ${where}, but the pedal did not answer when asked, so it could not be confirmed.`,
            null, nameBefore);
        }
        setIrNames(new Map([[slot, after.name]]), kind);
        if (after.name === sentName) {
          return result('done', `${where} is now "${after.name}" (read back from the pedal).`, after.name, nameBefore);
        }
        if (after.name === nameBefore) {
          return result('failed',
            `The pedal did not take the new name: ${where} still reads "${after.name}".`,
            after.name, nameBefore);
        }
        return result('failed',
          `The pedal stored a different name: ${where} reads "${after.name}" instead of "${sentName}".`,
          after.name, nameBefore);
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return result('failed', `Renaming failed (${reason}). ${where} may be unchanged.`, null, nameBefore);
    } finally {
      irBusyRef.current = false;
    }
    // suppressFxFor is a plain function over a stable ref, like muteEchoes' use.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [pauseNameLoading, readIrName, setIrNames, trackPatchWrite]);

  const uploadUserIr = useCallback(async (
    slot: number,
    name: string,
    samples: Int32Array,
    options: UserIrUploadOptions = {},
  ): Promise<UserIrUploadResult> => {
    const where = `slot ${slot + 1}`;
    const result = (
      status: UserIrUploadResult['status'], message: string,
      nameNow: string | null, nameBefore: string | null,
    ): UserIrUploadResult => ({ status, message, nameNow, nameBefore });
    const refuse = (message: string) => result('failed', message, null, null);
    if (!inputRef.current || !outputRef.current) {
      return refuse('The pedal is not connected, so nothing was sent.');
    }
    if (!Number.isInteger(slot) || slot < 0 || slot >= USER_IR_SLOTS) {
      return refuse(`There is no User IR slot ${slot + 1}; the pedal has ${USER_IR_SLOTS}. Nothing was sent.`);
    }
    if (irBusyRef.current) return refuse('Another User IR is still being read or loaded, so nothing was sent.');
    if (fsBusyRef.current) return refuse('A footswitch change is in progress, so nothing was sent. Try again once it has finished.');
    if (patchWritesRef.current > 0) {
      return refuse('A patch is being written to the pedal, so nothing was sent. Try again once it has finished.');
    }
    irBusyRef.current = true;
    let nameBefore: string | null = null;
    let restore: (() => void) | null = null;
    try {
      return await trackPatchWrite(async () => {
        const sentName = sanitizeIrName(name);
        const frames = buildUserIrFrames(slot, name, samples);
        await pauseNameLoading();
        const input = inputRef.current;
        const output = outputRef.current;
        if (!input || !output) return refuse('The pedal is not connected, so nothing was sent.');

        const before = await readIrName(slot);
        nameBefore = before ? before.name : null;

        // The 0x100B confirmation is listened for from before the first frame.
        let confirmation: { status: number } | null = null;
        let onConfirmation: (() => void) | null = null;
        const handler = (event: { data: unknown }) => {
          onMidiMessage(event);
          const data = getBytes(event.data);
          if (data[8] !== 0x12 || data[9] !== 0x0C) return;
          const parsed = parseIrResult(data);
          if (parsed && parsed.slot === slot) {
            confirmation = { status: parsed.status };
            onConfirmation?.();
          }
        };
        restore = () => {
          if (input.onmidimessage === handler) input.onmidimessage = onMidiMessage;
        };
        input.onmidimessage = handler;
        // Echoes of our own traffic stay out of the editor.
        suppressFxFor(frames.length * IR_FRAME_GAP_MS + IR_RESULT_WAIT_MS);

        let sent = 0;
        let aborted = false;
        for (const frame of frames) {
          if (options.signal?.aborted) { aborted = true; break; }
          output.send(frame);
          sent += 1;
          options.onProgress?.(sent, frames.length);
          await wait(IR_FRAME_GAP_MS);
        }

        // Reads below need the plain input handler back.
        const readNow = async (): Promise<string | null> => {
          restore?.();
          const read = await readIrName(slot);
          if (read) setIrNames(new Map([[slot, read.name]]));
          return read ? read.name : null;
        };

        if (aborted) {
          if (sent > 0) await wait(IR_DEAF_WAIT_MS); // the pedal ignores queries for a while
          const now = await readNow();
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

        if (!confirmation) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, IR_RESULT_WAIT_MS);
            onConfirmation = () => { clearTimeout(timer); resolve(); };
          });
        }
        const confirmed = confirmation as { status: number } | null;

        if (confirmed && confirmed.status !== 1) {
          const now = await readNow();
          const state = now === null
            ? "The pedal didn't answer when asked what the slot holds."
            : `It reads "${now}".`;
          return result('failed',
            `The pedal refused the IR (code ${confirmed.status}). Slot ${slot + 1} may be unchanged. ${state}`,
            now, nameBefore);
        }

        if (!confirmed) {
          await wait(IR_DEAF_WAIT_MS); // part of the data may have been lost: the pedal then ignores queries
          const now = await readNow();
          if (now !== null && now === sentName && nameBefore !== sentName) {
            return result('done-unchecked',
              `The pedal did not send its confirmation, but slot ${slot + 1} now reads "${now}", so the IR was stored.`,
              now, nameBefore);
          }
          const state = now === null
            ? 'The pedal did not answer when asked what the slot holds.'
            : `Slot ${slot + 1} still reads "${now}".`;
          return result('failed',
            `The pedal did not confirm the IR, so some of it may have been lost on the way. ${state} Try again.`,
            now, nameBefore);
        }

        const now = await readNow();
        if (now === null) {
          setIrNames(new Map([[slot, sentName]]));
          return result('done-unchecked',
            `The pedal confirmed the IR for slot ${slot + 1}, but its name could not be checked afterwards.`,
            null, nameBefore);
        }
        if (now === sentName) {
          return result('done', `Loaded into slot ${slot + 1} as "${now}".`, now, nameBefore);
        }
        return result('done-unchecked',
          `The pedal confirmed the IR for slot ${slot + 1}, but calls it "${now}" instead of "${sentName}".`,
          now, nameBefore);
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return result('failed',
        `Loading the IR failed (${reason}). ${where.charAt(0).toUpperCase()}${where.slice(1)} may be unchanged.`,
        null, nameBefore);
    } finally {
      (restore as (() => void) | null)?.();
      irBusyRef.current = false;
    }
    // suppressFxFor is a plain function over a stable ref, like muteEchoes' use.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [onMidiMessage, pauseNameLoading, readIrName, setIrNames, trackPatchWrite]);

  // SnapTones: same exchange as User IRs with records 0x1012 (name), 0x1013
  // (upload, 69 frames) and 0x1014 (result). The logic lives in snaptoneDevice.ts.

  /** One SnapTone name read, retried once. Callers hold irBusyRef. */
  const readSnapName = useCallback(async (slot: number): Promise<{ name: string; flag: number } | null> => {
    for (let attempt = 0; attempt < IR_NAME_ATTEMPTS; attempt++) {
      const input = inputRef.current;
      const output = outputRef.current;
      if (!input || !output) return null;
      try {
        const reply = waitForResponse(
          input,
          (d) => d[8] === 0x12 && d[9] === 0x1C && parseSnapToneNameReply(d)?.slot === slot,
          IR_NAME_TIMEOUT_MS,
          onMidiMessage,
        );
        reply.catch(() => undefined);
        output.send(buildSnapToneNameQuery(slot));
        const parsed = parseSnapToneNameReply(await reply);
        if (parsed) return { name: parsed.name, flag: parsed.flag };
      } catch {
        // no answer; try once more
      }
      await wait(READ_GAP_MS);
    }
    return null;
  }, [onMidiMessage]);

  /** Refuses (message) while another IR/SnapTone, footswitch or patch operation runs. */
  const busyReason = (): string | null => {
    if (!inputRef.current || !outputRef.current) return 'The pedal is not connected.';
    if (irBusyRef.current) return 'Another IR or SnapTone is still being read or loaded.';
    if (fsBusyRef.current) return 'A footswitch change is in progress. Try again once it has finished.';
    if (patchWritesRef.current > 0) return 'A patch is being written to the pedal. Try again once it has finished.';
    return null;
  };


  const uploadSnapTone = useCallback(async (
    slot: number,
    name: string,
    blob: Uint8Array,
    options: SnapToneUploadOptions = {},
  ): Promise<SnapToneUploadResult> => {
    const refuse = (message: string): SnapToneUploadResult =>
      ({ status: 'failed', message: `${message} Nothing was sent.`, nameNow: null, nameBefore: null });
    const problem = checkSnapToneUpload(slot, name, blob) ?? busyReason();
    if (problem) return refuse(problem);
    irBusyRef.current = true;
    let restore: (() => void) | null = null;
    try {
      return await trackPatchWrite(async () => {
        await pauseNameLoading();
        const input = inputRef.current;
        const output = outputRef.current;
        if (!input || !output) return refuse('The pedal is not connected.');
        const io: SnapToneIo = {
          send: (frame) => output.send(frame),
          wait,
          readName: async (s) => (await readSnapName(s))?.name ?? null,
          listenForResult: (s) => {
            let status: number | null = null;
            let notify: (() => void) | null = null;
            const handler = (event: { data: unknown }) => {
              onMidiMessage(event);
              const data = getBytes(event.data);
              if (data[8] !== 0x12 || data[9] !== 0x0C) return;
              const parsed = parseSnapToneResult(data);
              if (parsed && parsed.slot === s) { status = parsed.status; notify?.(); }
            };
            restore = () => { if (input.onmidimessage === handler) input.onmidimessage = onMidiMessage; };
            input.onmidimessage = handler;
            return {
              wait: (ms) => new Promise<number | null>((resolve) => {
                if (status !== null) { resolve(status); return; }
                const timer = setTimeout(() => resolve(status), ms);
                notify = () => { clearTimeout(timer); resolve(status); };
              }),
            };
          },
          // Echoes of our own traffic stay out of the editor.
          beforeSend: (n) => suppressFxFor(n * SNAPTONE_FRAME_GAP_MS + SNAPTONE_RESULT_WAIT_MS),
          afterSend: () => restore?.(),
        };
        return await runSnapToneUpload(io, slot, name, blob, options);
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return { status: 'failed', message: `Sending the SnapTone failed (${reason}). Slot ${slot + 1} may be unchanged.`, nameNow: null, nameBefore: null };
    } finally {
      (restore as (() => void) | null)?.();
      irBusyRef.current = false;
    }
    // suppressFxFor is a plain function over a stable ref, like muteEchoes' use.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [onMidiMessage, pauseNameLoading, readSnapName, trackPatchWrite]);

  // All send* helpers + device-callback setters come from useMidiSend (see
  // the top of the hook where `send` is instantiated). The return value at
  // the bottom spreads them onto the public API.

  // Track connection state for auto-reconnect
  useEffect(() => {
    if (status === 'connected') {
      wasConnectedRef.current = true;
      reconnectAttemptsRef.current = 0;
    }
  }, [status]);

  // Auto-reconnect when connection drops (USB replug, page navigation)
  useEffect(() => {
    if (status === 'disconnected' && wasConnectedRef.current && reconnectAttemptsRef.current < 3) {
      reconnectTimerRef.current = setTimeout(() => {
        reconnectAttemptsRef.current++;
        console.log(`[GP-200] auto-reconnect attempt ${reconnectAttemptsRef.current}/3`);
        connect();
      }, 2000);
    }
    return () => {
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    };
  }, [status, connect]);

  return {
    status, handshakeStep, errorMessage, deviceName, currentSlot, presetNames, slotGear, namesLoadProgress,
    namesSyncing,
    deviceInfo, currentPreset, userIrNames, deviceState, globalEq,
    connect, disconnect, loadPresetNames, syncPresetNames, refreshNames,
    pullPreset, readPatch, pushPreset, writePresetToSlot, saveToSlot, renameSlot,
    bulkApply, bulkApplyProgress, cancelBulkApply,
    // Send operations + device-callback registration are owned by useMidiSend.
    sendEffectChange: send.sendEffectChange,
    sendToggle: send.sendToggle,
    sendParamChange: send.sendParamChange,
    sendReorder: send.sendReorder,
    sendFxLoopMove: send.sendFxLoopMove,
    sendSlotChange: send.sendSlotChange,
    sendAuthor: send.sendAuthor,
    sendNote: send.sendNote,
    sendPatchVolume: send.sendPatchVolume,
    sendPatchPan: send.sendPatchPan,
    sendPatchTempo: send.sendPatchTempo,
    sendExpParamSelect: send.sendExpParamSelect,
    sendExpMinMax: send.sendExpMinMax,
    sendCtrlAssignment: send.sendCtrlAssignment,
    sendFsMode: send.sendFsMode,
    readFootswitchTables,
    writeFootswitchChanges,
    readUserIrSlots,
    readSnapToneSlots,
    renameToneSlot,
    uploadUserIr,
    uploadSnapTone,
    sendFsTarget: send.sendFsTarget,
    sendFsCombo: send.sendFsCombo,
    sendAutoCabMatch: send.sendAutoCabMatch,
    sendCC: send.sendCC,
    ccChannel: send.ccChannel,
    setCcChannel: send.setCcChannel,
    sendRawChunks: send.sendRawChunks,
    setOnDeviceChange: send.setOnDeviceChange,
    setOnDeviceToggle: send.setOnDeviceToggle,
    setOnDeviceEffectChange: send.setOnDeviceEffectChange,
    setOnDeviceParamChange: send.setOnDeviceParamChange,
    setOnFootswitch: send.setOnFootswitch,
    setOnExpPosition: send.setOnExpPosition,
    setOnLooperFrameTap: send.setOnLooperFrameTap,
  };
}
