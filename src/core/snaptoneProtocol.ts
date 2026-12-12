/**
 * SysEx records for SnapTone slots (0x1012 name, 0x1013 upload, 0x1014 result).
 * Layouts follow VLTN-Tone-Studio's protocol.mjs (GPL-3.0, credit VLTN-Tone-Studio).
 * Pure builders and parsers: nothing here talks to the pedal.
 */
import { SysExCodec } from './SysExCodec';
import { SNAPTONE, isSnapToneSlot } from './snaptone/container';
import { sanitizeIrName } from './userIr';

export const REC_SNAPTONE_NAME = 0x1012;
export const REC_SNAPTONE_UPLOAD = 0x1013;
export const REC_SNAPTONE_RESULT = 0x1014;
export const REC_SNAPTONE_RENAME = 0x1015;
const NAME_FIELD = 16;
/** Raw bytes per frame: 120 gives 254-byte frames, under Chromium's 256 cut. */
const CHUNK_BYTES = 120;

function tlv(type: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, type, true);
  dv.setUint16(2, data.length, true);
  out.set(data, 4);
  return out;
}

function checkSlot(slot: number): void {
  if (!isSnapToneSlot(slot)) throw new RangeError(`SnapTone slot must be 0 to ${SNAPTONE.SLOTS - 1}, got ${slot}`);
}

/** Plain byte sum, mod 2^32. */
export function byteSum(bytes: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < bytes.length; i++) s = (s + bytes[i]) >>> 0;
  return s;
}

/** The decoded 0x1013 record: {u16 slot, 2 zero, u32 sum of the blob field, name[16], blob zero-padded to 0x2000}. */
export function buildSnapToneUploadMessage(slot: number, name: string, blob: Uint8Array): Uint8Array {
  checkSlot(slot);
  if (blob.length > SNAPTONE.FIELD_SIZE) throw new RangeError(`SnapTone blob of ${blob.length} bytes exceeds ${SNAPTONE.FIELD_SIZE}`);
  const body = new Uint8Array(8 + NAME_FIELD + SNAPTONE.FIELD_SIZE);
  const dv = new DataView(body.buffer);
  dv.setUint16(0, slot, true);
  const clean = sanitizeIrName(name);
  for (let i = 0; i < clean.length; i++) body[8 + i] = clean.charCodeAt(i);
  const fieldAt = 8 + NAME_FIELD;
  body.set(blob, fieldAt);
  dv.setUint32(4, byteSum(body.subarray(fieldAt)), true);
  return tlv(REC_SNAPTONE_UPLOAD, body);
}

/** The upload cut into 254-byte frames (8220-byte message, 69 frames). */
export function buildSnapToneUploadFrames(slot: number, name: string, blob: Uint8Array): Uint8Array[] {
  const msg = buildSnapToneUploadMessage(slot, name, blob);
  const frames: Uint8Array[] = [];
  for (let off = 0; off < msg.length; off += CHUNK_BYTES) {
    frames.push(SysExCodec.buildFrame(0x12, msg.subarray(off, off + CHUNK_BYTES), off, msg.length));
  }
  return frames;
}

/** Name query for a SnapTone slot (same shape as the User IR query; to be confirmed on hardware). */
export function buildSnapToneNameQuery(slot: number): Uint8Array {
  checkSlot(slot);
  const data = new Uint8Array(24);
  const dv = new DataView(data.buffer);
  dv.setUint16(0, slot, true);
  dv.setUint16(2, 1, true);
  return SysExCodec.buildFrame(0x11, tlv(REC_SNAPTONE_NAME, data));
}

function findRecord(frames: Uint8Array | Uint8Array[], type: number): Uint8Array | null {
  const list = Array.isArray(frames) ? frames : [frames];
  if (list.length === 0) return null;
  for (const f of list) if (f.length < 14 || f[8] !== 0x12) return null;
  const decoded = SysExCodec.assembleChunks(list);
  let pos = 0;
  while (pos + 4 <= decoded.length) {
    const t = decoded[pos] | (decoded[pos + 1] << 8);
    const len = decoded[pos + 2] | (decoded[pos + 3] << 8);
    if (pos + 4 + len > decoded.length) return null;
    if (t === type) return decoded.subarray(pos + 4, pos + 4 + len);
    pos += 4 + len;
  }
  return null;
}

/** 0x1012 reply: {slot, flag, u32 sum, name[16]}. */
export function parseSnapToneNameReply(
  frames: Uint8Array | Uint8Array[],
): { slot: number; flag: number; sum: number; name: string } | null {
  const d = findRecord(frames, REC_SNAPTONE_NAME);
  if (!d || d.length < 8 + NAME_FIELD) return null;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  let name = '';
  for (let i = 0; i < NAME_FIELD && d[8 + i]; i++) name += String.fromCharCode(d[8 + i]);
  return { slot: dv.getUint16(0, true), flag: dv.getUint16(2, true), sum: dv.getUint32(4, true), name };
}

/** 0x1014 reply: {slot, status}; status 1 = stored. */
export function parseSnapToneResult(
  frames: Uint8Array | Uint8Array[],
): { slot: number; status: number; ok: boolean } | null {
  const d = findRecord(frames, REC_SNAPTONE_RESULT);
  if (!d || d.length < 4) return null;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const status = dv.getUint16(2, true);
  return { slot: dv.getUint16(0, true), status, ok: status === 1 };
}
