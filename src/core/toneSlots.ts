/**
 * The pedal's two kinds of stored tone: 20 User IR slots and 10 SnapTone slots
 * (SnapTone 0-4 sit in the AMP bank, 5-9 in the DST bank). Pure logic: no DOM,
 * no MIDI.
 *
 * The name query (0x1009 / 0x1012) and rename (0x100C / 0x1015) records follow
 * the protocol notes of VLTN-Tone-Studio (GPL-3.0, protocol.mjs and
 * session.mjs). The rename layout is NOT yet confirmed on a real pedal.
 */
import { SysExCodec } from './SysExCodec';
import { parseNameEntry, sanitizeIrName, tlv, USER_IR_NAME_MAX, USER_IR_SLOTS } from './userIr';

export const SNAPTONE_SLOTS = 10;

export type ToneKind = 'ir' | 'snaptone';

export interface ToneSlot {
  slot: number;
  name: string;
  filled: boolean;
}

export const TONE_DEFAULT_NAMES: Record<ToneKind, string> = { ir: 'User IR', snaptone: 'SnapTone' };
export const TONE_NAME_MAX = USER_IR_NAME_MAX;

const NAME_RECORD: Record<ToneKind, number> = { ir: 0x1009, snaptone: 0x1012 };
const RENAME_RECORD: Record<ToneKind, number> = { ir: 0x100C, snaptone: 0x1015 };
const EFFECT_BASE: Record<ToneKind, number> = { ir: 0x0A100000, snaptone: 0x0F000000 };

export function toneSlotCount(kind: ToneKind): number {
  return kind === 'ir' ? USER_IR_SLOTS : SNAPTONE_SLOTS;
}

/** SnapTone slots 0-4 are in the AMP bank, 5-9 in the DST bank. */
export function snapToneBank(slot: number): 'AMP' | 'DST' {
  return slot < 5 ? 'AMP' : 'DST';
}

/** The effect id a patch uses to select this slot. */
export function toneEffectId(kind: ToneKind, slot: number): number {
  return EFFECT_BASE[kind] + slot;
}

/**
 * Whether the pedal says a slot was never loaded. Confirmed on a real GP-200
 * (2026-12-12) for both kinds: flag 1 on a never-loaded slot, flag 0 once loaded.
 * A never-loaded User IR reads "User IR"; a never-loaded SnapTone reads an empty
 * name. (The name reply's `sum` read 0 for every slot there, filled or not.)
 */
export function isToneSlotEmpty(_kind: ToneKind, flag: number): boolean {
  return flag === 1;
}

function checkSlot(kind: ToneKind, slot: number): void {
  const count = toneSlotCount(kind);
  if (!Number.isInteger(slot) || slot < 0 || slot >= count) {
    throw new RangeError(`${TONE_DEFAULT_NAMES[kind]} slot must be 0 to ${count - 1}, got ${slot}`);
  }
}

/** Ask the pedal for the name stored in a slot (same layout for both kinds). */
export function buildToneNameQuery(kind: ToneKind, slot: number): Uint8Array {
  checkSlot(kind, slot);
  const data = new Uint8Array(24);
  const dv = new DataView(data.buffer);
  dv.setUint16(0, slot, true);
  dv.setUint16(2, 1, true);
  return SysExCodec.buildFrame(0x11, tlv(NAME_RECORD[kind], data));
}

/** The record {u16 slot, 2 zero bytes, 16 byte zero padded name}, sent as one cmd 0x12 frame. */
export function buildToneRenameFrame(kind: ToneKind, slot: number, name: string): Uint8Array {
  checkSlot(kind, slot);
  const clean = sanitizeIrName(name);
  if (!clean) throw new RangeError('The new name is empty.');
  const data = new Uint8Array(20);
  new DataView(data.buffer).setUint16(0, slot, true);
  for (let i = 0; i < clean.length; i++) data[4 + i] = clean.charCodeAt(i);
  return SysExCodec.buildFrame(0x12, tlv(RENAME_RECORD[kind], data));
}

export function parseToneNameReply(
  kind: ToneKind,
  frames: Uint8Array | Uint8Array[],
): { slot: number; flag: number; sum: number; name: string } | null {
  return parseNameEntry(frames, NAME_RECORD[kind]);
}
