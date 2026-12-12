// Exporting set lists to a .json file and importing them back. Importing only
// ever adds lists; bad entries are skipped and counted, never silently lost.

import { clampName, isSlot, LIMITS, newId } from './setList';
import type { Favourite, SetList, SetListData } from './setList';

export const FILE_FORMAT = 'gp200-studio-set-lists';
export const MAX_IMPORT_BYTES = 1_000_000;

export interface ImportedList {
  name: string;
  entries: { slot: number; name: string }[];
}

export type ParsedSetListFile =
  | {
    ok: true;
    lists: ImportedList[];
    favourites: Favourite[];
    skippedEntries: number;
    skippedLists: number;
  }
  | { ok: false; error: string };

/** A short lowercase file-name piece from a list name. */
function slug(name: string): string {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
  return s.replace(/-+$/, '') || 'list';
}

/** The JSON text and file name for the chosen lists (all when none are chosen). */
export function exportSetLists(
  data: SetListData,
  listIds: string[] | undefined,
  includeFavourites: boolean,
  now: Date,
): { filename: string; text: string } {
  const chosen = listIds ? data.lists.filter((l) => listIds.includes(l.id)) : data.lists;
  const body = {
    format: FILE_FORMAT,
    version: 1,
    exportedAt: now.toISOString(),
    lists: chosen.map((l) => ({
      name: l.name,
      entries: l.entries.map((e) => ({ slot: e.slot, name: e.name })),
    })),
    favourites: includeFavourites ? data.favourites.map((f) => ({ slot: f.slot, name: f.name })) : [],
  };
  const date = now.toISOString().slice(0, 10);
  const filename = chosen.length === 1
    ? `gp200-set-list-${slug(chosen[0].name)}-${date}.json`
    : `gp200-set-lists-${date}.json`;
  return { filename, text: JSON.stringify(body, null, 2) };
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

/** Valid {slot, name} records from raw items; the rest are counted as skipped. */
function readRecords(raw: unknown, max: number): { items: { slot: number; name: string }[]; skipped: number } {
  const items: { slot: number; name: string }[] = [];
  if (!Array.isArray(raw)) return { items, skipped: 0 };
  let skipped = 0;
  for (const r of raw) {
    if (isRecord(r) && isSlot(r.slot) && typeof r.name === 'string' && items.length < max) {
      items.push({ slot: r.slot, name: clampName(r.name, LIMITS.entryName) });
    } else {
      skipped++;
    }
  }
  return { items, skipped };
}

/** Check and read a set list file's text. */
export function parseSetListFile(text: string): ParsedSetListFile {
  if (text.length > MAX_IMPORT_BYTES || new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) {
    return { ok: false, error: 'This file is too large to be a set list file (over 1 MB).' };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: 'This file is not valid JSON, so it cannot be a set list file.' };
  }
  if (!isRecord(json) || json.format !== FILE_FORMAT) {
    return { ok: false, error: 'This file is not a GP200 Studio set list file.' };
  }
  if (typeof json.version !== 'number' || !Number.isInteger(json.version) || json.version < 1) {
    return { ok: false, error: 'This set list file has no usable version number.' };
  }
  if (json.version > 1) {
    return { ok: false, error: 'This set list file was made by a newer version of GP200 Studio. Update the app to open it.' };
  }
  const lists: ImportedList[] = [];
  let skippedLists = 0;
  let skippedEntries = 0;
  for (const raw of Array.isArray(json.lists) ? json.lists : []) {
    if (!isRecord(raw) || typeof raw.name !== 'string' || !Array.isArray(raw.entries)) {
      skippedLists++;
      continue;
    }
    const { items, skipped } = readRecords(raw.entries, LIMITS.entriesPerList);
    skippedEntries += skipped;
    lists.push({ name: clampName(raw.name, LIMITS.listName) || 'Imported list', entries: items });
  }
  const favs = readRecords(json.favourites, 256);
  skippedEntries += favs.skipped;
  const seen = new Set<number>();
  const favourites = favs.items.filter((f) => !seen.has(f.slot) && seen.add(f.slot));
  if (lists.length === 0 && favourites.length === 0) {
    return { ok: false, error: 'This file has no set lists or favourites that can be used.' };
  }
  return { ok: true, lists, favourites, skippedEntries, skippedLists };
}

/** A list name that no existing list has: "X", "X (2)", "X (3)", ... (40 characters). */
function uniqueName(name: string, used: Set<string>): string {
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : ` (${n})`;
    const candidate = name.slice(0, LIMITS.listName - suffix.length).trimEnd() + suffix;
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
  }
}

/** Add the imported lists and favourites to the data (never replacing anything). */
export function mergeImport(
  data: SetListData,
  parsed: { lists: ImportedList[]; favourites: Favourite[] },
  now: number,
): {
  data: SetListData;
  addedLists: number;
  addedEntries: number;
  addedFavourites: number;
  refusedLists: number;
} {
  const used = new Set(data.lists.map((l) => l.name.toLowerCase()));
  const added: SetList[] = [];
  let refusedLists = 0;
  for (const l of parsed.lists) {
    if (data.lists.length + added.length >= LIMITS.lists) {
      refusedLists++;
      continue;
    }
    added.push({
      id: newId(),
      name: uniqueName(l.name, used),
      updatedAt: now,
      entries: l.entries.slice(0, LIMITS.entriesPerList).map((e) => ({ id: newId(), slot: e.slot, name: e.name })),
    });
  }
  const have = new Set(data.favourites.map((f) => f.slot));
  const favs = parsed.favourites.filter((f) => !have.has(f.slot) && have.add(f.slot));
  const addedEntries = added.reduce((sum, l) => sum + l.entries.length, 0);
  if (added.length === 0 && favs.length === 0) {
    return { data, addedLists: 0, addedEntries: 0, addedFavourites: 0, refusedLists };
  }
  return {
    data: {
      ...data,
      activeListId: added.length > 0 ? added[added.length - 1].id : data.activeListId,
      lists: [...data.lists, ...added],
      favourites: [...data.favourites, ...favs.map((f) => ({ slot: f.slot, name: f.name }))],
    },
    addedLists: added.length,
    addedEntries,
    addedFavourites: favs.length,
    refusedLists,
  };
}
