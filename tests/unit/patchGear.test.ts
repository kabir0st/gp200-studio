import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultPreset, MODULE_DEFAULTS } from '@/core/defaultPreset';
import { EFFECT_MAP, getEffectsByModule, SLOT_MODULES } from '@/core/effectNames';
import {
  blockModelOptions, effectIdsNamed, gearCacheKey, gearOf, isBlockOn, loadCachedGear, saveCachedGear,
} from '@/core/patchGear';
import type { PatchGear } from '@/core/patchGear';
import { EMPTY_FILTER, matchesFilters } from '@/core/patchFilter';

const blank = (): (PatchGear | null)[] => Array<PatchGear | null>(256).fill(null);

describe('gearOf', () => {
  it('reads ids and on bits of the default preset', () => {
    const gear = gearOf(createDefaultPreset());
    expect(gear.ids).toEqual(SLOT_MODULES.map((m) => MODULE_DEFAULTS[m]));
    expect(isBlockOn(gear, 3)).toBe(true);
    expect(isBlockOn(gear, 5)).toBe(true);
    expect(isBlockOn(gear, 10)).toBe(true);
    expect(isBlockOn(gear, 0)).toBe(false);
    expect(gear.on).toBe((1 << 3) | (1 << 5) | (1 << 10));
  });

  it('reads a block that is missing as id 0, off', () => {
    const preset = createDefaultPreset();
    preset.effects = preset.effects.filter((e) => e.slotIndex !== 3);
    const gear = gearOf(preset);
    expect(gear.ids[3]).toBe(0);
    expect(isBlockOn(gear, 3)).toBe(false);
  });
});

describe('cache', () => {
  const key = gearCacheKey(3, 'GP-200');
  beforeEach(() => localStorage.clear());

  it('builds the key', () => {
    expect(key).toBe('gp200:gear:3:GP-200');
    expect(gearCacheKey(3, null)).toBe('gp200:gear:3:unknown');
  });

  it('round-trips, storing compact arrays', () => {
    const gear = blank();
    gear[5] = gearOf(createDefaultPreset());
    saveCachedGear(key, gear);
    expect(loadCachedGear(key)).toEqual(gear);
    expect(JSON.parse(localStorage.getItem(key)!).gear[5]).toHaveLength(12);
  });

  it('misses on absent, corrupt, wrong version, wrong length or bad shape', () => {
    expect(loadCachedGear(key)).toBeNull();
    localStorage.setItem(key, 'nope');
    expect(loadCachedGear(key)).toBeNull();
    localStorage.setItem(key, 'null');
    expect(loadCachedGear(key)).toBeNull();
    const ok = Array(256).fill(null);
    localStorage.setItem(key, JSON.stringify({ v: 2, gear: ok }));
    expect(loadCachedGear(key)).toBeNull();
    localStorage.setItem(key, JSON.stringify({ v: 1, gear: ok.slice(1) }));
    expect(loadCachedGear(key)).toBeNull();
    for (const bad of [[1, 2], Array(12).fill('x'), [1 << 11, ...Array(11).fill(0)], [0, ...Array(10).fill(0), -1], 'x']) {
      const g = ok.slice();
      g[0] = bad;
      localStorage.setItem(key, JSON.stringify({ v: 1, gear: g }));
      expect(loadCachedGear(key)).toBeNull();
    }
  });

  it('swallows storage errors', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    expect(() => saveCachedGear(key, blank())).not.toThrow();
    set.mockRestore();
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('no'); });
    expect(loadCachedGear(key)).toBeNull();
    get.mockRestore();
  });
});

describe('blockModelOptions', () => {
  it('lists each name once, sorted, for every block', () => {
    SLOT_MODULES.forEach((_, block) => {
      const options = blockModelOptions(block);
      const names = options.map((o) => o.name);
      expect(new Set(names).size).toBe(names.length);
      expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    });
    expect(blockModelOptions(99)).toEqual([]);
  });

  it('matches what the editor picker lists, folded by name', () => {
    const picker = new Set(getEffectsByModule('DST').map((e) => e.name));
    expect(new Set(blockModelOptions(2).map((o) => o.name))).toEqual(picker);
    expect(blockModelOptions(2).length).toBeLessThan(getEffectsByModule('DST').length);
  });

  it('effectIdsNamed returns every id sharing a name', () => {
    expect(effectIdsNamed('SnapTone').length).toBeGreaterThan(1);
    expect(effectIdsNamed('no such effect')).toEqual([]);
    const options = blockModelOptions(2);
    for (const o of options) expect(effectIdsNamed(o.name)).toContain(o.effectId);
  });
});

describe('block membership', () => {
  it('a DST block holding an effect that EFFECT_MAP lists under PRE still matches a DST clause', () => {
    const dstNames = new Set(blockModelOptions(2).map((o) => o.name));
    const entry = Object.entries(EFFECT_MAP).find(([, i]) => i.module === 'PRE' && !dstNames.has(i.name))!;
    const id = Number(entry[0]);
    const preset = createDefaultPreset();
    preset.effects[2] = { ...preset.effects[2], effectId: id, enabled: true };
    const gear = gearOf(preset);
    const data = { favourites: new Set<number>(), setListSlots: () => new Set<number>(), gear: [gear] };
    const spec = { ...EMPTY_FILTER, gear: [{ block: 2, model: entry[1].name }] };
    expect(matchesFilters(0, '', 'x', spec, data)).toBe(true);
    expect(matchesFilters(0, '', 'x', { ...EMPTY_FILTER, gear: [{ block: 0, model: entry[1].name }] }, data)).toBe(false);
  });
});
