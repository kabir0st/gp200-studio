/**
 * SnapTone ("VTSI") container for the Valeton GP-200: parse, build, validate and
 * cut to the GP-200 size.
 *
 * Container knowledge follows VLTN-Tone-Studio's snaptone.mjs (GPL-3.0, credit
 * VLTN-Tone-Studio) and was re-checked byte by byte against two 8840-byte
 * Valeton Suite clones (analysis only, not shipped). Pure logic, no imports, so
 * node can run it directly (scripts/snaptone-analyze.ts).
 *
 * Layout (little-endian), as measured:
 *   0x00  "VTSI"
 *   0x04  u32 total size
 *   0x08  u16 CRC-16/MODBUS over [0x0C, size), stored BIG-endian (bytes 8,9)
 *   0x0A..0x11  zero in both clones (not interpreted)
 *   0x12  u8 type (0)   0x13 u8 version (0)
 *   0x14  u32 float-data length in bytes (clone 0x2200, GP-200 0x1200)
 *   0x18  five float64: "biquad A" b0 b1 b2 a1 a2 (clones: 1,0,0,0,0 = identity)
 *   0x40  five float64: "biquad B" b0 b1 b2 a1 a2 (clones: a ~20 Hz high-pass)
 *         The float64 values are float32 values widened (low 29 mantissa bits 0).
 *   0x68  four float32 "curve" numbers (meaning unknown)
 *   0x78  arr1 {u32 offset, u32 count}   offset and count are in FLOATS
 *   0x80  arr2 {u32 offset, u32 count}   offset is relative to 0x88
 *   0x88  float32 data: arr1 (128 taps) then arr2 (clone 2048, GP-200 <= 1024)
 * Nothing lies in the gaps and nothing follows the data in the clones (checked).
 */

export const SNAPTONE = Object.freeze({
  MAGIC: 0x49535456, // "VTSI" as u32 LE
  HEADER_SIZE: 0x88,
  CLONE_SIZE: 0x2288,
  CLONE_FLOAT_BYTES: 0x2200,
  /** GP-200: arr1 (128 floats) + arr2 capped at 1024 taps. */
  GP200_FLOAT_BYTES: 0x1200,
  GP200_SIZE: 0x88 + 0x1200,
  ARR1_TAPS: 128,
  ARR2_MAX: 1024,
  /** Size of the blob field in record 0x1013. */
  FIELD_SIZE: 0x2000,
  SLOTS: 10,
  FXID_BASE: 0x0f000000,
});

/** Biquad coefficients, y = b0 x + b1 x1 + b2 x2 - a1 y1 - a2 y2 (a0 = 1). */
export interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

export interface SnapToneParams {
  biquadA: BiquadCoeffs;
  biquadB: BiquadCoeffs;
  /** Four float32 at 0x68. Meaning unknown. */
  curve: [number, number, number, number];
  arr1: Float32Array;
  arr2: Float32Array;
}

const BIQUAD_A_AT = 0x18;
const BIQUAD_B_AT = 0x40;
const CURVE_AT = 0x68;
const ARR1_AT = 0x78;
const ARR2_AT = 0x80;

