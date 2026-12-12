import { describe, expect, it } from 'vitest';
import { createDefaultPreset } from '@/core/defaultPreset';
import { getEffectName } from '@/core/effectNames';
import { gearOf } from '@/core/patchGear';
import type { PatchGear } from '@/core/patchGear';
import {
  activeFilterCount, describeClause, EMPTY_FILTER, matchesFilters, unreadGearCount,
} from '@/core/patchFilter';
import type { FilterData, FilterSpec } from '@/core/patchFilter';

const defaultGear = gearOf(createDefaultPreset());
const ampName = getEffectName(defaultGear.ids[3]);

function data(over: Partial<FilterData> = {}): FilterData {
  const gear: (PatchGear | null)[] = Array(256).fill(null);
  gear[1] = defaultGear;
  return {
    favourites: new Set([1]),
    setListSlots: (id) => new Set(id === 'any' ? [1, 2] : id === 'L1' ? [1] : []),
    gear,
    ...over,
  };
}
const spec = (over: Partial<FilterSpec>): FilterSpec => ({ ...EMPTY_FILTER, ...over });

describe('matchesFilters', () => {
  it('passes everything with the empty filter, even unread gear', () => {
    expect(matchesFilters(9, 'A1', null, EMPTY_FILTER, data())).toBe(true);
  });

  it('matches the query on name and label, case-insensitively', () => {
    expect(matchesFilters(1, 'A2', 'Big Lead', spec({ query: 'LEAD' }), data())).toBe(true);
    expect(matchesFilters(1, 'A2', 'Big Lead', spec({ query: ' a2 ' }), data())).toBe(true);
    expect(matchesFilters(1, 'A2', 'Big Lead', spec({ query: 'clean' }), data())).toBe(false);
    expect(matchesFilters(1, 'A2', null, spec({ query: 'a2' }), data())).toBe(true);
  });

  it('applies favourites and set list conditions', () => {
    expect(matchesFilters(1, '', 'x', spec({ favouritesOnly: true }), data())).toBe(true);
    expect(matchesFilters(2, '', 'x', spec({ favouritesOnly: true }), data())).toBe(false);
    expect(matchesFilters(2, '', 'x', spec({ setList: 'any' }), data())).toBe(true);
    expect(matchesFilters(2, '', 'x', spec({ setList: 'L1' }), data())).toBe(false);
    expect(matchesFilters(1, '', 'x', spec({ setList: 'L1' }), data())).toBe(true);
  });

  it('matches gear by block and model, on only unless includeOff', () => {
    const on = spec({ gear: [{ block: 3, model: ampName }] });
    expect(matchesFilters(1, '', 'x', on, data())).toBe(true);
    expect(matchesFilters(1, '', 'x', spec({ gear: [{ block: 3, model: 'Nothing' }] }), data())).toBe(false);
    expect(matchesFilters(1, '', 'x', spec({ gear: [{ block: 3, model: null }] }), data())).toBe(true);
    const dly = spec({ gear: [{ block: 8, model: null }] });
    expect(matchesFilters(1, '', 'x', dly, data())).toBe(false);
    expect(matchesFilters(1, '', 'x', { ...dly, includeOff: true }, data())).toBe(true);
  });

  it('ANDs several clauses and conditions', () => {
    const both = spec({ gear: [{ block: 3, model: null }, { block: 5, model: null }], favouritesOnly: true, query: 'x' });
    expect(matchesFilters(1, '', 'x', both, data())).toBe(true);
    expect(matchesFilters(1, '', 'x', { ...both, gear: [...both.gear, { block: 0, model: null }] }, data())).toBe(false);
  });

  it('never matches a gear clause on a patch with unread gear', () => {
    const s = spec({ gear: [{ block: 3, model: null }], includeOff: true });
    expect(matchesFilters(7, '', 'x', s, data())).toBe(false);
  });
});

describe('helpers', () => {
  it('counts unread gear', () => {
    expect(unreadGearCount([0, 1, 2], data())).toBe(2);
    expect(unreadGearCount([], data())).toBe(0);
  });

  it('counts active filters', () => {
    expect(activeFilterCount(EMPTY_FILTER)).toBe(0);
    expect(activeFilterCount(spec({ query: '   ' }))).toBe(0);
    expect(activeFilterCount(spec({
      query: 'a', favouritesOnly: true, setList: 'any', gear: [{ block: 1, model: null }], includeOff: true,
    }))).toBe(4);
  });

  it('describes clauses', () => {
    expect(describeClause({ block: 3, model: 'JCM800' })).toBe('AMP: JCM800');
    expect(describeClause({ block: 8, model: null })).toBe('DLY: any');
  });
});
