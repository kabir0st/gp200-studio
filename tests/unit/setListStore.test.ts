import { describe, expect, it } from 'vitest';
import { addEntries, createList, emptyData } from '@/core/setList';
import { loadSetLists, saveSetLists, STORAGE_KEY, UNREADABLE_KEY } from '@/core/setListStore';

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
  };
}
const throwing = (error: unknown) => ({
  getItem: () => { throw error; },
  setItem: () => { throw error; },
});

function sample() {
  const made = createList(emptyData(), 'Gig', 1);
  return addEntries(made.data, made.id, [1, 2], Array(256).fill('Name'), 2).data;
}

describe('loadSetLists', () => {
  it('missing key gives empty data and no problem', () => {
    expect(loadSetLists(fakeStorage())).toEqual({ data: emptyData(), problem: null });
  });

  it('round-trips through save', () => {
    const store = fakeStorage();
    const data = sample();
    expect(saveSetLists(data, store)).toEqual({ ok: true });
    expect(loadSetLists(store)).toEqual({ data, problem: null });
  });

  it('reports unavailable storage', () => {
    const r = loadSetLists(throwing(new Error('denied')));
    expect(r.data).toEqual(emptyData());
    expect(r.problem?.kind).toBe('unavailable');
  });

  it('keeps unreadable JSON aside and starts empty', () => {
    const store = fakeStorage({ [STORAGE_KEY]: '{not json' });
    const r = loadSetLists(store);
    expect(r.problem?.kind).toBe('unreadable');
    expect(r.data).toEqual(emptyData());
    expect(store.map.get(UNREADABLE_KEY)).toBe('{not json');
  });

  it('treats wrong version and wrong shape as unreadable, even if the copy fails', () => {
    const wrong = JSON.stringify({ v: 2, lists: [] });
    expect(loadSetLists(fakeStorage({ [STORAGE_KEY]: wrong })).problem?.kind).toBe('unreadable');
    expect(loadSetLists(fakeStorage({ [STORAGE_KEY]: '[]' })).problem?.kind).toBe('unreadable');
    expect(loadSetLists(fakeStorage({ [STORAGE_KEY]: '{"v":1}' })).problem?.kind).toBe('unreadable');
    const store = {
      getItem: () => wrong,
      setItem: () => { throw new Error('full'); },
    };
    expect(loadSetLists(store).problem?.kind).toBe('unreadable');
  });

  it('cleans partly bad data without reporting a problem', () => {
    const raw = JSON.stringify({
      v: 1,
      activeListId: 'gone',
      lists: [
        { id: 'a', name: '  A  ', updatedAt: 5, entries: [
          { id: 'e1', slot: 3, name: 'x'.repeat(40) },
          { id: 'e1', slot: 4, name: 'dup id' },
          { slot: 300, name: 'bad slot' },
          { slot: 1.5, name: 'bad slot' },
          { slot: 2 },
          null,
          { slot: 6, name: 'noid' },
        ] },
        { id: 'a', name: 'B' },
        { id: 'c', name: '', entries: 'oops' },
        42,
        { id: 'd', name: 'D', entries: [] },
      ],
      favourites: [{ slot: 1, name: 'f' }, { slot: 1, name: 'again' }, { slot: -1, name: 'x' }, 'no'],
    });
    const r = loadSetLists(fakeStorage({ [STORAGE_KEY]: raw }));
    expect(r.problem).toBeNull();
    const [a, b, d] = r.data.lists;
    expect(r.data.lists).toHaveLength(3);
    expect(a.name).toBe('A');
    expect(a.entries.map((e) => e.slot)).toEqual([3, 4, 6]);
    expect(a.entries[0].name).toHaveLength(16);
    expect(new Set(a.entries.map((e) => e.id)).size).toBe(3);
    expect(b.id).not.toBe('a');
    expect(b.name).toBe('B');
    expect(d.id).toBe('d');
    expect(r.data.activeListId).toBe('a');
    expect(r.data.favourites).toEqual([{ slot: 1, name: 'f' }]);
  });

  it('caps counts to the limits', () => {
    const entries = Array.from({ length: 300 }, (_, i) => ({ slot: i % 256, name: 'x' }));
    const lists = Array.from({ length: 60 }, (_, i) => ({ id: `l${i}`, name: `L${i}`, entries: i === 0 ? entries : [] }));
    const favourites = Array.from({ length: 300 }, (_, i) => ({ slot: i, name: 'x' }));
    const r = loadSetLists(fakeStorage({ [STORAGE_KEY]: JSON.stringify({ v: 1, lists, favourites }) }));
    expect(r.data.lists).toHaveLength(50);
    expect(r.data.lists[0].entries).toHaveLength(256);
    expect(r.data.favourites).toHaveLength(256);
  });

  it('keeps a valid active list id', () => {
    const raw = JSON.stringify({ v: 1, activeListId: 'b', lists: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] });
    expect(loadSetLists(fakeStorage({ [STORAGE_KEY]: raw })).data.activeListId).toBe('b');
  });
});

describe('saveSetLists', () => {
  it('classifies a quota error by name and by code', () => {
    const named = Object.assign(new Error('full'), { name: 'QuotaExceededError' });
    const coded = Object.assign(new Error('full'), { code: 1014 });
    const code22 = Object.assign(new Error('full'), { code: 22 });
    for (const e of [named, coded, code22]) {
      const r = saveSetLists(emptyData(), throwing(e));
      expect(r).toMatchObject({ ok: false, kind: 'quota', message: 'This browser has no room left to save set lists.' });
    }
  });

  it('classifies a security error as unavailable', () => {
    const e = Object.assign(new Error('no'), { name: 'SecurityError' });
    const r = saveSetLists(emptyData(), throwing(e));
    expect(r).toMatchObject({ ok: false, kind: 'unavailable' });
    expect(!r.ok && r.message).toContain('private mode');
  });

  it('classifies anything else as other', () => {
    expect(saveSetLists(emptyData(), throwing(new Error('weird')))).toMatchObject({ ok: false, kind: 'other' });
  });

  it('uses the default localStorage when none is given', () => {
    localStorage.clear();
    expect(saveSetLists(emptyData())).toEqual({ ok: true });
    expect(loadSetLists().data).toEqual(emptyData());
  });
});