/** CRC-16/MODBUS (reflected 0xA001, init 0xFFFF). crc16Modbus("123456789") === 0x4B37. */
export function crc16Modbus(bytes: ArrayLike<number>): number {
  let crc = 0xffff;
  for (let n = 0; n < bytes.length; n++) {
    crc ^= bytes[n];
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

function dvOf(b: Uint8Array): DataView {
  return new DataView(b.buffer, b.byteOffset, b.byteLength);
}

function readBiquad(dv: DataView, at: number): BiquadCoeffs {
  const f = (i: number) => dv.getFloat64(at + 8 * i, true);
  return { b0: f(0), b1: f(1), b2: f(2), a1: f(3), a2: f(4) };
}

function writeBiquad(dv: DataView, at: number, q: BiquadCoeffs): void {
  [q.b0, q.b1, q.b2, q.a1, q.a2].forEach((v, i) => dv.setFloat64(at + 8 * i, Math.fround(v), true));
}

/** Why a blob is not a usable SnapTone, or null when it is (clone or GP-200 size). */
export function validateSnapTone(blob: Uint8Array): string | null {
  if (blob.length < SNAPTONE.HEADER_SIZE) return `SnapTone data is too short (${blob.length} bytes)`;
  const dv = dvOf(blob);
  if (dv.getUint32(0, true) !== SNAPTONE.MAGIC) return 'SnapTone data does not start with VTSI';
  const size = dv.getUint32(4, true);
  if (size < SNAPTONE.HEADER_SIZE || size > blob.length) return `SnapTone size field ${size} does not fit ${blob.length} bytes`;
  if (blob[0x12] !== 0 || blob[0x13] !== 0) return 'SnapTone data is not type 0, version 0';
  const crc = (blob[8] << 8) | blob[9];
  if (crc16Modbus(blob.subarray(12, size)) !== crc) return 'SnapTone CRC-16 mismatch';
  const dataLen = dv.getUint32(0x14, true);
  if (SNAPTONE.HEADER_SIZE + dataLen > size) return 'SnapTone float-data length runs past the blob';
  const [o1, c1, o2, c2] = [dv.getUint32(ARR1_AT, true), dv.getUint32(ARR1_AT + 4, true), dv.getUint32(ARR2_AT, true), dv.getUint32(ARR2_AT + 4, true)];
  if (4 * (o1 + c1) > dataLen || 4 * (o2 + c2) > dataLen) return 'SnapTone array runs past the float data';
  if (c1 === 0 || c2 === 0) return 'SnapTone array is empty';
  return null;
}

/** Why a blob cannot be uploaded to a GP-200 (exactly 0x1288 bytes), or null. */
export function validateGp200SnapTone(blob: Uint8Array): string | null {
  const err = validateSnapTone(blob);
  if (err) return err;
  const dv = dvOf(blob);
  if (blob.length !== SNAPTONE.GP200_SIZE || dv.getUint32(4, true) !== SNAPTONE.GP200_SIZE) return `a GP-200 SnapTone is ${SNAPTONE.GP200_SIZE} bytes`;
  if (dv.getUint32(0x14, true) !== SNAPTONE.GP200_FLOAT_BYTES) return 'SnapTone float-data length is wrong';
  if (dv.getUint32(ARR2_AT + 4, true) > SNAPTONE.ARR2_MAX) return 'SnapTone impulse response is longer than 1024 taps';
  return null;
}

/** Parse a full 0x2288 clone or a 0x1288 GP-200 blob. Throws with the reason when invalid. */
export function parseSnapTone(blob: Uint8Array): SnapToneParams {
  const err = validateSnapTone(blob);
  if (err) throw new Error(err);
  const dv = dvOf(blob);
  const base = SNAPTONE.HEADER_SIZE;
  const arr = (at: number): Float32Array => {
    const off = dv.getUint32(at, true);
    const count = dv.getUint32(at + 4, true);
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) out[i] = dv.getFloat32(base + 4 * (off + i), true);
    return out;
  };
  return {
    biquadA: readBiquad(dv, BIQUAD_A_AT),
    biquadB: readBiquad(dv, BIQUAD_B_AT),
    curve: [0, 1, 2, 3].map((i) => dv.getFloat32(CURVE_AT + 4 * i, true)) as SnapToneParams['curve'],
    arr1: arr(ARR1_AT),
    arr2: arr(ARR2_AT),
  };
}

function finishCrc(out: Uint8Array): void {
  const crc = crc16Modbus(out.subarray(12, out.length));
  out[8] = crc >> 8;
  out[9] = crc & 0xff;
}

/**
 * Build a blob from params. Default is the GP-200 form (arr1 128 taps, arr2 up to
 * 1024); `clone: true` writes the 2048-tap 0x2288 form. arr1 is zero-padded or must
 * be at most 128 taps; arr2 longer than the form allows is an error (cut it yourself).
 */
export function buildSnapTone(p: SnapToneParams, opts: { clone?: boolean } = {}): Uint8Array {
  const arr2Max = opts.clone ? 2048 : SNAPTONE.ARR2_MAX;
  if (p.arr1.length === 0 || p.arr1.length > SNAPTONE.ARR1_TAPS) throw new RangeError(`arr1 must hold 1..${SNAPTONE.ARR1_TAPS} taps, got ${p.arr1.length}`);
  if (p.arr2.length === 0 || p.arr2.length > arr2Max) throw new RangeError(`arr2 must hold 1..${arr2Max} taps, got ${p.arr2.length}`);
  const gp200 = !opts.clone;
  // GP-200 form always carries the fixed 0x1200 bytes of float data (zero padded); the clone form 0x2200.
  const dataBytes = gp200 ? SNAPTONE.GP200_FLOAT_BYTES : SNAPTONE.CLONE_FLOAT_BYTES;
  const out = new Uint8Array(SNAPTONE.HEADER_SIZE + dataBytes);
  const dv = dvOf(out);
  dv.setUint32(0, SNAPTONE.MAGIC, true);
  dv.setUint32(4, out.length, true);
  dv.setUint32(0x14, dataBytes, true);
  writeBiquad(dv, BIQUAD_A_AT, p.biquadA);
  writeBiquad(dv, BIQUAD_B_AT, p.biquadB);
  p.curve.forEach((v, i) => dv.setFloat32(CURVE_AT + 4 * i, v, true));
  dv.setUint32(ARR1_AT, 0, true);
  dv.setUint32(ARR1_AT + 4, SNAPTONE.ARR1_TAPS, true);
  dv.setUint32(ARR2_AT, SNAPTONE.ARR1_TAPS, true);
  dv.setUint32(ARR2_AT + 4, p.arr2.length, true);
  p.arr1.forEach((v, i) => dv.setFloat32(SNAPTONE.HEADER_SIZE + 4 * i, v, true));
  p.arr2.forEach((v, i) => dv.setFloat32(SNAPTONE.HEADER_SIZE + 4 * (SNAPTONE.ARR1_TAPS + i), v, true));
  finishCrc(out);
  return out;
}

/**
 * Clone blob (0x2288) -> GP-200 blob (0x1288): header plus the first 0x1200 bytes of
 * float data, size / data length / arr2 count patched (arr2 capped at 1024), CRC redone.
 * A blob that already is a valid GP-200 blob is returned as a copy.
 */
export function toGp200SnapTone(blob: Uint8Array): Uint8Array {
  if (!validateGp200SnapTone(blob)) return blob.slice();
  const err = validateSnapTone(blob);
  if (err) throw new Error(`Not a SnapTone clone: ${err}`);
  const dv0 = dvOf(blob);
  if (dv0.getUint32(0x14, true) < SNAPTONE.GP200_FLOAT_BYTES || blob.length < SNAPTONE.GP200_SIZE) throw new Error('Not a SnapTone clone: float data is too short');
  const out = blob.slice(0, SNAPTONE.GP200_SIZE);
  const dv = dvOf(out);
  dv.setUint32(4, SNAPTONE.GP200_SIZE, true);
  dv.setUint32(0x14, SNAPTONE.GP200_FLOAT_BYTES, true);
  dv.setUint32(ARR2_AT + 4, Math.min(dv.getUint32(ARR2_AT + 4, true), SNAPTONE.ARR2_MAX), true);
  finishCrc(out);
  return out;
}

export const isSnapToneSlot = (slot: number): boolean => Number.isInteger(slot) && slot >= 0 && slot < SNAPTONE.SLOTS;

/** fxid of SnapTone slot 0..9 (0-4 AMP SnapTone 1-5, 5-9 DST SnapTone 6-10). */
export function snapToneFxid(slot: number): number {
  if (!isSnapToneSlot(slot)) throw new RangeError(`SnapTone slot must be 0..${SNAPTONE.SLOTS - 1}, got ${slot}`);
  return SNAPTONE.FXID_BASE + slot;
}
