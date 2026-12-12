// Set lists and favourites as React state, kept in localStorage. Every change
// goes through one `apply`: it updates the state, saves at once and remembers
// whether the save worked. Nothing here touches the pedal.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as ops from '@/core/setList';
import type { PatchNames, SetList, SetListData } from '@/core/setList';
import { exportSetLists, mergeImport, parseSetListFile } from '@/core/setListFile';
import { loadSetLists, saveSetLists, STORAGE_KEY } from '@/core/setListStore';
import type { LoadProblem } from '@/core/setListStore';

const UNDO_DEPTH = 20;

export interface ImportReport {
  ok: boolean;
  message: string;
}

export interface SetListsApi {
  data: SetListData;
  activeList: SetList | null;
  /** Why the stored lists could not be read, if they could not. */
  problem: LoadProblem | null;
  /** Why the last save failed; null after a save that worked. */
  saveError: string | null;
  canUndo: boolean;
  undo: () => void;
  createList: (name?: string) => void;
  renameList: (id: string, name: string) => void;
  deleteList: (id: string) => void;
  duplicateList: (id: string) => void;
  setActive: (id: string | null) => void;
  /** Add to the active list, making "Set list N" first when there is none. */
  addToActive: (slots: readonly number[], names: PatchNames) => { added: number; refused: number; listName: string; created: boolean };
  removeEntries: (ids: readonly string[]) => void;
  moveEntries: (ids: readonly string[], insertBefore: number) => void;
  shiftEntries: (ids: readonly string[], delta: -1 | 1) => void;
  toggleFavourite: (slot: number, names: PatchNames) => void;
  addFavourites: (slots: readonly number[], names: PatchNames) => void;
  removeFavourites: (slots: readonly number[]) => void;
  acceptName: (entryId: string, names: PatchNames) => void;
  follow: (entryId: string, names: PatchNames) => void;
  fixAll: (names: PatchNames, ready: boolean) => { followed: number; renamed: number };
  fixFavourites: (names: PatchNames, ready: boolean) => { followed: number; renamed: number };
  importText: (text: string) => ImportReport;
  /** The file to download: every list and the favourites. */
  exportAll: () => { filename: string; text: string };
}

