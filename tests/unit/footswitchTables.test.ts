import { describe, expect, it } from 'vitest';
import { SysExCodec, type DeviceStateDump } from '@/core/SysExCodec';
import { HOLD_MENU, TAP_MENU } from '@/core/deviceSettings';
import {
  FS_RECORD_COUNT,
  describeFsRecord,
  diffFsTables,
  fsEditFrame,
  fsMenuFor,
  parseFsTables,
  verifyFsTables,
  type FsModeIndex,
  type FsTables,
} from '@/core/footswitchTables';
import { SEED_FS_TABLES } from '../support/fakePedal';

function tableRecord(mode: number, codes: number[]) {
  const data = new Uint8Array(40);
  data[0] = mode;
  data.set(codes, 20);
  return { type: 0x100e, data };
}

function generalRecord(activeMode: number) {
  const data = new Uint8Array(72);
  data[0x30] = activeMode;
  return { type: 0x1007, data };
}

function dumpOf(records: { type: number; data: Uint8Array }[]): DeviceStateDump {
  return { slot: 0, records };
}

function realDump(): DeviceStateDump {
  return dumpOf([
    generalRecord(1),
    tableRecord(0, SEED_FS_TABLES[0]),
    tableRecord(1, SEED_FS_TABLES[1]),
    tableRecord(2, SEED_FS_TABLES[2]),
  ]);
}

function draftOf(tables: FsTables): Record<FsModeIndex, number[]> {
  return {
    0: [...tables.tables[0].codes],
    1: [...tables.tables[1].codes],
    2: [...tables.tables[2].codes],
  };
}

describe('parseFsTables', () => {
  it('reads the three tables and the active mode from a real dump', () => {
    const tables = parseFsTables(realDump())!;
    expect(tables.activeMode).toBe(1);
    expect(tables.tables[0].codes).toEqual(SEED_FS_TABLES[0]);
    expect(tables.tables[1].codes).toEqual(SEED_FS_TABLES[1]);
    expect(tables.tables[2].codes).toEqual(new Array(20).fill(0));
    expect(tables.tables[1].mode).toBe(1);
    expect(tables.tables[0].payload.length).toBe(40);
  });

  it('keeps the 18 bytes between the mode and the codes as read', () => {
    const record = tableRecord(0, SEED_FS_TABLES[0]);
    record.data.fill(0x5a, 2, 20);
    const tables = parseFsTables(dumpOf([record, tableRecord(1, []), tableRecord(2, [])]))!;
    expect(Array.from(tables.tables[0].payload.subarray(2, 20))).toEqual(new Array(18).fill(0x5a));
  });

  it('copes with records in any order, and with no 0x1007 record', () => {
    const tables = parseFsTables(dumpOf([
      tableRecord(2, []), tableRecord(0, SEED_FS_TABLES[0]), tableRecord(1, []),
    ]))!;
    expect(tables.activeMode).toBeNull();
    expect(tables.tables[0].codes).toEqual(SEED_FS_TABLES[0]);
  });

  it('is null when a table is missing, duplicated, the wrong size or the wrong mode', () => {
    expect(parseFsTables(null)).toBeNull();
    expect(parseFsTables(undefined)).toBeNull();
    expect(parseFsTables({ slot: 0 })).toBeNull();
    expect(parseFsTables(dumpOf([tableRecord(0, []), tableRecord(1, [])]))).toBeNull();
    expect(parseFsTables(dumpOf([
      tableRecord(0, []), tableRecord(0, []), tableRecord(1, []),
    ]))).toBeNull();
    expect(parseFsTables(dumpOf([
      tableRecord(0, []), tableRecord(1, []), tableRecord(3, []),
    ]))).toBeNull();
    expect(parseFsTables(dumpOf([
      tableRecord(0, []), tableRecord(1, []),
      { type: 0x100e, data: new Uint8Array(36) },
    ]))).toBeNull();
  });

  it('works on a dump decoded by parseStateDump', () => {
    const decoded = new Uint8Array(256);
    let at = 0;
    for (const record of [generalRecord(2), tableRecord(0, []), tableRecord(1, []), tableRecord(2, [])]) {
      decoded.set([record.type & 0xff, record.type >> 8, record.data.length, 0], at);
      decoded.set(record.data, at + 4);
      at += 4 + record.data.length;
    }
    const nibbles = SysExCodec.nibbleEncode(decoded);
    const chunk = new Uint8Array([
      0xf0, 0x21, 0x25, 0x7e, 0x47, 0x50, 0x2d, 0x32, 0x12, 0x00, 0x00, 0x00, 0x00, ...nibbles, 0xf7,
    ]);
    expect(parseFsTables(SysExCodec.parseStateDump([chunk]))!.activeMode).toBe(2);
  });
});

