// Set lists and favourites: pure data helpers. A set list is an ordered list of
// pedal slots, each with the patch name remembered when it was added, so the
// app can tell when the pedal's patch in that slot has since changed.
// Nothing here talks to the pedal or to storage.

import { moveBlock, shiftBlock } from './slotOrder';

export const LIMITS = { lists: 50, entriesPerList: 256, listName: 40, entryName: 16 } as const;

export interface SetEntry {
  id: string;
  slot: number;
  name: string;
}

export interface SetList {
  id: string;
  name: string;
  updatedAt: number;
  entries: SetEntry[];
}

export interface Favourite {
  slot: number;
  name: string;
}

export interface SetListData {
  v: 1;
  activeListId: string | null;
  lists: SetList[];
  favourites: Favourite[];
}

export type EntryStatus =
  | { kind: 'ok' }
  | { kind: 'changed'; now: string }
  | { kind: 'moved'; now: string; to: number }
  | { kind: 'blank' }
  | { kind: 'unknown' };

export type PatchNames = readonly (string | null)[];

/** A fresh, empty store. */
export function emptyData(): SetListData {
  return { v: 1, activeListId: null, lists: [], favourites: [] };
}

let idCounter = 0;

/** A new unique id (crypto.randomUUID when present, else counter + random). */
export function newId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  idCounter += 1;
  return `id-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Valid pedal slot: an integer 0..255. */
export function isSlot(slot: unknown): slot is number {
  return typeof slot === 'number' && Number.isInteger(slot) && slot >= 0 && slot <= 255;
}

/** Trim and cut a name to `max` characters. */
export function clampName(name: string, max: number): string {
  return name.trim().slice(0, max);
}

function norm(name: string): string {
  return name.trim().toLowerCase();
}

function nameAt(names: PatchNames, slot: number): string | null {
  return names[slot] ?? null;
}

// ---------------------------------------------------------------- lists

/** Replace one list through `fn`; the same data comes back when `fn` changes nothing. */
function updateList(
  data: SetListData,
  listId: string,
  fn: (list: SetList) => SetList,
): SetListData {
  const at = data.lists.findIndex((l) => l.id === listId);
  if (at < 0) return data;
  const next = fn(data.lists[at]);
  if (next === data.lists[at]) return data;
  const lists = data.lists.slice();
  lists[at] = next;
  return { ...data, lists };
}

function withEntries(list: SetList, entries: SetEntry[], now: number): SetList {
  return { ...list, entries, updatedAt: now };
}

/** The smallest "Set list N" not used by any list. */
function defaultListName(data: SetListData): string {
  const used = new Set(data.lists.map((l) => norm(l.name)));
  let n = 1;
  while (used.has(`set list ${n}`)) n++;
  return `Set list ${n}`;
}

/** Add an empty list and make it active. Past the limit: same data, id ''. */
export function createList(
  data: SetListData,
  name: string,
  now: number,
): { data: SetListData; id: string } {
  if (data.lists.length >= LIMITS.lists) return { data, id: '' };
  const clean = clampName(name, LIMITS.listName) || defaultListName(data);
  const id = newId();
  const list: SetList = { id, name: clean, updatedAt: now, entries: [] };
  return { data: { ...data, activeListId: id, lists: [...data.lists, list] }, id };
}

/** Rename a list (trimmed, 40 characters at most); an empty name changes nothing. */
export function renameList(data: SetListData, id: string, name: string, now: number): SetListData {
  const clean = clampName(name, LIMITS.listName);
  if (!clean) return data;
  return updateList(data, id, (l) => (l.name === clean ? l : { ...l, name: clean, updatedAt: now }));
}

/** Remove a list; the active one falls to the first remaining, or null. */
export function deleteList(data: SetListData, id: string): SetListData {
  if (!data.lists.some((l) => l.id === id)) return data;
  const lists = data.lists.filter((l) => l.id !== id);
  const activeListId = data.activeListId === id
    ? (lists[0]?.id ?? null)
    : data.activeListId;
  return { ...data, lists, activeListId };
}

/** A name like "X copy", "X copy 2" that no list has yet (fits 40 characters). */
function copyName(data: SetListData, base: string): string {
  const used = new Set(data.lists.map((l) => norm(l.name)));
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? ' copy' : ` copy ${n}`;
    const candidate = base.slice(0, LIMITS.listName - suffix.length).trimEnd() + suffix;
    if (!used.has(norm(candidate))) return candidate;
  }
}

/** Copy a list (new ids) right after the original and make the copy active. */
export function duplicateList(
  data: SetListData,
  id: string,
  now: number,
): { data: SetListData; id: string } {
  const at = data.lists.findIndex((l) => l.id === id);
  if (at < 0 || data.lists.length >= LIMITS.lists) return { data, id: '' };
  const source = data.lists[at];
  const copy: SetList = {
    id: newId(),
    name: copyName(data, source.name),
    updatedAt: now,
    entries: source.entries.map((e) => ({ ...e, id: newId() })),
  };
  const lists = [...data.lists.slice(0, at + 1), copy, ...data.lists.slice(at + 1)];
  return { data: { ...data, activeListId: copy.id, lists }, id: copy.id };
}

/** Choose the active list (unknown ids and no-ops leave the data alone). */
export function setActiveList(data: SetListData, id: string | null): SetListData {
  if (data.activeListId === id) return data;
  if (id !== null && !data.lists.some((l) => l.id === id)) return data;
  return { ...data, activeListId: id };
}

// -------------------------------------------------------------- entries

/** Append patches (duplicates of a slot allowed); `refused` counts bad slots and overflow. */
export function addEntries(
  data: SetListData,
  listId: string,
  slots: readonly number[],
  names: PatchNames,
  now: number,
): { data: SetListData; added: number; refused: number } {
  const list = data.lists.find((l) => l.id === listId);
  if (!list) return { data, added: 0, refused: slots.length };
  const room = LIMITS.entriesPerList - list.entries.length;
  const fresh: SetEntry[] = [];
  for (const slot of slots) {
    if (!isSlot(slot) || fresh.length >= room) continue;
    fresh.push({ id: newId(), slot, name: clampName(names[slot] ?? '', LIMITS.entryName) });
  }
  const refused = slots.length - fresh.length;
  if (fresh.length === 0) return { data, added: 0, refused };
  const next = updateList(data, listId, (l) => withEntries(l, [...l.entries, ...fresh], now));
  return { data: next, added: fresh.length, refused };
}

/** Remove the entries with these ids. */
export function removeEntries(
  data: SetListData,
  listId: string,
  entryIds: readonly string[],
  now: number,
): SetListData {
  const gone = new Set(entryIds);
  return updateList(data, listId, (l) => {
    const entries = l.entries.filter((e) => !gone.has(e.id));
    return entries.length === l.entries.length ? l : withEntries(l, entries, now);
  });
}

/** Apply a move to the entry order through an index permutation. */
function reorder(
  data: SetListData,
  listId: string,
  entryIds: readonly string[],
  now: number,
  move: (order: number[], positions: number[]) => number[],
): SetListData {
  return updateList(data, listId, (l) => {
    const chosen = new Set(entryIds);
    const positions = l.entries.flatMap((e, i) => (chosen.has(e.id) ? [i] : []));
    if (positions.length === 0) return l;
    const identity = l.entries.map((_, i) => i);
    const order = move(identity, positions);
    if (order === identity) return l;
    return withEntries(l, order.map((i) => l.entries[i]), now);
  });
}

/** Move the entries as one block (relative order kept) before position `insertBefore`. */
export function moveEntries(
  data: SetListData,
  listId: string,
  entryIds: readonly string[],
  insertBefore: number,
  now: number,
): SetListData {
  return reorder(data, listId, entryIds, now, (order, positions) =>
    moveBlock(order, positions, insertBefore).order);
}

/** Move the entries one place up (-1) or down (+1); stops at the ends. */
export function shiftEntries(
  data: SetListData,
  listId: string,
  entryIds: readonly string[],
  delta: -1 | 1,
  now: number,
): SetListData {
  return reorder(data, listId, entryIds, now, (order, positions) =>
    shiftBlock(order, positions, delta).order);
}

// ----------------------------------------------------------- favourites

/** Whether the slot is a favourite. */
export function isFavourite(data: SetListData, slot: number): boolean {
  return data.favourites.some((f) => f.slot === slot);
}

/** Star or unstar a slot (the name is remembered when starring). */
export function toggleFavourite(data: SetListData, slot: number, name: string): SetListData {
  if (!isSlot(slot)) return data;
  if (isFavourite(data, slot)) return removeFavourites(data, [slot]);
  const fav = { slot, name: clampName(name, LIMITS.entryName) };
  return { ...data, favourites: [...data.favourites, fav] };
}

/** Star several slots at once; ones already starred keep their record. */
export function addFavourites(
  data: SetListData,
  slots: readonly number[],
  names: PatchNames,
): SetListData {
  const have = new Set(data.favourites.map((f) => f.slot));
  const fresh: Favourite[] = [];
  for (const slot of slots) {
    if (!isSlot(slot) || have.has(slot)) continue;
    have.add(slot);
    fresh.push({ slot, name: clampName(names[slot] ?? '', LIMITS.entryName) });
  }
  return fresh.length === 0 ? data : { ...data, favourites: [...data.favourites, ...fresh] };
}

/** Unstar these slots. */
export function removeFavourites(data: SetListData, slots: readonly number[]): SetListData {
  const gone = new Set(slots);
  const favourites = data.favourites.filter((f) => !gone.has(f.slot));
  return favourites.length === data.favourites.length ? data : { ...data, favourites };
}

// --------------------------------------------------------------- status

/** Slots other than `slot` that currently carry `name` (non-empty, trimmed, any case). */
function slotsCarrying(names: PatchNames, name: string, except: number): number[] {
  const wanted = norm(name);
  if (!wanted) return [];
  const found: number[] = [];
  names.forEach((n, i) => {
    if (i !== except && n !== null && norm(n) === wanted) found.push(i);
  });
  return found;
}

/** How a remembered patch compares with the pedal's names (never warns when unknowable). */
export function entryStatus(
  entry: { slot: number; name: string },
  names: PatchNames,
  namesReady: boolean,
): EntryStatus {
  const current = namesReady ? nameAt(names, entry.slot) : null;
  if (current === null) return { kind: 'unknown' };
  const remembered = norm(entry.name);
  const now = norm(current);
  if (remembered === '' || now === remembered) return { kind: 'ok' };
  if (now === 'init') return { kind: 'blank' };
  const elsewhere = slotsCarrying(names, entry.name, entry.slot);
  if (elsewhere.length === 1) return { kind: 'moved', now: current, to: elsewhere[0] };
  return { kind: 'changed', now: current };
}

/** Same check for a favourite. */
export const favouriteStatus = entryStatus;

// ---------------------------------------------------------------- fixes

/** The fix for one record, or null when it needs none (moved follows, changed renames). */
function fixOf(
  rec: { slot: number; name: string },
  names: PatchNames,
  namesReady: boolean,
): { slot: number; name: string; how: 'followed' | 'renamed' } | null {
  const status = entryStatus(rec, names, namesReady);
  if (status.kind === 'moved') return { slot: status.to, name: rec.name, how: 'followed' };
  if (status.kind === 'changed') return { slot: rec.slot, name: clampName(status.now, LIMITS.entryName), how: 'renamed' };
  return null;
}

/** Take the pedal's current name for the entry. */
export function acceptName(
  data: SetListData,
  listId: string,
  entryId: string,
  names: PatchNames,
  now: number,
): SetListData {
  return updateList(data, listId, (l) => {
    const entry = l.entries.find((e) => e.id === entryId);
    const current = entry ? nameAt(names, entry.slot) : null;
    if (!entry || current === null) return l;
    const name = clampName(current, LIMITS.entryName);
    if (name === entry.name) return l;
    return withEntries(l, l.entries.map((e) => (e === entry ? { ...e, name } : e)), now);
  });
}

/** Point the entry at the one slot that now carries its remembered name. */
export function followEntry(
  data: SetListData,
  listId: string,
  entryId: string,
  names: PatchNames,
  now: number,
): SetListData {
  return updateList(data, listId, (l) => {
    const entry = l.entries.find((e) => e.id === entryId);
    if (!entry) return l;
    const found = slotsCarrying(names, entry.name, entry.slot);
    if (found.length !== 1) return l;
    return withEntries(l, l.entries.map((e) => (e === entry ? { ...e, slot: found[0] } : e)), now);
  });
}

/** Fix every moved (follow) and changed (accept) entry of a list. */
export function fixAll(
  data: SetListData,
  listId: string,
  names: PatchNames,
  namesReady: boolean,
  now: number,
): { data: SetListData; followed: number; renamed: number } {
  let followed = 0;
  let renamed = 0;
  const next = updateList(data, listId, (l) => {
    const entries = l.entries.map((e) => {
      const fix = fixOf(e, names, namesReady);
      if (!fix) return e;
      if (fix.how === 'followed') followed++; else renamed++;
      return { ...e, slot: fix.slot, name: fix.name };
    });
    return followed + renamed === 0 ? l : withEntries(l, entries, now);
  });
  return { data: next, followed, renamed };
}

/** Fix every moved and changed favourite (a followed one that lands on a starred slot is dropped). */
export function fixFavourites(
  data: SetListData,
  names: PatchNames,
  namesReady: boolean,
): { data: SetListData; followed: number; renamed: number } {
  let followed = 0;
  let renamed = 0;
  const seen = new Set<number>();
  const favourites: Favourite[] = [];
  for (const f of data.favourites) {
    const fix = fixOf(f, names, namesReady);
    if (fix) {
      if (fix.how === 'followed') followed++; else renamed++;
    }
    const out = fix ? { slot: fix.slot, name: fix.name } : f;
    if (seen.has(out.slot)) continue;
    seen.add(out.slot);
    favourites.push(out);
  }
  if (followed + renamed === 0) return { data, followed, renamed };
  return { data: { ...data, favourites }, followed, renamed };
}

// ----------------------------------------------------------- navigation

/** Index of the entry for the slot the pedal is on; among duplicates, the first at or after `lastIndex` (wrapping). */
export function positionOnPedal(
  entries: readonly { slot: number }[],
  currentSlot: number,
  lastIndex: number | null,
): number | null {
  const hits = entries.flatMap((e, i) => (e.slot === currentSlot ? [i] : []));
  if (hits.length === 0) return null;
  if (lastIndex === null) return hits[0];
  return hits.find((i) => i >= lastIndex) ?? hits[0];
}

/** Next/previous position without wrapping; from null, next is 0 and previous is the last. */
export function stepPosition(length: number, from: number | null, delta: -1 | 1): number | null {
  if (length <= 0) return null;
  if (from === null) return delta > 0 ? 0 : length - 1;
  const to = from + delta;
  return to < 0 || to >= length ? null : to;
}
