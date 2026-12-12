import { describe, it, expect } from 'vitest';
import { SysExCodec } from '@/core/SysExCodec';
import { SNAPTONE, buildSnapTone } from '@/core/snaptone/container';
import {
  buildSnapToneNameQuery, buildSnapToneUploadFrames, buildSnapToneUploadMessage, byteSum,
  parseSnapToneNameReply, parseSnapToneResult,
} from '@/core/snaptoneProtocol';

const blob = () => buildSnapTone({
  biquadA: { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 },
  biquadB: { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 },
  curve: [1, 2, 3, 4],
  arr1: new Float32Array(128).fill(0.25),
  arr2: new Float32Array(1024).fill(-0.5),
});

function tlv(type: number, data: number[]): Uint8Array {
  return Uint8Array.from([type & 0xff, type >> 8, data.length & 0xff, data.length >> 8, ...data]);
}
const reply = (type: number, data: number[]) => [SysExCodec.buildFrame(0x12, tlv(type, data), 0, 4 + data.length)];

describe('buildSnapToneUploadMessage', () => {
  it('lays out slot, sum, name and the zero-padded blob', () => {
    const b = blob();
    const msg = buildSnapToneUploadMessage(3, 'My Amp', b);
    expect(msg.length).toBe(4 + 8 + 16 + 0x2000);
    const dv = new DataView(msg.buffer);
    expect(dv.getUint16(0, true)).toBe(0x1013);
    expect(dv.getUint16(2, true)).toBe(8 + 16 + 0x2000);
    expect(dv.getUint16(4, true)).toBe(3);
    expect(dv.getUint16(6, true)).toBe(0);
    const field = msg.subarray(4 + 24);
    expect(dv.getUint32(8, true)).toBe(byteSum(field));
    expect(dv.getUint32(8, true)).toBe(byteSum(b));
    expect(Array.from(field.subarray(0, b.length))).toEqual(Array.from(b));
    expect(field.subarray(b.length).every((v) => v === 0)).toBe(true);
    expect(String.fromCharCode(...msg.subarray(12, 18))).toBe('My Amp');
  });

  it('rejects bad slots and oversized blobs', () => {
    expect(() => buildSnapToneUploadMessage(10, 'x', blob())).toThrow(RangeError);
    expect(() => buildSnapToneUploadMessage(0, 'x', new Uint8Array(SNAPTONE.FIELD_SIZE + 1))).toThrow(RangeError);
  });

  it('sanitizes the name to the 15-character ASCII field', () => {
    const msg = buildSnapToneUploadMessage(0, 'A very long name indeed é', blob());
    expect(msg[12 + 15]).toBe(0);
    expect(String.fromCharCode(...msg.subarray(12, 12 + 15)).trim()).toBe('A very long nam');
  });
});

describe('buildSnapToneUploadFrames', () => {
  it('cuts 8220 bytes into 69 frames of at most 254 bytes that reassemble exactly', () => {
    const frames = buildSnapToneUploadFrames(1, 'Amp', blob());
    const msg = buildSnapToneUploadMessage(1, 'Amp', blob());
    expect(frames.length).toBe(Math.ceil(msg.length / 120));
    expect(frames.length).toBe(69);
    for (const f of frames) {
      expect(f.length).toBeLessThanOrEqual(254);
      expect(f[0]).toBe(0xf0);
      expect(f[f.length - 1]).toBe(0xf7);
    }
    expect(frames[0].length).toBe(254);
    expect(Array.from(SysExCodec.assembleChunks(frames))).toEqual(Array.from(msg));
  });
});

describe('replies and queries', () => {
  it('builds a name query frame', () => {
    const q = buildSnapToneNameQuery(2);
    expect(q[8]).toBe(0x11);
    expect(q.length).toBeLessThanOrEqual(254);
    expect(() => buildSnapToneNameQuery(10)).toThrow(RangeError);
  });

  it('parses a 0x1012 name reply', () => {
    const name = Array.from('Fender').map((c) => c.charCodeAt(0));
    const data = [4, 0, 0, 0, 0x78, 0x56, 0x34, 0x12, ...name, ...new Array(10).fill(0)];
    expect(parseSnapToneNameReply(reply(0x1012, data))).toEqual({ slot: 4, flag: 0, sum: 0x12345678, name: 'Fender' });
    expect(parseSnapToneNameReply(reply(0x1012, [1, 2]))).toBeNull();
    expect(parseSnapToneNameReply(reply(0x1014, data))).toBeNull();
    expect(parseSnapToneNameReply([])).toBeNull();
  });

  it('parses a 0x1014 result', () => {
    expect(parseSnapToneResult(reply(0x1014, [2, 0, 1, 0, 0, 0, 0, 0]))).toEqual({ slot: 2, status: 1, ok: true });
    expect(parseSnapToneResult(reply(0x1014, [2, 0, 0, 0, 0, 0, 0, 0]))).toEqual({ slot: 2, status: 0, ok: false });
    expect(parseSnapToneResult(reply(0x1014, [2]))).toBeNull();
    expect(parseSnapToneResult(new Uint8Array(3))).toBeNull();
  });
});
