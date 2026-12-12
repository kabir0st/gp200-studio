import { describe, expect, it } from 'vitest';
import { patchDifferences } from '@/core/patchVerify';
import { SysExCodec } from '@/core/SysExCodec';
import { createDefaultPreset } from '@/core/defaultPreset';
import type { GP200Preset } from '@/core/types';
import { dumpOf } from '../support/fakePedal';

const read = (change: Partial<GP200Preset> = {}, slot = 0) => (
  SysExCodec.parsePresetFromDecoded(dumpOf({ ...createDefaultPreset(), ...change }, slot))
);

describe('patchDifferences', () => {
  it('finds none between two copies of a patch, whatever slots they are in', () => {
    expect(patchDifferences(read({}, 3), read({}, 200))).toEqual([]);
  });

  it('names what differs', () => {
    const base = read();
    const params = base.effects.map((block, i) => (
      i === 4 ? { ...block, params: block.params.map((value) => value + 1) } : block
    ));
    expect(patchDifferences(base, read({ patchName: 'Other' }))).toEqual(['name']);
    expect(patchDifferences(base, read({ patchTempo: 61 }))).toEqual(['volume, pan, tempo or style']);
    expect(patchDifferences(base, read({ effects: params }))).toEqual(['effect settings']);
    expect(patchDifferences(base, read({ effects: [...base.effects].reverse() })))
      .toEqual(['signal chain']);
  });

  it('notices a footswitch, but not the position it was left in', () => {
    const switches = (blockMask: number, state: number) => Array.from({ length: 8 }, (_, ctrlIndex) => (
      { ctrlIndex, blockMask, state }
    ));
    const base = read({ ctrlAssignments: switches(4, 0) });
    expect(patchDifferences(base, read({ ctrlAssignments: switches(4, 1) }))).toEqual([]);
    expect(patchDifferences(base, read({ ctrlAssignments: switches(5, 0) }))).toEqual(['footswitches']);
  });
});
