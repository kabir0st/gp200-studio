import { describe, expect, it } from 'vitest';
import {
  acceptName, addEntries, addFavourites, createList, deleteList, duplicateList, emptyData,
  entryStatus, fixAll, fixFavourites, followEntry, isFavourite, LIMITS, moveEntries, newId,
  positionOnPedal, removeEntries, removeFavourites, renameList, setActiveList, shiftEntries,
  stepPosition, toggleFavourite,
} from '@/core/setList';
import type { SetListData } from '@/core/setList';

const blankNames = (): (string | null)[] => Array.from({ length: 256 }, (_, i) => `P${i}`);

function withList(slots: number[], names = blankNames()): { data: SetListData; id: string } {
  const made = createList(emptyData(), 'Gig', 1);
  const added = addEntries(made.data, made.id, slots, names, 2);
  return { data: added.data, id: made.id };
}
const slotsOf = (d: SetListData, id: string) => d.lists.find((l) => l.id === id)!.entries.map((e) => e.slot);
const idsOf = (d: SetListData, id: string) => d.lists.find((l) => l.id === id)!.entries.map((e) => e.id);

describe('ids', () => {
  it('are unique', () => {
    expect(new Set(Array.from({ length: 500 }, newId)).size).toBe(500);
  });
});

describe('lists', () => {
  it('creates, trims, defaults names with the smallest unused number, and activates', () => {
    let r = createList(emptyData(), '  Sunday  ', 5);
    expect(r.data.lists[0].name).toBe('Sunday');
    expect(r.data.activeListId).toBe(r.id);
    r = createList(r.data, '', 6);
    expect(r.data.lists[1].name).toBe('Set list 1');
    r = createList(r.data, '   ', 7);
    expect(r.data.lists[2].name).toBe('Set list 2');
    const gone = deleteList(r.data, r.data.lists[1].id);
    expect(createList(gone, '', 8).data.lists.at(-1)!.name).toBe('Set list 1');
  });

  it('refuses past the limit', () => {
    let data = emptyData();
    for (let i = 0; i < LIMITS.lists; i++) data = createList(data, `L${i}`, 1).data;
    const r = createList(data, 'one more', 2);
    expect(r.id).toBe('');
    expect(r.data).toBe(data);
    expect(duplicateList(data, data.lists[0].id, 2).id).toBe('');
  });

  it('renames with clamp and ignores empty or same names', () => {
    const { data, id } = createList(emptyData(), 'A', 1);
    expect(renameList(data, id, '   ', 2)).toBe(data);
    expect(renameList(data, id, 'A', 2)).toBe(data);
    expect(renameList(data, 'nope', 'B', 2)).toBe(data);
    const r = renameList(data, id, ` ${'x'.repeat(60)} `, 3);
    expect(r.lists[0].name).toHaveLength(40);
    expect(r.lists[0].updatedAt).toBe(3);
  });

  it('deleting the active list falls to the first remaining, then null', () => {
    let d = createList(emptyData(), 'A', 1);
    const a = d.id;
    d = createList(d.data, 'B', 1);
    const b = d.id;
    const afterB = deleteList(d.data, b);
    expect(afterB.activeListId).toBe(a);
    expect(deleteList(afterB, a).activeListId).toBeNull();
    expect(deleteList(d.data, 'nope')).toBe(d.data);
    const keep = deleteList(setActiveList(d.data, b), a);
    expect(keep.activeListId).toBe(b);
  });

  it('duplicates with new ids and unique names', () => {
    const { data, id } = withList([1, 2]);
    const c1 = duplicateList(data, id, 9);
    expect(c1.data.lists[1].name).toBe('Gig copy');
    expect(c1.data.activeListId).toBe(c1.id);
    expect(idsOf(c1.data, c1.id)).not.toEqual(idsOf(c1.data, id));
    expect(slotsOf(c1.data, c1.id)).toEqual([1, 2]);
    const c2 = duplicateList(c1.data, id, 9);
    expect(c2.data.lists[1].name).toBe('Gig copy 2');
    const long = renameList(data, id, 'y'.repeat(40), 1);
    expect(duplicateList(long, id, 1).data.lists[1].name.length).toBeLessThanOrEqual(40);
  });

  it('setActiveList ignores unknown ids', () => {
    const { data } = createList(emptyData(), 'A', 1);
    expect(setActiveList(data, 'nope')).toBe(data);
    expect(setActiveList(data, null).activeListId).toBeNull();
  });
});