export function useSetLists(): SetListsApi {
  const [loaded] = useState(() => loadSetLists());
  const [data, setData] = useState(loaded.data);
  const [problem, setProblem] = useState<LoadProblem | null>(loaded.problem);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [undoDepth, setUndoDepth] = useState(0);
  const dataRef = useRef(loaded.data);
  const undoRef = useRef<SetListData[]>([]);

  const commit = useCallback((next: SetListData) => {
    dataRef.current = next;
    setData(next);
    const result = saveSetLists(next);
    setSaveError(result.ok ? null : result.message);
  }, []);

  /** Run a change on the latest data; a change that alters nothing is not saved or undoable. */
  const apply = useCallback(<T,>(
    fn: (current: SetListData) => { data: SetListData; result: T },
    undoable = true,
  ): T => {
    const before = dataRef.current;
    const { data: next, result } = fn(before);
    if (next === before) return result;
    if (undoable) {
      undoRef.current = [...undoRef.current, before].slice(-UNDO_DEPTH);
      setUndoDepth(undoRef.current.length);
    }
    commit(next);
    return result;
  }, [commit]);

  const change = useCallback((fn: (current: SetListData, now: number) => SetListData, undoable = true) => {
    apply((current) => ({ data: fn(current, Date.now()), result: undefined }), undoable);
  }, [apply]);

  // Another tab saved: take its data. Reading never saves, so no echo.
  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.key !== STORAGE_KEY && event.key !== null) return;
      const fresh = loadSetLists();
      dataRef.current = fresh.data;
      undoRef.current = [];
      setUndoDepth(0);
      setData(fresh.data);
      setProblem(fresh.problem);
    }
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  return useMemo<SetListsApi>(() => {
    const activeId = data.activeListId;
    const idOrNone = () => dataRef.current.activeListId ?? '';
    return {
      data,
      activeList: data.lists.find((l) => l.id === activeId) ?? null,
      problem,
      saveError,
      canUndo: undoDepth > 0,
      undo: () => {
        const previous = undoRef.current.pop();
        if (!previous) return;
        setUndoDepth(undoRef.current.length);
        commit(previous);
      },
      createList: (name = '') => change((d, now) => ops.createList(d, name, now).data),
      renameList: (id, name) => change((d, now) => ops.renameList(d, id, name, now)),
      deleteList: (id) => change((d) => ops.deleteList(d, id)),
      duplicateList: (id) => change((d, now) => ops.duplicateList(d, id, now).data),
      setActive: (id) => change((d) => ops.setActiveList(d, id), false),
      addToActive: (slots, names) => apply((d) => {
        let current = d;
        const created = d.activeListId === null || !d.lists.some((l) => l.id === d.activeListId);
        if (created) current = ops.createList(d, '', Date.now()).data;
        const id = current.activeListId ?? '';
        const out = ops.addEntries(current, id, slots, names, Date.now());
        const listName = out.data.lists.find((l) => l.id === id)?.name ?? '';
        return { data: out.data, result: { added: out.added, refused: out.refused, listName, created: created && id !== '' } };
      }),
      removeEntries: (ids) => change((d, now) => ops.removeEntries(d, idOrNone(), ids, now)),
      moveEntries: (ids, at) => change((d, now) => ops.moveEntries(d, idOrNone(), ids, at, now)),
      shiftEntries: (ids, delta) => change((d, now) => ops.shiftEntries(d, idOrNone(), ids, delta, now)),
      toggleFavourite: (slot, names) => change((d) => ops.toggleFavourite(d, slot, names[slot] ?? '')),
      addFavourites: (slots, names) => change((d) => ops.addFavourites(d, slots, names)),
      removeFavourites: (slots) => change((d) => ops.removeFavourites(d, slots)),
      acceptName: (entryId, names) => change((d, now) => ops.acceptName(d, idOrNone(), entryId, names, now)),
      follow: (entryId, names) => change((d, now) => ops.followEntry(d, idOrNone(), entryId, names, now)),
      fixAll: (names, ready) => apply((d) => {
        const out = ops.fixAll(d, idOrNone(), names, ready, Date.now());
        return { data: out.data, result: { followed: out.followed, renamed: out.renamed } };
      }),
      fixFavourites: (names, ready) => apply((d) => {
        const out = ops.fixFavourites(d, names, ready);
        return { data: out.data, result: { followed: out.followed, renamed: out.renamed } };
      }),
      importText: (text) => apply<ImportReport>((d) => {
        const parsed = parseSetListFile(text);
        if (!parsed.ok) return { data: d, result: { ok: false, message: parsed.error } };
        const merged = mergeImport(d, parsed, Date.now());
        const parts = [
          `Added ${merged.addedLists} list${merged.addedLists === 1 ? '' : 's'}`,
          `${merged.addedEntries} entr${merged.addedEntries === 1 ? 'y' : 'ies'}`,
          `${merged.addedFavourites} favourite${merged.addedFavourites === 1 ? '' : 's'}`,
        ];
        const skipped = parsed.skippedEntries + parsed.skippedLists + merged.refusedLists;
        const tail = skipped > 0
          ? `. Skipped ${parsed.skippedEntries} bad entr${parsed.skippedEntries === 1 ? 'y' : 'ies'} and ${parsed.skippedLists + merged.refusedLists} list${parsed.skippedLists + merged.refusedLists === 1 ? '' : 's'}.`
          : '.';
        return { data: merged.data, result: { ok: true, message: parts.join(', ') + tail } };
      }),
      exportAll: () => exportSetLists(dataRef.current, undefined, true, new Date()),
    };
  }, [data, problem, saveError, undoDepth, apply, change, commit]);
}
