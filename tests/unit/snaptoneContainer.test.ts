import { describe, it, expect } from 'vitest';
import {
  SNAPTONE, buildSnapTone, crc16Modbus, parseSnapTone, snapToneFxid, toGp200SnapTone,
  validateGp200SnapTone, validateSnapTone, type SnapToneParams,
} from '@/core/snaptone/container';

function params(n2 = 1024): SnapToneParams {
  const arr1 = new Float32Array(128).map((_, i) => Math.fround(Math.sin(i) / (1 + i)));
  const arr2 = new Float32Array(n2).map((_, i) => Math.fround(Math.cos(i * 0.3) / (1 + i)));
  return {
    biquadA: { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 },
    biquadB: { b0: 0.996, b1: -1.992, b2: 0.996, a1: -1.9925, a2: 0.9926 },
    curve: [0.04, 0.05, 61.5, 50.25],
    arr1, arr2,
  };
}

describe('crc16Modbus', () => {
  it('matches the check value and empty input', () => {
    expect(crc16Modbus(new TextEncoder().encode('123456789'))).toBe(0x4b37);
    expect(crc16Modbus(new Uint8Array(0))).toBe(0xffff);
  });
});

describe('buildSnapTone / parseSnapTone', () => {
  it('builds a valid 0x1288 GP-200 blob that round-trips', () => {
    const p = params();
    const blob = buildSnapTone(p);
    expect(blob.length).toBe(SNAPTONE.GP200_SIZE);
    expect(validateGp200SnapTone(blob)).toBeNull();
    const back = parseSnapTone(blob);
    expect(back.biquadB.a2).toBeCloseTo(0.9926, 6);
    expect(back.curve).toEqual(p.curve.map(Math.fround));
    expect(Array.from(back.arr1)).toEqual(Array.from(p.arr1));
    expect(Array.from(back.arr2)).toEqual(Array.from(p.arr2));
  });

  it('stores the CRC big-endian at bytes 8-9 over [0x0C, size)', () => {
    const blob = buildSnapTone(params());
    const crc = crc16Modbus(blob.subarray(12));
    expect(blob[8]).toBe(crc >> 8);
    expect(blob[9]).toBe(crc & 0xff);
    expect(Array.from(blob.subarray(0, 4))).toEqual([0x56, 0x54, 0x53, 0x49]);
  });

  it('writes the array table in floats and widened float64 biquads', () => {
    const blob = buildSnapTone(params(200));
    const dv = new DataView(blob.buffer);
    expect([dv.getUint32(0x78, true), dv.getUint32(0x7c, true)]).toEqual([0, 128]);
    expect([dv.getUint32(0x80, true), dv.getUint32(0x84, true)]).toEqual([128, 200]);
    expect(dv.getUint32(0x14, true)).toBe(0x1200);
    expect(dv.getFloat64(0x18, true)).toBe(1);
    expect(dv.getFloat64(0x40, true)).toBe(Math.fround(0.996));
  });

  it('builds and parses the 2048-tap clone form', () => {
    const blob = buildSnapTone(params(2048), { clone: true });
    expect(blob.length).toBe(SNAPTONE.CLONE_SIZE);
    expect(validateSnapTone(blob)).toBeNull();
    expect(validateGp200SnapTone(blob)).not.toBeNull();
    expect(parseSnapTone(blob).arr2.length).toBe(2048);
  });

  it('rejects out-of-range arrays', () => {
    const p = params();
    expect(() => buildSnapTone({ ...p, arr2: new Float32Array(1025) })).toThrow(RangeError);
    expect(() => buildSnapTone({ ...p, arr1: new Float32Array(129) })).toThrow(RangeError);
    expect(() => buildSnapTone({ ...p, arr2: new Float32Array(0) })).toThrow(RangeError);
    expect(() => buildSnapTone({ ...p, arr2: new Float32Array(2049) }, { clone: true })).toThrow(RangeError);
  });
});

describe('validate', () => {
  it('names the problem', () => {
    const good = buildSnapTone(params());
    expect(validateSnapTone(new Uint8Array(10))).toMatch(/too short/);
    const bad = good.slice(); bad[0] = 0;
    expect(validateSnapTone(bad)).toMatch(/VTSI/);
    const crc = good.slice(); crc[0x100] ^= 1;
    expect(validateSnapTone(crc)).toMatch(/CRC/);
    const size = good.slice(); new DataView(size.buffer).setUint32(4, 99999, true);
    expect(validateSnapTone(size)).toMatch(/size field/);
    const ver = good.slice(); ver[0x13] = 1;
    expect(validateSnapTone(ver)).toMatch(/type 0/);
    expect(() => parseSnapTone(crc)).toThrow(/CRC/);
  });

  it('flags a GP-200 blob with an over-long arr2', () => {
    const cut = buildSnapTone(params());
    const dv = new DataView(cut.buffer);
    dv.setUint32(0x7c, 100, true); // arr1 shortened so a 1028-tap arr2 still fits the 0x1200 data
    dv.setUint32(0x80, 100, true);
    dv.setUint32(0x84, 1028, true);
    const crc = crc16Modbus(cut.subarray(12));
    cut[8] = crc >> 8; cut[9] = crc & 0xff;
    expect(validateSnapTone(cut)).toBeNull();
    expect(validateGp200SnapTone(cut)).toMatch(/1024/);
  });
});

describe('toGp200SnapTone', () => {
  it('cuts a clone to 0x1288, caps arr2 at 1024 taps and redoes the CRC', () => {
    const p = params(2048);
    const clone = buildSnapTone(p, { clone: true });
    const cut = toGp200SnapTone(clone);
    expect(cut.length).toBe(SNAPTONE.GP200_SIZE);
    expect(validateGp200SnapTone(cut)).toBeNull();
    const back = parseSnapTone(cut);
    expect(back.arr2.length).toBe(1024);
    expect(Array.from(back.arr2)).toEqual(Array.from(p.arr2.slice(0, 1024)));
    expect(Array.from(back.arr1)).toEqual(Array.from(p.arr1));
    expect(clone.length).toBe(SNAPTONE.CLONE_SIZE); // input untouched
  });

  it('returns a copy of a blob that is already GP-200 sized', () => {
    const blob = buildSnapTone(params(300));
    const same = toGp200SnapTone(blob);
    expect(same).toEqual(blob);
    expect(same).not.toBe(blob);
  });

  it('throws on a broken clone', () => {
    const clone = buildSnapTone(params(2048), { clone: true });
    clone[0x200] ^= 0xff;
    expect(() => toGp200SnapTone(clone)).toThrow(/CRC/);
  });
});

describe('slots', () => {
  it('maps slots to fxids', () => {
    expect(snapToneFxid(0)).toBe(0x0f000000);
    expect(snapToneFxid(4)).toBe(0x0f000004);
    expect(snapToneFxid(9)).toBe(0x0f000009);
    expect(() => snapToneFxid(10)).toThrow(RangeError);
    expect(() => snapToneFxid(-1)).toThrow(RangeError);
    expect(() => snapToneFxid(1.5)).toThrow(RangeError);
  });
});
