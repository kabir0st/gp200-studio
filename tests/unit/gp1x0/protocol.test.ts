import { describe, expect, it } from 'vitest';
import {
  CMD,
  CONTROL,
  DANGEROUS,
  FACTORY_RESET,
  P,
  Reassembler,
  ack,
  crc8,
  decodeFrame,
  decodeMessage,
  decodeParam,
  decodePresetNames,
  encodeMessage,
  encodeSetRecord,
  hello,
  nameField,
  nextSeq,
  packetize,
  query,
  readPatch,
  resendRequest,
  setBlockOn,
  setKnobs,
  setModel,
  setParam,
  u32le,
  type PacketFrame,
} from '@/gp1x0';
import { MockPedal } from '@/gp1x0';
import { FRAMES } from './vectors';

const hex = (b: ArrayLike<number>): string => Buffer.from(Uint8Array.from(b)).toString('hex');
const bytes = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h, 'hex'));
/** The logical message carried by a single-packet frame. */
const messageOf = (frameHex: string): Uint8Array => {
  const f = decodeFrame(bytes(frameHex));
  if (!f || f.kind !== 'packet') throw new Error('not a packet');
  return f.data;
};

describe('gp1x0 protocol', () => {
  it('crc8 is CRC-8 poly 0x31, init 0 (check value of 123456789)', () => {
    expect(crc8(Buffer.from('123456789'))).toBe(0xa2);
  });

  it("hello, ACK and the pedal's replies decode as control frames", () => {
    const [hostHello, pedalHello, , pedalAck] = FRAMES.connect;
    expect(hex(hello())).toBe(hostHello);
    const f = decodeFrame(bytes(pedalHello ?? ''));
    expect(f).toMatchObject({ kind: 'control', type: CONTROL.HELLO_REPLY, arg: 3, seq: 0, index: 0 });
    expect(hex(ack(0))).toBe(pedalAck);
    expect(hex(ack(1))).toBe(FRAMES.connect[5]);
  });

  it('a frame with a wrong check byte or a non-nibble data byte is refused', () => {
    const good = bytes(FRAMES.connect[2] ?? '');
    const badCheck = good.slice();
    badCheck[2] = (badCheck[2] ?? 0) ^ 1;
    expect(decodeFrame(badCheck)).toBeNull();
    const badNibble = good.slice();
    badNibble[12] = 0x10;
    expect(decodeFrame(badNibble)).toBeNull();
  });

  it('queries are built byte for byte like Suite', () => {
    expect(hex(packetize(query(CMD.STATE), 0)[0] ?? [])).toBe(FRAMES.connect[2]);
    // the edit-buffer read of usb-connect (slot 0xFFFF, mode 1) and a select (slot 102, mode 0)
    expect([...readPatch(0xffff, false).subarray(8)]).toEqual([0x11, 0x30, 2, 0, 0xff, 0xff, 1]);
    expect([...readPatch(102, true).subarray(8)]).toEqual([0x11, 0x30, 2, 0, 0x66, 0, 0]);
  });

  it('live edits are built byte for byte like Suite', () => {
    expect(hex(setParam(8, 0, 0x01000004, 19))).toBe(hex(messageOf(FRAMES.paramModDepth19)));
    expect(hex(setModel(9, 0x0b00001d))).toBe(hex(messageOf(FRAMES.modelDly)));
    expect(hex(setBlockOn(3, false))).toBe(hex(messageOf(FRAMES.blockNsOff)));
    expect(hex(setKnobs([0, 0x0d, 4]))).toBe(hex(messageOf(FRAMES.knobsPreBpmAmp)));
  });

  it('frames carry the message number Suite used', () => {
    expect(hex(packetize(setParam(8, 0, 0x01000004, 19), 118)[0] ?? [])).toBe(FRAMES.paramModDepth19);
    expect(hex(packetize(setKnobs([0, 0x0d, 4]), 101)[0] ?? [])).toBe(FRAMES.knobsPreBpmAmp);
  });

  it('a param report decodes to model, value, module and param', () => {
    const m = decodeMessage(messageOf(FRAMES.paramModDepth19));
    expect(m).not.toBeNull();
    expect(decodeParam(m?.payload ?? new Uint8Array())).toEqual({ fxid: 0x01000004, value: 19, block: 8, param: 0 });
  });

  it('a multi-packet message reassembles and re-encodes exactly (the pedal numbers its packets from 1)', () => {
    const prst = new MockPedal().presets[3] ?? new Uint8Array();
    const msg = encodeMessage({ p: P.QUERY, cmd: CMD.PATCH, payload: prst });
    const frames = packetize(msg, 2, false);
    expect(frames.length).toBe(10);
    const asm = new Reassembler();
    let done: { seq: number; bytes: Uint8Array } | null = null;
    for (const f of frames) {
      const p = decodeFrame(f) as PacketFrame;
      done = asm.push(p) ?? done;
    }
    expect(hex(done?.bytes ?? [])).toBe(hex(msg));
    const decoded = decodeMessage(done?.bytes ?? []);
    expect(decoded?.crcOk).toBe(true);
    expect(decoded?.cmd).toBe(CMD.PATCH);
    expect(decoded?.p).toBe(P.QUERY);
    expect(packetize(done?.bytes ?? [], done?.seq ?? 0, false).map(hex)).toEqual(frames.map(hex));
  });

  it('a packet that skips ahead is not added to its message', () => {
    const msg = encodeMessage({ p: P.QUERY, cmd: CMD.PATCH, payload: new Uint8Array(1128) });
    const [first, , third] = packetize(msg, 2, false).map((f) => decodeFrame(f) as PacketFrame);
    const asm = new Reassembler();
    expect(first && asm.push(first)).toBeNull();
    expect(third && asm.push(third)).toBeNull();
    expect(asm.pending(2)).toEqual({ offset: 119, total: 1136 });
  });

  it('resend requests have the layout Suite uses', () => {
    expect(hex(resendRequest(7, 30, 3451, 119))).toBe(FRAMES.resend);
  });

  it('message numbers wrap from 127 to 1', () => {
    expect(nextSeq(0)).toBe(1);
    expect(nextSeq(126)).toBe(127);
    expect(nextSeq(127)).toBe(1);
  });

  it('preset names: the slot is the list position, not the u32 the pedal sends', () => {
    const entries = [114, 121, 1].flatMap((id, i) => [...u32le(id), ...nameField(`Preset ${i}`)]);
    const names = decodePresetNames(Uint8Array.from([0, 0, 0, 0, ...entries]));
    expect(names.map((n) => [n.slot, n.name])).toEqual([
      [0, 'Preset 0'],
      [1, 'Preset 1'],
      [2, 'Preset 2'],
    ]);
  });

  describe('the factory reset can never be built', () => {
    it('is on the never-sent list', () => {
      expect(DANGEROUS.has(FACTORY_RESET)).toBe(true);
      expect(FACTORY_RESET).toBe(0x2080);
    });
    it('is refused by every builder', () => {
      expect(() => encodeSetRecord(FACTORY_RESET, [0])).toThrow(/never sent/);
      expect(() => encodeMessage({ p: P.SET, cmd: FACTORY_RESET, payload: [0] })).toThrow(/never sent/);
      expect(() => encodeMessage({ p: P.UPLOAD, cmd: FACTORY_RESET })).toThrow(/never sent/);
      expect(() => query(FACTORY_RESET)).toThrow(/never sent/);
    });
    it('also refuses to set any settings record (not part of this library)', () => {
      expect(() => encodeSetRecord(0x2020, [0, 0])).toThrow(/never sent/);
    });
  });
});
