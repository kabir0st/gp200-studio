import { describe, expect, it } from 'vitest';
import {
  GP200_PRST_SIZE,
  MockPedal,
  NONE_FXID,
  OFFSET,
  PRST_CHECKSUM_SEEDS,
  PRST_SIZE,
  applyPatchEdits,
  blankPrst,
  blocksOfMask,
  checksumField,
  crc16,
  detectPrstModel,
  forImport,
  imagesMatch,
  isGp1x0Prst,
  misfit,
  normalize,
  parsePrst,
  prstName,
  stampChecksum,
  verifyChecksum,
} from '@/gp1x0';

const file = (): Uint8Array => new MockPedal({ model: 'gp150' }).presets[3] ?? new Uint8Array();

describe('gp1x0 prst', () => {
  it('a generated preset parses: name, tempo, chain, models, knobs, footswitches', () => {
    const p = parsePrst(file());
    expect(p.slot).toBe(3);
    expect(p.name).toBe('Sim 004');
    expect(p.chain).toEqual([5, 0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11]);
    expect(p.knobs.map((k) => k.target)).toEqual([12, 13, 0xffff]);
    expect(p.footswitches.map(blocksOfMask)).toEqual([[2], [9], [10]]);
    expect(p.blocks.some((b) => b.fxid !== NONE_FXID)).toBe(true);
    expect(p.blocks).toHaveLength(12);
  });

  it('no edits give the same bytes back', () => {
    expect([...applyPatchEdits(file(), {})]).toEqual([...file()]);
  });

  it('edits change their fields only and clear the checksum', () => {
    const before = file();
    const after = applyPatchEdits(before, { name: 'Glassy', tempo: 96, blocks: { 4: { params: { 0: 33.5 } }, 2: { enabled: true } } });
    const p = parsePrst(after);
    expect(p.name).toBe('Glassy');
    expect(p.tempo).toBe(96);
    expect(p.blocks[4]?.params[0]).toBe(33.5);
    expect(p.blocks[2]?.enabled).toBe(true);
    expect(p.activeMask & (1 << 2)).toBe(1 << 2);
    expect([...after.subarray(OFFSET.CHECKSUM, OFFSET.CHECKSUM + 2)]).toEqual([0, 0]);
    expect(parsePrst(after).blocks[6]).toEqual(parsePrst(before).blocks[6]);
  });

  it("names are cut to what the pedal's name list holds", () => {
    expect(prstName(applyPatchEdits(file(), { name: 'A very long preset name' }))).toBe('A very long pre');
  });

  it('a chain must hold each module once', () => {
    expect(() => applyPatchEdits(file(), { chain: [5, 5, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11] })).toThrow(RangeError);
    const moved = applyPatchEdits(file(), { chain: [5, 1, 0, 2, 3, 4, 6, 7, 8, 9, 10, 11] });
    expect(parsePrst(moved).chain.slice(0, 3)).toEqual([5, 1, 0]);
  });

  it('import form: slot set, length 0x45C, checksum kept; normalize restores the stored form', () => {
    const imp = forImport(file(), 7);
    expect(parsePrst(imp).slot).toBe(7);
    expect([...imp.subarray(10, 12)]).toEqual([0x5c, 0x04]);
    expect([...imp.subarray(OFFSET.CHECKSUM, OFFSET.CHECKSUM + 2)]).toEqual([...file().subarray(OFFSET.CHECKSUM, OFFSET.CHECKSUM + 2)]);
    expect([...normalize(imp).subarray(10, 12)]).toEqual([0x58, 0x04]);
    expect(imagesMatch(imp, file())).toBe(true);
  });

  it('a blank preset is a valid file with empty modules', () => {
    const b = blankPrst(150, 'INIT');
    expect(b.length).toBe(PRST_SIZE);
    expect(isGp1x0Prst(b)).toBe(true);
    const p = parsePrst(b);
    expect(p.slot).toBe(150);
    expect(p.blocks.every((x) => x.fxid === NONE_FXID)).toBe(true);
    expect(p.chain[0]).toBe(5);
  });

  it('files of another size or record are not GP-150 / GP-180 presets', () => {
    expect(isGp1x0Prst(file().subarray(0, 1000))).toBe(false);
    const other = file();
    other[8] = 0;
    expect(isGp1x0Prst(other)).toBe(false);
    expect(() => parsePrst(other)).toThrow();
  });

  describe('checksum', () => {
    it('the seeds are the GP-180 one (checked on real files) and the GP-150 one (unverified)', () => {
      expect(PRST_CHECKSUM_SEEDS).toEqual({ gp150: 0xe011, gp180: 0x2380 });
    });

    /** Reference written differently from crc16: bitwise, table-less, one bit at a time over a byte array. Same maths. */
    const reference = (data: number[], seed: number): number => {
      let reg = seed;
      for (const byte of data) {
        for (let bit = 0; bit < 8; bit++) {
          const mixed = (reg ^ (byte >> bit)) & 1;
          reg >>= 1;
          if (mixed) reg ^= 0xa001;
        }
      }
      return reg;
    };

    it('crc16 of a hand-built 1128-byte buffer equals an independent reference (same maths, other code)', () => {
      const buf = new Uint8Array(PRST_SIZE).map((_, i) => (i * 31 + 7) & 0xff);
      // covers bytes 0x10 up to but not including 1124
      const covered = [...buf.subarray(0x10, 1124)];
      expect(crc16(buf, 0x2380)).toBe(reference(covered, 0x2380));
      expect(crc16(buf, 0xe011)).toBe(reference(covered, 0xe011));
      // the last 4 bytes and the header are outside the CRC
      const changed = buf.slice();
      changed[1124] = (changed[1124] ?? 0) ^ 0xff;
      changed[0x0e] = 0x55;
      expect(crc16(changed, 0x2380)).toBe(crc16(buf, 0x2380));
      changed[1123] = (changed[1123] ?? 0) ^ 1;
      expect(crc16(changed, 0x2380)).not.toBe(crc16(buf, 0x2380));
    });

    it('the two models give different checksums for the same file', () => {
      const b = file();
      expect(crc16(b, PRST_CHECKSUM_SEEDS.gp150)).not.toBe(crc16(b, PRST_CHECKSUM_SEEDS.gp180));
    });

    it('stamping writes the CRC big-endian at 0x0E for the model, and verifyChecksum agrees', () => {
      const s = stampChecksum(file(), 'gp180');
      expect(checksumField(s)).toBe(crc16(s, 0x2380));
      expect(s[OFFSET.CHECKSUM]).toBe(crc16(s, 0x2380) >> 8);
      expect(verifyChecksum(s, 'gp180')).toBe(true);
      expect(verifyChecksum(s, 'gp150')).toBe(false);
      expect(verifyChecksum(applyPatchEdits(s, { name: 'x' }), 'gp180')).toBeNull();
    });

    it('generated presets are stamped for their model; blankPrst and applyPatchEdits stamp when given a model', () => {
      expect(verifyChecksum(new MockPedal({ model: 'gp180' }).presets[2] ?? [], 'gp180')).toBe(true);
      expect(verifyChecksum(new MockPedal({ model: 'gp150' }).presets[2] ?? [], 'gp150')).toBe(true);
      const blank = blankPrst(3, 'X', 'gp150');
      expect(verifyChecksum(blank, 'gp150')).toBe(true);
      const edited = applyPatchEdits(blank, { name: 'Y', tempo: 99 }, 'gp150');
      expect(verifyChecksum(edited, 'gp150')).toBe(true);
      expect(verifyChecksum(forImport(edited, 9, 'gp150'), 'gp150')).toBe(true);
    });

    it('the checksum field is not part of imagesMatch', () => {
      expect(imagesMatch(stampChecksum(file(), 'gp150'), stampChecksum(file(), 'gp180'))).toBe(true);
    });
  });

  describe('detectPrstModel', () => {
    it('tells a generated 150 file from a 180 file', () => {
      const p150 = new MockPedal({ model: 'gp150' }).presets[0] ?? new Uint8Array();
      const p180 = new MockPedal({ model: 'gp180' }).presets[0] ?? new Uint8Array();
      expect(detectPrstModel(p150)).toEqual({ kind: 'gp1x0', model: 'gp150', checksumOk: true });
      expect(detectPrstModel(p180)).toEqual({ kind: 'gp1x0', model: 'gp180', checksumOk: true });
    });

    it('an unstamped file fits neither model: unknown-1x0, checksum not ok', () => {
      expect(detectPrstModel(file())).toMatchObject({ kind: 'gp1x0', model: 'gp150' });
      expect(detectPrstModel(applyPatchEdits(file(), { name: 'x' }))).toEqual({ kind: 'gp1x0', model: 'unknown-1x0', checksumOk: false });
    });

    it('reports a wrong checksum', () => {
      const p = new MockPedal({ model: 'gp150' }).presets[0]?.slice() ?? new Uint8Array();
      p[OFFSET.CHECKSUM] = (p[OFFSET.CHECKSUM] ?? 0) ^ 0xff;
      expect(detectPrstModel(p)).toEqual({ kind: 'gp1x0', model: 'unknown-1x0', checksumOk: false });
    });

    it('a 1224-byte file is a GP-200 file', () => {
      expect(detectPrstModel(new Uint8Array(GP200_PRST_SIZE))).toEqual({ kind: 'gp200' });
    });

    it('garbage is unknown and never throws', () => {
      expect(detectPrstModel(new Uint8Array(0)).kind).toBe('unknown');
      expect(detectPrstModel(Uint8Array.from([1, 2, 3])).kind).toBe('unknown');
      expect(detectPrstModel(new Uint8Array(PRST_SIZE))).toMatchObject({ kind: 'unknown' });
      expect(detectPrstModel(new Uint8Array(5000).fill(0xff))).toMatchObject({ kind: 'unknown', reason: expect.any(String) });
      expect(detectPrstModel({ length: 3 } as unknown as Uint8Array).kind).toBe('unknown');
      expect(detectPrstModel(null as unknown as Uint8Array).kind).toBe('unknown');
    });
  });

  describe('misfit', () => {
    it('accepts a fitting file and gives a reason for the others', () => {
      expect(misfit(file(), 'gp150')).toBeNull();
      expect(misfit(new Uint8Array(GP200_PRST_SIZE), 'gp150')).toMatch(/GP-200/);
      expect(misfit(new Uint8Array(10), 'gp180')).toMatch(/bytes/);
      expect(misfit(new Uint8Array(PRST_SIZE), 'gp180')).toMatch(/header/);
    });
    it('refuses a stamped checksum of the other model, accepts an unstamped one', () => {
      const stamped180 = stampChecksum(file(), 'gp180');
      expect(misfit(stamped180, 'gp150')).toMatch(/checksum/);
      expect(misfit(stamped180, 'gp180')).toBeNull();
      expect(misfit(applyPatchEdits(stamped180, { name: 'edited' }), 'gp150')).toBeNull();
    });
  });
});
