import { afterEach, describe, expect, it } from 'vitest';
import { SysExCodec } from '@/core/SysExCodec';
import {
  SNAPTONE_SLOTS,
  buildToneNameQuery,
  buildToneRenameFrame,
  isToneSlotEmpty,
  parseToneNameReply,
  snapToneBank,
  toneEffectId,
  toneSlotCount,
} from '@/core/toneSlots';
import { buildIrNameQuery, parseIrNameReply, tlv } from '@/core/userIr';
import {
  clearToneNames, getToneName, getToneNamesVersion, setToneNames, setToneNamesFromList, subscribeToneNames,
} from '@/core/toneNames';
import { EFFECT_MAP, getEffectName, getEffectsByModule, getModuleName } from '@/core/effectNames';
import { blockModelOptions, effectIdsNamed } from '@/core/patchGear';

afterEach(() => clearToneNames());

function record(frame: Uint8Array) {
  return SysExCodec.assembleChunks([frame]);
}

describe('toneSlots frames', () => {
  it('builds the IR rename of slot 3 as record 0x100C', () => {
    const frame = buildToneRenameFrame('ir', 3, 'Twin');
    expect(frame[8]).toBe(0x12);
    const decoded = record(frame);
    expect(decoded).toHaveLength(24);
    expect([...decoded.subarray(0, 4)]).toEqual([0x0C, 0x10, 20, 0]);
    expect([...decoded.subarray(4, 8)]).toEqual([3, 0, 0, 0]);
    expect(new TextDecoder().decode(decoded.subarray(8, 12))).toBe('Twin');
    expect(decoded.subarray(12).every((b) => b === 0)).toBe(true);
  });

  it('builds the SnapTone rename of slot 7 as record 0x1015', () => {
    const decoded = record(buildToneRenameFrame('snaptone', 7, 'Plexi'));
    expect([...decoded.subarray(0, 4)]).toEqual([0x15, 0x10, 20, 0]);
    expect(decoded[4]).toBe(7);
    expect(new TextDecoder().decode(decoded.subarray(8, 13))).toBe('Plexi');
  });

  it('cleans the name and refuses bad slots and empty names', () => {
    const decoded = record(buildToneRenameFrame('ir', 0, '  Fendér   Twin Reverb Deluxe  '));
    let name = '';
    for (let i = 8; i < 24 && decoded[i] !== 0; i++) name += String.fromCharCode(decoded[i]);
    expect(name).toBe('Fender Twin Rev');
    expect(() => buildToneRenameFrame('ir', 20, 'x')).toThrow(RangeError);
    expect(() => buildToneRenameFrame('snaptone', 10, 'x')).toThrow(RangeError);
    expect(() => buildToneRenameFrame('ir', -1, 'x')).toThrow(RangeError);
    expect(() => buildToneRenameFrame('ir', 1, '   ')).toThrow(RangeError);
    expect(() => buildToneRenameFrame('ir', 1, '日本語')).toThrow(RangeError);
  });

  it('builds the name queries; the IR one is the same as before', () => {
    expect(buildToneNameQuery('ir', 4)).toEqual(buildIrNameQuery(4));
    const decoded = record(buildToneNameQuery('snaptone', 2));
    expect([...decoded.subarray(0, 2)]).toEqual([0x12, 0x10]);
    expect(decoded[4]).toBe(2);
    expect(decoded[6]).toBe(1);
  });

  it('parses name replies of its own kind only', () => {
    const body = new Uint8Array(24);
    new DataView(body.buffer).setUint16(0, 6, true);
    new DataView(body.buffer).setUint32(4, 12345, true);
    body.set([...'Snap'].map((c) => c.charCodeAt(0)), 8);
    const frame = SysExCodec.buildFrame(0x12, tlv(0x1012, body));
    expect(parseToneNameReply('snaptone', frame)).toEqual({ slot: 6, flag: 0, sum: 12345, name: 'Snap' });
    expect(parseToneNameReply('ir', frame)).toBeNull();
    expect(parseIrNameReply(frame)).toBeNull();
  });

  it('knows the slot counts, banks and effect ids', () => {
    expect(toneSlotCount('ir')).toBe(20);
    expect(toneSlotCount('snaptone')).toBe(SNAPTONE_SLOTS);
    expect(snapToneBank(0)).toBe('AMP');
    expect(snapToneBank(4)).toBe('AMP');
    expect(snapToneBank(5)).toBe('DST');
    expect(snapToneBank(9)).toBe('DST');
    expect(toneEffectId('ir', 19)).toBe(0x0A100013);
    expect(toneEffectId('snaptone', 6)).toBe(0x0F000006);
    for (let i = 0; i < 20; i++) expect(getModuleName(toneEffectId('ir', i))).toBe('CAB');
    for (let i = 0; i < 10; i++) expect(getModuleName(toneEffectId('snaptone', i))).toBe(snapToneBank(i));
  });

  it('reads flag 1 as empty', () => {
    expect(isToneSlotEmpty('ir', 1)).toBe(true);
    expect(isToneSlotEmpty('snaptone', 0)).toBe(false);
  });
});