describe('addEntries / removeEntries', () => {
  it('adds with remembered names, allows duplicates, skips bad slots', () => {
    const names = blankNames();
    names[7] = 'A very long patch name indeed';
    const made = createList(emptyData(), 'G', 1);
    const r = addEntries(made.data, made.id, [3, 3, 7, -1, 256, 1.5], names, 2);
    expect(r.added).toBe(3);
    expect(r.refused).toBe(3);
    const entries = r.data.lists[0].entries;
    expect(entries.map((e) => e.slot)).toEqual([3, 3, 7]);
    expect(entries[2].name).toHaveLength(16);
    expect(entries[0].id).not.toBe(entries[1].id);
  });

  it('uses an empty name when the name is unknown', () => {
    const made = createList(emptyData(), 'G', 1);
    const r = addEntries(made.data, made.id, [4], Array(256).fill(null), 2);
    expect(r.data.lists[0].entries[0].name).toBe('');
  });

  it('caps a list and returns the same data for nothing or unknown list', () => {
    const made = createList(emptyData(), 'G', 1);
    const full = addEntries(made.data, made.id, Array.from({ length: 300 }, (_, i) => i % 256), blankNames(), 2);
    expect(full.added).toBe(256);
    expect(full.refused).toBe(44);
    expect(addEntries(full.data, made.id, [1], blankNames(), 3).data).toBe(full.data);
    expect(addEntries(made.data, made.id, [], blankNames(), 3).data).toBe(made.data);
    expect(addEntries(made.data, 'x', [1], blankNames(), 3)).toEqual({ data: made.data, added: 0, refused: 1 });
  });

  it('removes by id and leaves other data alone', () => {
    const { data, id } = withList([1, 2, 2, 3]);
    const ids = idsOf(data, id);
    expect(slotsOf(removeEntries(data, id, [ids[1], ids[3]], 5), id)).toEqual([1, 2]);
    expect(removeEntries(data, id, ['nope'], 5)).toBe(data);
    expect(removeEntries(data, id, [], 5)).toBe(data);
  });
});

describe('moveEntries / shiftEntries', () => {
  it('moves a block, keeping its relative order, to a position and to the end', () => {
    const { data, id } = withList([10, 11, 12, 13, 14]);
    const ids = idsOf(data, id);
    expect(slotsOf(moveEntries(data, id, [ids[3], ids[1]], 0, 5), id)).toEqual([11, 13, 10, 12, 14]);
    expect(slotsOf(moveEntries(data, id, [ids[0]], 5, 5), id)).toEqual([11, 12, 13, 14, 10]);
    expect(slotsOf(moveEntries(data, id, [ids[0], ids[1]], 4, 5), id)).toEqual([12, 13, 10, 11, 14]);
  });

  it('returns the same data when nothing changes', () => {
    const { data, id } = withList([1, 2, 3]);
    const ids = idsOf(data, id);
    expect(moveEntries(data, id, [ids[1]], 1, 9)).toBe(data);
    expect(moveEntries(data, id, [ids[1]], 2, 9)).toBe(data);
    expect(moveEntries(data, id, [], 0, 9)).toBe(data);
    expect(moveEntries(data, 'nope', [ids[1]], 0, 9)).toBe(data);
  });

  it('works on duplicates of the same slot by entry id', () => {
    const { data, id } = withList([5, 5, 6]);
    const ids = idsOf(data, id);
    const r = moveEntries(data, id, [ids[1]], 0, 9);
    expect(idsOf(r, id)).toEqual([ids[1], ids[0], ids[2]]);
  });

  it('shifts one place and stops at the ends', () => {
    const { data, id } = withList([1, 2, 3, 4]);
    const ids = idsOf(data, id);
    expect(slotsOf(shiftEntries(data, id, [ids[2]], -1, 5), id)).toEqual([1, 3, 2, 4]);
    expect(slotsOf(shiftEntries(data, id, [ids[1], ids[2]], 1, 5), id)).toEqual([1, 4, 2, 3]);
    expect(shiftEntries(data, id, [ids[0]], -1, 5)).toBe(data);
    expect(shiftEntries(data, id, [ids[3]], 1, 5)).toBe(data);
    expect(shiftEntries(data, id, [ids[0], ids[3]], 1, 5)).toBe(data);
  });

  it('handles an empty list', () => {
    const made = createList(emptyData(), 'E', 1);
    expect(shiftEntries(made.data, made.id, ['x'], 1, 2)).toBe(made.data);
    expect(moveEntries(made.data, made.id, ['x'], 0, 2)).toBe(made.data);
  });
});

