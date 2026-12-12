import { describe, it, expect } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { createZip, crc32, listZip } from '@/core/zipStore';

function u16(bytes: Uint8Array, off: number): number {
  return bytes[off] | (bytes[off + 1] << 8);
}
function u32(bytes: Uint8Array, off: number): number {
  return (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16)) + bytes[off + 3] * 0x1000000;
}

describe('crc32', () => {
  it('matches the known-answer value for "123456789"', () => {
    // The canonical CRC-32 check value (IEEE 802.3 polynomial).
    const data = new TextEncoder().encode('123456789');
    expect(crc32(data)).toBe(0xCBF43926);
  });

  it('returns 0 for empty input', () => {
    expect(crc32(new Uint8Array(0))).toBe(0);
  });
});

describe('createZip', () => {
  const entryA = { name: 'a.prst', data: new Uint8Array([1, 2, 3, 4]) };
  const entryB = { name: 'dir/b.prst', data: new Uint8Array([5, 6]) };

  it('writes a local header per entry with STORE method and correct sizes', () => {
    const zip = createZip([entryA, entryB]);
    // First local header at 0
    expect(u32(zip, 0)).toBe(0x04034B50);
    expect(u16(zip, 8)).toBe(0);                      // method STORE
    expect(u32(zip, 14)).toBe(crc32(entryA.data));
    expect(u32(zip, 18)).toBe(4);                     // compressed size
    expect(u32(zip, 22)).toBe(4);                     // uncompressed size
    expect(u16(zip, 26)).toBe('a.prst'.length);
    // Filename + data follow the 30-byte header
    const name = new TextDecoder().decode(zip.subarray(30, 30 + 6));
    expect(name).toBe('a.prst');
    expect(Array.from(zip.subarray(36, 40))).toEqual([1, 2, 3, 4]);
    // Second local header directly after
    expect(u32(zip, 40)).toBe(0x04034B50);
  });

  it('writes a central directory and EOCD with correct counts and offsets', () => {
    const zip = createZip([entryA, entryB]);
    const eocdOff = zip.length - 22;
    expect(u32(zip, eocdOff)).toBe(0x06054B50);
    expect(u16(zip, eocdOff + 8)).toBe(2);            // entries on disk
    expect(u16(zip, eocdOff + 10)).toBe(2);           // total entries
    const centralOff = u32(zip, eocdOff + 16);
    const centralSize = u32(zip, eocdOff + 12);
    expect(centralOff + centralSize + 22).toBe(zip.length);
    // First central header points back at local header 0
    expect(u32(zip, centralOff)).toBe(0x02014B50);
    expect(u32(zip, centralOff + 42)).toBe(0);
    // Second central header points at the second local header
    const secondCentral = centralOff + 46 + 'a.prst'.length;
    expect(u32(zip, secondCentral)).toBe(0x02014B50);
    expect(u32(zip, secondCentral + 42)).toBe(40);
  });

  it('handles an empty entry list', () => {
    const zip = createZip([]);
    expect(zip.length).toBe(22);
    expect(u32(zip, 0)).toBe(0x06054B50);
    expect(u16(zip, 8)).toBe(0);
  });
});

describe('listZip', () => {
  const data = new Uint8Array(3000).map((_, i) => i % 7);

  /** A one-file archive packed by "another program", with an extra field in the
   *  local header only and a comment at the end. */
  function foreignZip(changes: { packed?: Uint8Array; size?: number; method?: number; flags?: number } = {}) {
    const name = new TextEncoder().encode('folder/x.prst');
    const packed = changes.packed ?? new Uint8Array(deflateRawSync(data));
    const size = changes.size ?? data.length;
    const header = (signature: number, length: number, at: number) => {
      const bytes = new Uint8Array(length);
      const view = new DataView(bytes.buffer);
      view.setUint32(0, signature, true);
      view.setUint16(at, changes.flags ?? 0, true);
      view.setUint16(at + 2, changes.method ?? 8, true);
      view.setUint32(at + 8, crc32(data), true);
      view.setUint32(at + 12, packed.length, true);
      view.setUint32(at + 16, size, true);
      view.setUint16(at + 20, name.length, true);
      return { bytes, view };
    };
    const local = header(0x04034B50, 30, 6);
    local.view.setUint16(28, 5, true);
    const central = header(0x02014B50, 46, 8);
    const centralStart = 30 + name.length + 5 + packed.length;
    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    endView.setUint32(0, 0x06054B50, true);
    endView.setUint16(10, 1, true);
    endView.setUint32(16, centralStart, true);
    endView.setUint16(20, 7, true);
    return new Uint8Array([
      ...local.bytes, ...name, 0, 0, 0, 0, 0, ...packed,
      ...central.bytes, ...name, ...end, ...new TextEncoder().encode('comment'),
    ]);
  }

  it('reads back what createZip wrote', async () => {
    const files = listZip(createZip([
      { name: '1A Café.prst', data }, { name: 'empty', data: new Uint8Array(0) },
    ]));
    expect(files.map((file) => file.name)).toEqual(['1A Café.prst', 'empty']);
    expect(await files[0].read()).toEqual(data);
    expect(await files[1].read()).toEqual(new Uint8Array(0));
  });

  it('reads a compressed archive from another program', async () => {
    const [file] = listZip(foreignZip());
    expect(file.name).toBe('folder/x.prst');
    expect(await file.read()).toEqual(data);
  });

  it('leaves folders out', () => {
    expect(listZip(createZip([{ name: 'folder/', data: new Uint8Array(0) }]))).toEqual([]);
  });

  it('refuses something that is not a ZIP, or is cut short', () => {
    expect(() => listZip(new Uint8Array(0))).toThrow('not a ZIP');
    expect(() => listZip(new Uint8Array(5000))).toThrow('not a ZIP');
    const zip = createZip([{ name: 'a', data }]);
    expect(() => listZip(zip.subarray(0, zip.length - 30))).toThrow('not a ZIP');
    expect(() => listZip(zip.subarray(100))).toThrow('damaged');
  });

  it('fails only the file that is damaged', async () => {
    const zip = createZip([{ name: 'a', data }, { name: 'b', data }]);
    zip[40] ^= 0xFF;
    const [bad, good] = listZip(zip);
    await expect(bad.read()).rejects.toThrow('damaged');
    expect(await good.read()).toEqual(data);
  });

  it('refuses files it cannot unpack, without unpacking a bomb', async () => {
    const readOnly = (changes: Parameters<typeof foreignZip>[0]) => listZip(foreignZip(changes))[0].read();
    await expect(readOnly({ flags: 1 })).rejects.toThrow('password');
    await expect(readOnly({ method: 14 })).rejects.toThrow('compression');
    await expect(readOnly({ packed: new Uint8Array([9, 9, 9]) })).rejects.toThrow('damaged');
    await expect(readOnly({ size: 2 ** 31 })).rejects.toThrow('too large');
    await expect(readOnly({ size: 10 })).rejects.toThrow('damaged');
  });
});
