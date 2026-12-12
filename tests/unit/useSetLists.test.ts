import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useSetLists } from '@/hooks/useSetLists';
import { STORAGE_KEY } from '@/core/setListStore';

const names = Array.from({ length: 256 }, (_u, i) => `Patch ${i}`);

beforeEach(() => localStorage.clear());

describe('useSetLists', () => {
  it('saves every change at once and loads it back', () => {
    const first = renderHook(() => useSetLists());
    act(() => first.result.current.createList('Gig'));
    act(() => { first.result.current.addToActive([4, 5], names); });
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).lists[0].entries).toHaveLength(2);
    first.unmount();
    const second = renderHook(() => useSetLists());
    expect(second.result.current.activeList?.entries.map((e) => e.slot)).toEqual([4, 5]);
  });

  it('keeps the last 20 steps of undo', () => {
    const { result } = renderHook(() => useSetLists());
    for (let i = 0; i < 25; i++) act(() => result.current.toggleFavourite(i, names));
    for (let i = 0; i < 20; i++) act(() => result.current.undo());
    expect(result.current.canUndo).toBe(false);
    expect(result.current.data.favourites).toHaveLength(5);
  });

  it('does not make an undo step for a change that changes nothing', () => {
    const { result } = renderHook(() => useSetLists());
    act(() => result.current.removeFavourites([3]));
    expect(result.current.canUndo).toBe(false);
  });

  it('refuses a bad file with the reason and changes nothing', () => {
    const { result } = renderHook(() => useSetLists());
    let report = { ok: true, message: '' };
    act(() => { report = result.current.importText('nonsense'); });
    expect(report.ok).toBe(false);
    expect(report.message).not.toBe('');
    expect(result.current.data.lists).toEqual([]);
  });
});