describe('tone names in effect names', () => {
  it('overrides only real names, by effect id', () => {
    setToneNames(new Map([[toneEffectId('ir', 3), 'Fender Twin'], [toneEffectId('ir', 4), 'User IR'], [toneEffectId('ir', 5), '  ']]));
    expect(getToneName(toneEffectId('ir', 3))).toBe('Fender Twin');
    expect(getToneName(toneEffectId('ir', 4))).toBeUndefined();
    expect(getToneName(toneEffectId('ir', 5))).toBeUndefined();
    expect(getEffectName(toneEffectId('ir', 3))).toBe('Fender Twin');
    expect(getEffectName(toneEffectId('ir', 4))).toBe('User IR');
  });

  it('seeds from the 30-name list: 20 User IRs then 10 SnapTones', () => {
    const list = [...Array.from({ length: 20 }, (_, i) => (i === 2 ? 'Mesa' : 'User IR')),
      ...Array.from({ length: 10 }, (_, i) => (i === 7 ? 'Plexi' : 'SnapTone'))];
    setToneNamesFromList(list);
    expect(getEffectName(0x0A100002)).toBe('Mesa');
    expect(getEffectName(0x0F000007)).toBe('Plexi');
    expect(getEffectName(0x0F000002)).toBe('SnapTone');
  });

  it('shows the new names in the pickers, sorted, with ids and modules unchanged', () => {
    const before = getEffectsByModule('CAB');
    setToneNamesFromList([...Array(20).fill('User IR').map((n, i) => (i === 3 ? 'Fender Twin' : n))]);
    const after = getEffectsByModule('CAB');
    expect(after).toHaveLength(before.length);
    expect(after.map((e) => e.effectId).sort()).toEqual(before.map((e) => e.effectId).sort());
    expect(after.find((e) => e.effectId === 0x0A100003)?.name).toBe('Fender Twin');
    expect(after.filter((e) => e.name === 'User IR')).toHaveLength(19);
    const names = after.map((e) => e.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    expect(EFFECT_MAP[0x0A100003].name).toBe('User IR');
  });

  it('shows renamed SnapTones in the AMP and DST lists', () => {
    setToneNamesFromList([...Array(20).fill('User IR'), 'Amp One', ...Array(4).fill('SnapTone'), 'Dst One', ...Array(4).fill('SnapTone')]);
    expect(getEffectsByModule('AMP').some((e) => e.name === 'Amp One' && e.effectId === 0x0F000000)).toBe(true);
    expect(getEffectsByModule('DST').some((e) => e.name === 'Dst One' && e.effectId === 0x0F000005)).toBe(true);
  });

  it('keeps patch filters in step with the pickers', () => {
    setToneNames(new Map([[0x0A100003, 'Fender Twin']]));
    expect(effectIdsNamed('Fender Twin')).toEqual([0x0A100003]);
    expect(blockModelOptions(5).some((o) => o.name === 'Fender Twin' && o.effectId === 0x0A100003)).toBe(true);
    expect(effectIdsNamed('User IR')).toHaveLength(19);
  });

  it('is cleared on disconnect, and tells subscribers', () => {
    let calls = 0;
    const off = subscribeToneNames(() => { calls += 1; });
    const v = getToneNamesVersion();
    setToneNames(new Map([[0x0A100003, 'Fender Twin']]));
    setToneNames(new Map([[0x0A100003, 'Fender Twin']]));
    expect(calls).toBe(1);
    clearToneNames();
    expect(calls).toBe(2);
    expect(getToneNamesVersion()).toBe(v + 2);
    expect(getEffectName(0x0A100003)).toBe('User IR');
    off();
  });
});
