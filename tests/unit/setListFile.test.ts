import { describe, expect, it } from 'vitest';
import { addEntries, addFavourites, createList, emptyData, LIMITS } from '@/core/setList';
import type { SetListData } from '@/core/setList';
import { exportSetLists, FILE_FORMAT, MAX_IMPORT_BYTES, mergeImport, parseSetListFile } from '@/core/setListFile';

const NAMES = Array.from({ length: 256 }, (_, i) => `P${i}`);
const NOW = new Date('2026-12-12T10:00:00Z');

function sample(): SetListData {
  let d = createList(emptyData(), 'Sunday Gig!', 1);
  d = { ...d, data: addEntries(d.data, d.id, [1, 2, 2], NAMES, 2).data };
  d = createList(d.data, 'Studio', 3);
  return addFavourites(d.data, [7, 8], NAMES);
}

function parsedOk(text: string) {
  const r = parseSetListFile(text);
  if (!r.ok) throw new Error(r.error);
  return r;
}

describe('exportSetLists', () => {
  it('writes pretty JSON and a dated name', () => {
    const { filename, text } = exportSetLists(sample(), undefined, true, NOW);
    expect(filename).toBe('gp200-set-lists-2026-12-12.json');
    const json = JSON.parse(text);
    expect(json).toMatchObject({ format: FILE_FORMAT, version: 1, exportedAt: NOW.toISOString() });
    expect(json.lists).toHaveLength(2);
    expect(json.lists[0].entries[0]).toEqual({ slot: 1, name: 'P1' });
    expect(json.favourites).toHaveLength(2);
    expect(text).toContain('\n  ');
  });

  it('names a single-list file after the list and can leave favourites out', () => {
    const d = sample();
    const { filename, text } = exportSetLists(d, [d.lists[0].id], false, NOW);
    expect(filename).toBe('gp200-set-list-sunday-gig-2026-12-12.json');
    expect(JSON.parse(text).lists).toHaveLength(1);
    expect(JSON.parse(text).favourites).toEqual([]);
  });
});

describe('parseSetListFile', () => {
  it('round-trips through merge', () => {
    const d = sample();
    const parsed = parsedOk(exportSetLists(d, undefined, true, NOW).text);
    expect(parsed.skippedEntries + parsed.skippedLists).toBe(0);
    const r = mergeImport(emptyData(), parsed, 5);
    expect(r.addedLists).toBe(2);
    expect(r.addedEntries).toBe(3);
    expect(r.addedFavourites).toBe(2);
    expect(r.data.lists.map((l) => l.name)).toEqual(['Sunday Gig!', 'Studio']);
    expect(r.data.lists[0].entries.map((e) => [e.slot, e.name])).toEqual([[1, 'P1'], [2, 'P2'], [2, 'P2']]);
    expect(r.data.activeListId).toBe(r.data.lists[1].id);
  });

  it('explains each kind of failure', () => {
    const err = (t: string) => {
      const r = parseSetListFile(t);
      return r.ok ? '' : r.error;
    };
    expect(err('nope{')).toContain('not valid JSON');
    expect(err('[]')).toBe('This file is not a GP200 Studio set list file.');
    expect(err('{"format":"other","version":1}')).toContain('not a GP200 Studio set list file');
    expect(err(JSON.stringify({ format: FILE_FORMAT, version: 2, lists: [] }))).toContain('newer version');
    expect(err(JSON.stringify({ format: FILE_FORMAT, lists: [] }))).toContain('version');
    expect(err(JSON.stringify({ format: FILE_FORMAT, version: 1, lists: [], favourites: [] }))).toContain('no set lists');
    expect(err(' '.repeat(MAX_IMPORT_BYTES + 1))).toContain('too large');
  });

  it('skips bad entries and lists, and clamps names', () => {
    const text = JSON.stringify({
      format: FILE_FORMAT,
      version: 1,
      lists: [
        { name: 'x'.repeat(100), entries: [
          { slot: 1, name: 'y'.repeat(50) }, { slot: 256, name: 'a' }, { slot: 'a', name: 'a' },
          { slot: 2 }, 5, { slot: 3, name: 'ok' },
        ] },
        { entries: [] },
        'bad',
        { name: 'No entries array' },
      ],
      favourites: [{ slot: 4, name: 'f' }, { slot: 4, name: 'g' }, { slot: -1, name: 'f' }],
    });
    const r = parsedOk(text);
    expect(r.lists).toHaveLength(1);
    expect(r.lists[0].name).toHaveLength(40);
    expect(r.lists[0].entries.map((e) => e.slot)).toEqual([1, 3]);
    expect(r.lists[0].entries[0].name).toHaveLength(16);
    expect(r.skippedEntries).toBe(4 + 1);
    expect(r.skippedLists).toBe(3);
    expect(r.favourites).toEqual([{ slot: 4, name: 'f' }]);
  });

  it('accepts a file with only favourites', () => {
    const r = parsedOk(JSON.stringify({ format: FILE_FORMAT, version: 1, favourites: [{ slot: 1, name: 'a' }] }));
    expect(r.lists).toEqual([]);
    expect(r.favourites).toHaveLength(1);
  });

  it('caps entries per list and counts the rest as skipped', () => {
    const entries = Array.from({ length: 300 }, (_, i) => ({ slot: i % 256, name: 'a' }));
    const r = parsedOk(JSON.stringify({ format: FILE_FORMAT, version: 1, lists: [{ name: 'L', entries }] }));
    expect(r.lists[0].entries).toHaveLength(256);
    expect(r.skippedEntries).toBe(44);
  });
});

