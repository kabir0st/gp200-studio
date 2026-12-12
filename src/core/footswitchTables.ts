// The GP-200's three footswitch tables (Patch / Stomp / User): what each of
// the 8 switches does on a tap and on a hold, plus the four two-switch combos.
//
// Wire format, verified on a real GP-200:
//  - Read: the connect-time state dump (0x12/0x4E, SysExCodec.parseStateDump)
//    holds three TLV records of type 0x100e, 40 bytes each, one per mode.
//    Payload: u16 LE mode (0 Patch, 1 Stomp, 2 User), 18 bytes this app never
//    touches (kept as read), then 20 action codes at payload[20].
//  - Code index: (fs-1)*2 + (0 tap | 1 hold) for 0..15 (FS1..FS8), then 16..19
//    are the dual-footswitch combos FS1+5, FS5+6, FS6+7, FS7+8. Source: Valeton
//    manual V1.8.0 (Footswitch Setting, Dual FS) and the pedal's own screen.
//  - The active mode is the u16 LE at payload[0x30] of the 0x1007 record.
//  - Write: one frame per changed code, SysExCodec.buildFsFunction.
//
// Pure module: no React, no MIDI. Reading and writing live in useMidiDevice.

import { SysExCodec, type DeviceStateDump } from './SysExCodec';
import { HOLD_MENU, TAP_MENU, fsActionLabel } from './deviceSettings';

export type FsModeIndex = 0 | 1 | 2;
export const FS_MODE_NAMES = ['Patch', 'Stomp', 'User'] as const;
export const FS_RECORD_COUNT = 20;

const FS_TABLE_TYPE = 0x100e;
const FS_TABLE_LENGTH = 40;
const FS_CODES_OFFSET = 20;
const GENERAL_TYPE = 0x1007;
const ACTIVE_MODE_OFFSET = 0x30;
const MODES: readonly FsModeIndex[] = [0, 1, 2];

export interface FsTable {
  mode: FsModeIndex;
  /** The record's 40 bytes as read, so nothing outside the codes is lost. */
  payload: Uint8Array;
  /** The 20 action codes, in record order. */
  codes: number[];
}

export interface FsTables {
  tables: Record<FsModeIndex, FsTable>;
  /** The mode the pedal is in right now, null if the dump did not say. */
  activeMode: FsModeIndex | null;
}

/** One code to change: `from` is what the pedal held, `to` what it should hold. */
export interface FsEdit {
  mode: FsModeIndex;
  record: number;
  from: number;
  to: number;
}

/** The outcome of writing edits to the pedal (see useMidiDevice.writeFootswitchChanges). */
export interface FsWriteResult {
  ok: boolean;
  /** What the pedal holds now; null if it could not be read. */
  tables: FsTables | null;
  /** The requested edits (plus any other record that differs) the pedal did not keep. */
  notLanded: FsEdit[];
  /** True when the old state was written back and confirmed; null when nothing needed rolling back. */
  rolledBack: boolean | null;
  message: string;
}

export type FsRecordInfo =
  | { kind: 'tap' | 'hold'; fs: number }
  | { kind: 'combo'; combo: number; label: string };

/** Valeton manual V1.8.0 (Footswitch Setting, Dual FS) and the pedal's own screen. */
export const FS_COMBO_LABELS = ['FS1 + FS5', 'FS5 + FS6', 'FS6 + FS7', 'FS7 + FS8'] as const;

export function describeFsRecord(record: number): FsRecordInfo {
  if (record < 16) {
    return { kind: record % 2 === 0 ? 'tap' : 'hold', fs: Math.floor(record / 2) + 1 };
  }
  const combo = record - 16;
  return { kind: 'combo', combo, label: FS_COMBO_LABELS[combo] ?? `Combo ${combo + 1}` };
}

export interface FsMenuItem {
  value: number;
  label: string;
  /** False for the current code of a slot when the menu does not offer it. */
  known: boolean;
}

function hexOf(code: number): string {
  return `0x${code.toString(16).padStart(2, '0')}`;
}

/**
 * The choices for one record. Tap and combo records use the tap menu, hold
 * records the hold menu. A current code the menu lacks (a code never seen, or
 * one the hold menu hides, such as CTRL in a hold slot) is appended with
 * known=false so it stays visible and selected instead of being rewritten.
 */
export function fsMenuFor(record: number, current: number): FsMenuItem[] {
  const base = describeFsRecord(record).kind === 'hold' ? HOLD_MENU : TAP_MENU;
  const items: FsMenuItem[] = base.map((value) => ({
    value, label: fsActionLabel(value), known: true,
  }));
  if (!base.includes(current)) {
    const label = fsActionLabel(current);
    items.push({
      value: current,
      label: label.startsWith('0x') ? `Unknown (${hexOf(current)})` : label,
      known: false,
    });
  }
  return items;
}

/** The three tables and the active mode, or null if any table is missing or malformed. */
export function parseFsTables(dump: DeviceStateDump | null | undefined): FsTables | null {
  const records = dump?.records;
  if (!records) return null;

  const found: Partial<Record<FsModeIndex, FsTable>> = {};
  for (const record of records) {
    if (record.type !== FS_TABLE_TYPE) continue;
    if (record.data.length !== FS_TABLE_LENGTH) return null;
    const mode = record.data[0] | (record.data[1] << 8);
    if (mode > 2 || found[mode as FsModeIndex]) return null;
    found[mode as FsModeIndex] = {
      mode: mode as FsModeIndex,
      payload: record.data.slice(),
      codes: Array.from(record.data.subarray(FS_CODES_OFFSET, FS_CODES_OFFSET + FS_RECORD_COUNT)),
    };
  }
  const { 0: patch, 1: stomp, 2: user } = found;
  if (!patch || !stomp || !user) return null;

  let activeMode: FsModeIndex | null = null;
  const general = records.find((record) => record.type === GENERAL_TYPE);
  if (general && general.data.length >= ACTIVE_MODE_OFFSET + 2) {
    const value = general.data[ACTIVE_MODE_OFFSET] | (general.data[ACTIVE_MODE_OFFSET + 1] << 8);
    if (value <= 2) activeMode = value as FsModeIndex;
  }
  return { tables: { 0: patch, 1: stomp, 2: user }, activeMode };
}

/** The codes `draft` changes relative to `base`, in mode then record order. */
export function diffFsTables(base: FsTables, draft: Record<FsModeIndex, number[]>): FsEdit[] {
  const edits: FsEdit[] = [];
  for (const mode of MODES) {
    for (let record = 0; record < FS_RECORD_COUNT; record++) {
      const from = base.tables[mode].codes[record];
      const to = draft[mode]?.[record];
      if (to === undefined || to === from) continue;
      edits.push({ mode, record, from, to });
    }
  }
  return edits;
}

/** Every record where `actual` is not what was `expected`; from = expected, to = actual. */
export function verifyFsTables(
  expected: Record<FsModeIndex, number[]>,
  actual: FsTables,
): FsEdit[] {
  const mismatches: FsEdit[] = [];
  for (const mode of MODES) {
    for (let record = 0; record < FS_RECORD_COUNT; record++) {
      const from = expected[mode][record];
      const to = actual.tables[mode].codes[record];
      if (from !== to) mismatches.push({ mode, record, from, to });
    }
  }
  return mismatches;
}

/** The frame that sets `edit.to` into its record. */
export function fsEditFrame(edit: FsEdit): Uint8Array {
  return SysExCodec.buildFsFunction(edit.mode, edit.record, edit.to);
}
