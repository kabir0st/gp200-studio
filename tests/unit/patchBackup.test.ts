import { describe, expect, it } from 'vitest';
import { PRSTEncoder } from '@/core/PRSTEncoder';
import { createDefaultPreset } from '@/core/defaultPreset';
import {
  backupFilename, planErase, planImport, planRestore, slotFilename, slotFromFilename,
} from '@/core/patchBackup';
import { createZip } from '@/core/zipStore';

const prst = (patchName: string) => (
  new Uint8Array(new PRSTEncoder().encode({ ...createDefaultPreset(), patchName }))
);
const file = (name: string, patchName = name) => ({ name, data: prst(patchName) });
const summary = (plan: { writes: { slot: number; preset: { patchName: string } }[] }) => (
  plan.writes.map(({ slot, preset }) => [slot, preset.patchName])
);

describe('slot file names', () => {
  it('reads back the slot of every name it makes', () => {
    for (let slot = 0; slot < 256; slot++) {
      expect(slotFromFilename(slotFilename(slot, 'A/B\\C 12'))).toBe(slot);
    }
    expect(slotFilename(25, null)).toBe('7B preset.prst');
    expect(slotFilename(25, 'A/B')).toBe('7B A_B.prst');
  });

  it.each([
    ['07-B_Name.prst', 25],
    ['backup/7b.prst', 25],
    ['64D Last.prst', 255],
    ['65A None.prst', null],
    ['0A None.prst', null],
    ['10 Amps.prst', null],
    ['12AX7 Lead.prst', null],
    ['5-Band EQ.prst', null],
    ['Clean.prst', null],
  ])('%s is for slot %s', (name, slot) => {
    expect(slotFromFilename(name)).toBe(slot);
  });

  it('names a backup by local time', () => {
    expect(backupFilename(new Date(2026, 0, 2, 3, 4, 5))).toBe('gp200-before-2026-01-02-030405.zip');
  });
});

describe('planRestore', () => {
  it('puts each patch back where its name says, in slot order', async () => {
    const plan = await planRestore(createZip([
      file('10A Ten.prst', 'Ten'), file('2B Two.prst', 'Two'), file('readme.txt'),
      file('__MACOSX/._2B Two.prst', 'Junk'),
    ]));
    expect(summary(plan)).toEqual([[5, 'Two'], [36, 'Ten']]);
    expect(plan.rejected).toEqual([]);
  });

  it('lists what it cannot use and keeps the rest', async () => {
    const plan = await planRestore(createZip([
      file('1A Good.prst', 'Good'), file('Nowhere.prst'),
      file('1B One.prst'), file('01-B Two.prst'),
      { name: '1C Broken.prst', data: new Uint8Array([1, 2, 3]) },
    ]));
    expect(summary(plan)).toEqual([[0, 'Good']]);
    expect(plan.rejected.map(({ name, reason }) => `${name}: ${reason}`)).toEqual([
      expect.stringMatching(/^Nowhere\.prst: .*slot/),
      '1B One.prst: more than one file for 1B',
      '01-B Two.prst: more than one file for 1B',
      expect.stringMatching(/^1C Broken\.prst: Invalid \.prst/),
    ]);
  });

  it('refuses a ZIP without patches', async () => {
    await expect(planRestore(createZip([file('readme.txt')]))).rejects.toThrow('no .prst');
  });
});

describe('planImport', () => {
  it('fills slots from the first one on, in name order', () => {
    const plan = planImport([file('Song 10'), file('Song 2'), file('Song 1')], 7);
    expect(summary(plan)).toEqual([[7, 'Song 1'], [8, 'Song 2'], [9, 'Song 10']]);
  });

  it('writes nothing if one file is no good, or they do not all fit', () => {
    const bad = planImport([file('a'), { name: 'b', data: new Uint8Array(9) }, file('c')], 0);
    expect(bad.writes).toEqual([]);
    expect(bad.rejected.map(({ name }) => name)).toEqual(['b']);

    const long = planImport([file('a'), file('b'), file('c')], 254);
    expect(long.writes).toEqual([]);
    expect(long.rejected).toEqual([{ name: 'c', reason: 'no room: 64D is the last slot' }]);
  });
});

it('planErase writes a blank patch to each slot', () => {
  expect(summary(planErase([3, 9]))).toEqual([[3, 'INIT'], [9, 'INIT']]);
});
