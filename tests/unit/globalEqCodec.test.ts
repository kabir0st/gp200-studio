import { describe, expect, it } from 'vitest';
import { SysExCodec } from '@/core/SysExCodec';
import { isGlobalEqFrame, parseGlobalEqFrame } from '@/core/globalEq';

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(' ');

describe('buildGlobalEqWrite', () => {
  it('builds the exact 38 bytes for float 10 = 3.5', () => {
    const frame = SysExCodec.buildGlobalEqWrite(10, 3.5);
    expect(hex(frame)).toBe(
      'f0 21 25 7e 47 50 2d 32 12 0c 00 00 00 '
      + '00 05 01 00 00 08 00 00 00 0a 00 00 00 00 00 00 '
      + '00 00 00 00 06 00 04 00 f7',
    );
    expect(frame).toHaveLength(38);
  });

  it('decodes back to the TLV record: type, length, index, float', () => {
    const body = SysExCodec.nibbleDecode(SysExCodec.buildGlobalEqWrite(10, 3.5).subarray(13, 37));
    expect(hex(body)).toBe('05 10 08 00 0a 00 00 00 00 00 60 40');
    expect(new DataView(body.buffer).getFloat32(8, true)).toBe(3.5);
  });

  it('carries negative values and the highest index', () => {
    const body = SysExCodec.nibbleDecode(SysExCodec.buildGlobalEqWrite(30, -20).subarray(13, 37));
    expect(body[4]).toBe(30);
    expect(new DataView(body.buffer).getFloat32(8, true)).toBe(-20);
  });

  it('refuses an index outside 0..30 and a value that is not a number', () => {
    expect(() => SysExCodec.buildGlobalEqWrite(-1, 1)).toThrow(RangeError);
    expect(() => SysExCodec.buildGlobalEqWrite(31, 1)).toThrow(RangeError);
    expect(() => SysExCodec.buildGlobalEqWrite(1.5, 1)).toThrow(RangeError);
    expect(() => SysExCodec.buildGlobalEqWrite(1, Number.NaN)).toThrow(RangeError);
    expect(() => SysExCodec.buildGlobalEqWrite(1, Infinity)).toThrow(RangeError);
  });
});

describe('buildGlobalEqMaster', () => {
  it('builds the exact 30 bytes for on and off', () => {
    expect(hex(SysExCodec.buildGlobalEqMaster(true))).toBe(
      'f0 21 25 7e 47 50 2d 32 12 08 00 00 00 00 08 01 00 00 04 00 00 01 0e 00 00 00 01 00 00 f7',
    );
    expect(hex(SysExCodec.buildGlobalEqMaster(false))).toBe(
      'f0 21 25 7e 47 50 2d 32 12 08 00 00 00 00 08 01 00 00 04 00 00 01 0e 00 00 00 00 00 00 f7',
    );
  });

  it('decodes to a 0x1008 record, id 0x1e, value 1', () => {
    const body = SysExCodec.nibbleDecode(SysExCodec.buildGlobalEqMaster(true).subarray(13, 29));
    expect(hex(body)).toBe('08 10 04 00 1e 00 01 00');
  });
});

describe('isGlobalEqFrame', () => {
  it('knows a Global EQ write, and reads it back', () => {
    const frame = SysExCodec.buildGlobalEqWrite(12, 500);
    expect(isGlobalEqFrame(frame)).toBe(true);
    expect(parseGlobalEqFrame(frame)).toEqual({ index: 12, value: 500 });
  });

  it('is not fooled by an effect-change frame of the same size and sub byte', () => {
    const effect = SysExCodec.buildFrame(0x12, new Uint8Array([0x06, 0x00, 0x08, 0x00, 0x03, 0x00, 0x00, 0x00, 0x05, 0x00, 0x00, 0x0b]));
    expect(effect).toHaveLength(38);
    expect(effect[9]).toBe(0x0c);
    expect(isGlobalEqFrame(effect)).toBe(false);
  });

  it('is not fooled by other frames, short frames, a bad index or a bad length', () => {
    expect(isGlobalEqFrame(SysExCodec.buildGlobalEqMaster(true))).toBe(false);
    expect(isGlobalEqFrame(new Uint8Array([0xf0, 0xf7]))).toBe(false);
    expect(isGlobalEqFrame(new Uint8Array(0))).toBe(false);
    const big = SysExCodec.buildGlobalEqWrite(5, 1);
    big[17] = 3; // index nibbles -> 0x31 = 49
    big[18] = 1;
    expect(isGlobalEqFrame(big)).toBe(false);
    const wrongType = SysExCodec.buildGlobalEqWrite(5, 1);
    wrongType[16] = 4;
    expect(isGlobalEqFrame(wrongType)).toBe(false);
  });
});