describe('mergeImport', () => {
  const imported = (name: string) => ({ name, entries: [{ slot: 1, name: 'a' }] });

  it('gives duplicate names a number', () => {
    const base = sample();
    const r = mergeImport(base, { lists: [imported('Studio'), imported('Studio'), imported('studio')], favourites: [] }, 9);
    expect(r.data.lists.slice(2).map((l) => l.name)).toEqual(['Studio (2)', 'Studio (3)', 'studio (4)']);
    expect(r.data.lists).toHaveLength(5);
    expect(new Set(r.data.lists.map((l) => l.id)).size).toBe(5);
  });

  it('keeps names within 40 characters when numbering', () => {
    const long = 'z'.repeat(40);
    const r = mergeImport(mergeImport(emptyData(), { lists: [imported(long)], favourites: [] }, 1).data,
      { lists: [imported(long)], favourites: [] }, 2);
    expect(r.data.lists[1].name.length).toBeLessThanOrEqual(40);
    expect(r.data.lists[1].name.endsWith(' (2)')).toBe(true);
  });

  it('respects the list limit', () => {
    let d = emptyData();
    for (let i = 0; i < LIMITS.lists - 1; i++) d = createList(d, `L${i}`, 1).data;
    const r = mergeImport(d, { lists: [imported('a'), imported('b'), imported('c')], favourites: [] }, 2);
    expect(r.addedLists).toBe(1);
    expect(r.refusedLists).toBe(2);
    expect(r.data.lists).toHaveLength(LIMITS.lists);
  });

  it('merges favourites by slot, keeping existing, and leaves the active list when no list is added', () => {
    const base = sample();
    const r = mergeImport(base, { lists: [], favourites: [{ slot: 7, name: 'new' }, { slot: 50, name: 'n' }] }, 2);
    expect(r.addedFavourites).toBe(1);
    expect(r.data.favourites.find((f) => f.slot === 7)!.name).toBe('P7');
    expect(r.data.activeListId).toBe(base.activeListId);
    expect(mergeImport(base, { lists: [], favourites: [{ slot: 7, name: 'x' }] }, 2).data).toBe(base);
  });
});