describe('favourites', () => {
  it('toggles, adds in bulk, removes', () => {
    const d1 = toggleFavourite(emptyData(), 4, '  Clean  ');
    expect(d1.favourites).toEqual([{ slot: 4, name: 'Clean' }]);
    expect(isFavourite(d1, 4)).toBe(true);
    expect(toggleFavourite(d1, 4, 'x').favourites).toEqual([]);
    expect(toggleFavourite(d1, 999, 'x')).toBe(d1);
    const names = blankNames();
    const d2 = addFavourites(d1, [4, 5, 5, 300], names);
    expect(d2.favourites.map((f) => f.slot)).toEqual([4, 5]);
    expect(addFavourites(d2, [4, 5], names)).toBe(d2);
    expect(removeFavourites(d2, [4]).favourites.map((f) => f.slot)).toEqual([5]);
    expect(removeFavourites(d2, [9])).toBe(d2);
  });
});

describe('entryStatus', () => {
  const names = blankNames();
  names[10] = 'Clean';
  names[20] = 'Lead';
  names[30] = 'INIT';
  names[40] = 'Clean ';
  names[50] = null;

  it('is unknown when names are not ready or the slot is unread', () => {
    expect(entryStatus({ slot: 10, name: 'Clean' }, names, false)).toEqual({ kind: 'unknown' });
    expect(entryStatus({ slot: 50, name: 'Clean' }, names, true)).toEqual({ kind: 'unknown' });
  });

  it('is ok when equal, ignoring case and spaces, or when nothing was remembered', () => {
    expect(entryStatus({ slot: 10, name: ' clean' }, names, true)).toEqual({ kind: 'ok' });
    expect(entryStatus({ slot: 20, name: '' }, names, true)).toEqual({ kind: 'ok' });
  });

  it('is blank when the slot now reads INIT', () => {
    expect(entryStatus({ slot: 30, name: 'Clean' }, names, true)).toEqual({ kind: 'blank' });
    expect(entryStatus({ slot: 30, name: 'init' }, names, true)).toEqual({ kind: 'ok' });
  });

  it('is moved when exactly one other slot carries the name, else changed', () => {
    expect(entryStatus({ slot: 20, name: 'Crunch' }, names, true)).toEqual({ kind: 'changed', now: 'Lead' });
    const n2 = blankNames();
    n2[1] = 'Lead';
    n2[2] = 'Crunch';
    expect(entryStatus({ slot: 1, name: 'Crunch' }, n2, true)).toEqual({ kind: 'moved', now: 'Lead', to: 2 });
    n2[3] = 'crunch';
    expect(entryStatus({ slot: 1, name: 'Crunch' }, n2, true)).toEqual({ kind: 'changed', now: 'Lead' });
  });
});

