// Loading and saving the set-list blob in localStorage. Loading never throws
// and never loses data silently: unreadable data is copied aside and reported.
// Saving returns the reason when it fails so the UI can say so.

import { z } from 'zod';
import { clampName, emptyData, isSlot, LIMITS, newId } from './setList';
import type { Favourite, SetEntry, SetList, SetListData } from './setList';

export const STORAGE_KEY = 'gp200:setlists:v1';
export const UNREADABLE_KEY = 'gp200:setlists:v1:unreadable';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export type LoadProblem = { kind: 'unreadable' | 'unavailable'; message: string };
export type SaveResult =
  | { ok: true }
  | { ok: false; kind: 'quota' | 'unavailable' | 'other'; message: string };

const envelope = z.object({
  v: z.literal(1),
  activeListId: z.unknown().optional(),
  lists: z.array(z.unknown()),
  favourites: z.array(z.unknown()).optional(),
});
const entrySchema = z.object({
  id: z.unknown().optional(),
  slot: z.number().int().min(0).max(255),
  name: z.string(),
});
const listSchema = z.object({
  id: z.unknown().optional(),
  name: z.string(),
  updatedAt: z.unknown().optional(),
  entries: z.array(z.unknown()).optional(),
});

/** The browser's localStorage, or null when even touching it throws. */
function defaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** A usable id: the given string if non-empty and unseen, else a fresh one. */
function uniqueId(given: unknown, seen: Set<string>): string {
  const id = typeof given === 'string' && given !== '' && !seen.has(given) ? given : newId();
  seen.add(id);
  return id;
}

/** Keep the valid entries of a list (bad ones are dropped, the rest capped). */
function cleanEntries(raw: unknown[] | undefined): SetEntry[] {
  const seen = new Set<string>();
  const out: SetEntry[] = [];
  for (const item of raw ?? []) {
    const parsed = entrySchema.safeParse(item);
    if (!parsed.success || out.length >= LIMITS.entriesPerList) continue;
    out.push({
      id: uniqueId(parsed.data.id, seen),
      slot: parsed.data.slot,
      name: clampName(parsed.data.name, LIMITS.entryName),
    });
  }
  return out;
}

/** Keep the valid lists (bad ones dropped, ids made unique, counts capped). */
function cleanLists(raw: unknown[]): SetList[] {
  const seen = new Set<string>();
  const out: SetList[] = [];
  for (const item of raw) {
    const parsed = listSchema.safeParse(item);
    if (!parsed.success || out.length >= LIMITS.lists) continue;
    const { id, name, updatedAt, entries } = parsed.data;
    out.push({
      id: uniqueId(id, seen),
      name: clampName(name, LIMITS.listName) || `Set list ${out.length + 1}`,
      updatedAt: typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : 0,
      entries: cleanEntries(entries),
    });
  }
  return out;
}

/** Keep the valid favourites, one per slot. */
function cleanFavourites(raw: unknown[] | undefined): Favourite[] {
  const seen = new Set<number>();
  const out: Favourite[] = [];
  for (const item of raw ?? []) {
    if (typeof item !== 'object' || item === null) continue;
    const { slot, name } = item as { slot?: unknown; name?: unknown };
    if (!isSlot(slot) || typeof name !== 'string' || seen.has(slot)) continue;
    seen.add(slot);
    out.push({ slot, name: clampName(name, LIMITS.entryName) });
  }
  return out;
}

/** Turn parsed JSON into clean data, or null when it is not our format. */
function toData(json: unknown): SetListData | null {
  const top = envelope.safeParse(json);
  if (!top.success) return null;
  const lists = cleanLists(top.data.lists);
  const active = top.data.activeListId;
  const activeListId = typeof active === 'string' && lists.some((l) => l.id === active)
    ? active
    : (lists[0]?.id ?? null);
  return { v: 1, activeListId, lists, favourites: cleanFavourites(top.data.favourites) };
}

/** Read the stored set lists; never throws. */
export function loadSetLists(storage?: StorageLike): {
  data: SetListData;
  problem: LoadProblem | null;
} {
  const store = storage ?? defaultStorage();
  const unavailable = {
    data: emptyData(),
    problem: {
      kind: 'unavailable' as const,
      message: 'This browser is not letting the app read saved set lists (private mode or storage turned off).',
    },
  };
  if (!store) return unavailable;
  let raw: string | null;
  try {
    raw = store.getItem(STORAGE_KEY);
  } catch {
    return unavailable;
  }
  if (raw === null) return { data: emptyData(), problem: null };

  let data: SetListData | null = null;
  try {
    data = toData(JSON.parse(raw));
  } catch {
    data = null;
  }
  if (data) return { data, problem: null };
  try {
    store.setItem(UNREADABLE_KEY, raw);
  } catch {
    // Best effort only.
  }
  return {
    data: emptyData(),
    problem: {
      kind: 'unreadable',
      message: 'The saved set lists could not be read, so you are starting empty. The old data was kept aside in this browser.',
    },
  };
}

/** Whether an error is the storage-full kind. */
function isQuota(error: unknown): boolean {
  const e = error as { name?: string; code?: number } | null;
  return e?.name === 'QuotaExceededError' || e?.name === 'NS_ERROR_DOM_QUOTA_REACHED'
    || e?.code === 22 || e?.code === 1014;
}

/** Write the set lists; returns why when it could not. */
export function saveSetLists(data: SetListData, storage?: StorageLike): SaveResult {
  const store = storage ?? defaultStorage();
  const unavailable: SaveResult = {
    ok: false,
    kind: 'unavailable',
    message: 'This browser is not letting the app save set lists (private mode or storage turned off).',
  };
  if (!store) return unavailable;
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(data));
    return { ok: true };
  } catch (error) {
    if (isQuota(error)) {
      return { ok: false, kind: 'quota', message: 'This browser has no room left to save set lists.' };
    }
    if ((error as { name?: string } | null)?.name === 'SecurityError') return unavailable;
    return { ok: false, kind: 'other', message: 'Set lists could not be saved in this browser.' };
  }
}