describe('describeFsRecord', () => {
  it('names the four dual-FS pairs as the pedal does', () => {
    expect([16, 17, 18, 19].map((r) => (describeFsRecord(r) as { label: string }).label)).toEqual([
      'FS1 + FS5',
      'FS5 + FS6',
      'FS6 + FS7',
      'FS7 + FS8',
    ]);
  });

  it('maps records to switches, taps, holds and combos', () => {
    expect(describeFsRecord(0)).toEqual({ kind: 'tap', fs: 1 });
    expect(describeFsRecord(1)).toEqual({ kind: 'hold', fs: 1 });
    expect(describeFsRecord(14)).toEqual({ kind: 'tap', fs: 8 });
    expect(describeFsRecord(15)).toEqual({ kind: 'hold', fs: 8 });
    expect(describeFsRecord(16)).toEqual({ kind: 'combo', combo: 0, label: 'FS1 + FS5' });
    expect(describeFsRecord(19)).toEqual({ kind: 'combo', combo: 3, label: 'FS7 + FS8' });
  });
});

describe('fsMenuFor', () => {
  it('uses the tap menu for taps and combos, the hold menu for holds', () => {
    expect(fsMenuFor(0, 0x11).map((item) => item.value)).toEqual([...TAP_MENU]);
    expect(fsMenuFor(17, 0).map((item) => item.value)).toEqual([...TAP_MENU]);
    expect(fsMenuFor(1, 0x05).map((item) => item.value)).toEqual([...HOLD_MENU]);
    expect(fsMenuFor(1, 0x05).every((item) => item.known)).toBe(true);
  });

  it('keeps and flags a code that was never seen', () => {
    const items = fsMenuFor(2, 0x16);
    expect(items).toHaveLength(TAP_MENU.length + 1);
    expect(items.at(-1)).toEqual({ value: 0x16, label: 'Unknown (0x16)', known: false });
    expect(fsMenuFor(2, 0x2f).at(-1)?.label).toBe('Unknown (0x2f)');
  });

  it('keeps CTRL in a hold slot, under its own name, flagged', () => {
    const items = fsMenuFor(1, 0x01);
    expect(items.at(-1)).toEqual({ value: 0x01, label: 'CTRL 1', known: false });
  });
});

describe('diffFsTables and verifyFsTables', () => {
  const base = parseFsTables(realDump())!;

  it('finds nothing to change in an untouched draft', () => {
    expect(diffFsTables(base, draftOf(base))).toEqual([]);
    expect(verifyFsTables(draftOf(base), base)).toEqual([]);
  });

  it('lists each changed code in mode, then record order', () => {
    const draft = draftOf(base);
    draft[2][19] = 7;
    draft[0][3] = 1;
    draft[0][0] = 5;
    expect(diffFsTables(base, draft)).toEqual([
      { mode: 0, record: 0, from: 10, to: 5 },
      { mode: 0, record: 3, from: 9, to: 1 },
      { mode: 2, record: 19, from: 0, to: 7 },
    ]);
    expect(draft[0]).toHaveLength(FS_RECORD_COUNT);
  });

  it('carries an unknown code through a diff untouched', () => {
    const odd = parseFsTables(dumpOf([
      tableRecord(0, [0x16]), tableRecord(1, []), tableRecord(2, []),
    ]))!;
    expect(diffFsTables(odd, draftOf(odd))).toEqual([]);
  });

  it('reports where the pedal differs from what was expected, expected first', () => {
    const expected = draftOf(base);
    expected[1][5] = 0x11;
    expect(verifyFsTables(expected, base)).toEqual([{ mode: 1, record: 5, from: 0x11, to: 5 }]);
  });
});

describe('fsEditFrame', () => {
  it('is the verified frame for Patch, record 1, code 7', () => {
    const hex = Array.from(fsEditFrame({ mode: 0, record: 1, from: 9, to: 7 }), (byte) =>
      byte.toString(16).padStart(2, '0')).join('');
    expect(hex.toUpperCase()).toBe('F021257E47502D321208000000000F0100000400000000000000010007F7');
  });

  it('writes the new code into the right mode and record', () => {
    expect(fsEditFrame({ mode: 2, record: 16, from: 0, to: 0x1a })).toEqual(
      SysExCodec.buildFsFunction(2, 16, 0x1a),
    );
  });
});