describe('fixes', () => {
  function scenario() {
    const before = blankNames();
    before[1] = 'One';
    before[2] = 'Two';
    before[3] = 'Three';
    before[4] = 'Four';
    const { data, id } = withList([1, 2, 3, 4, 5], before);
    const now = blankNames();
    now[1] = 'One';        // ok
    now[2] = 'Zwei';       // changed
    now[3] = 'INIT';       // blank
    now[4] = 'Else';       // moved
    now[9] = 'Four';
    return { data, id, now };
  }

  it('acceptName takes the current name', () => {
    const { data, id, now } = scenario();
    const e = data.lists[0].entries[1];
    const r = acceptName(data, id, e.id, now, 7);
    expect(r.lists[0].entries[1].name).toBe('Zwei');
    expect(acceptName(r, id, e.id, now, 8)).toBe(r);
    expect(acceptName(data, id, e.id, Array(256).fill(null), 8)).toBe(data);
  });

  it('followEntry moves to the unique slot and keeps the name', () => {
    const { data, id, now } = scenario();
    const e = data.lists[0].entries[3];
    const r = followEntry(data, id, e.id, now, 7);
    expect(r.lists[0].entries[3]).toMatchObject({ slot: 9, name: 'Four' });
    now[10] = 'Four';
    expect(followEntry(data, id, e.id, now, 7)).toBe(data);
  });

  it('fixAll counts and leaves blank and unknown alone', () => {
    const { data, id, now } = scenario();
    const r = fixAll(data, id, now, true, 9);
    expect(r.followed).toBe(1);
    expect(r.renamed).toBe(1);
    const entries = r.data.lists[0].entries;
    expect(entries.map((e) => e.slot)).toEqual([1, 2, 3, 9, 5]);
    expect(entries[1].name).toBe('Zwei');
    expect(entries[2].name).toBe('Three');
    expect(fixAll(data, id, now, false, 9)).toEqual({ data, followed: 0, renamed: 0 });
    expect(fixAll(r.data, id, now, true, 9).data).toBe(r.data);
  });

  it('fixFavourites follows and renames, dropping collisions', () => {
    const before = blankNames();
    before[1] = 'One';
    before[2] = 'Two';
    before[4] = 'Four';
    let data = addFavourites(emptyData(), [1, 2, 4, 9], before);
    const now = blankNames();
    now[1] = 'One';
    now[2] = 'Zwei';
    now[9] = 'Four';
    const r = fixFavourites(data, now, true);
    expect(r.followed).toBe(1);
    expect(r.renamed).toBe(2);
    expect(r.data.favourites.map((f) => f.slot)).toEqual([1, 2, 9]);
    expect(fixFavourites(data, now, false)).toEqual({ data, followed: 0, renamed: 0 });
    data = emptyData();
    expect(fixFavourites(data, now, true).data).toBe(data);
  });
});

describe('navigation', () => {
  const entries = [{ slot: 5 }, { slot: 7 }, { slot: 5 }, { slot: 9 }];

  it('positionOnPedal handles none, one and duplicates', () => {
    expect(positionOnPedal([], 5, null)).toBeNull();
    expect(positionOnPedal(entries, 1, 0)).toBeNull();
    expect(positionOnPedal(entries, 7, 3)).toBe(1);
    expect(positionOnPedal(entries, 5, null)).toBe(0);
    expect(positionOnPedal(entries, 5, 0)).toBe(0);
    expect(positionOnPedal(entries, 5, 1)).toBe(2);
    expect(positionOnPedal(entries, 5, 3)).toBe(0);
  });

  it('stepPosition does not wrap', () => {
    expect(stepPosition(0, null, 1)).toBeNull();
    expect(stepPosition(3, null, 1)).toBe(0);
    expect(stepPosition(3, null, -1)).toBe(2);
    expect(stepPosition(3, 0, -1)).toBeNull();
    expect(stepPosition(3, 2, 1)).toBeNull();
    expect(stepPosition(3, 1, 1)).toBe(2);
    expect(stepPosition(3, 1, -1)).toBe(0);
  });
});
