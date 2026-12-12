// Live filters for the patch list: text, favourites, set list membership and
// which gear a patch uses. All conditions are ANDed. Pure.

import { EFFECT_MAP, getEffectName, SLOT_MODULES } from './effectNames';
import { effectIdsNamed, isBlockOn } from './patchGear';
import type { PatchGear } from './patchGear';

export interface GearClause {
  block: number;
  /** display name from blockModelOptions; null = any model (the block is switched on) */
  model: string | null;
}

export interface FilterSpec {
  query: string;
  favouritesOnly: boolean;
  /** null = no condition; 'any' = in some list; else a list id */
  setList: null | 'any' | string;
  gear: GearClause[];
  /** count a switched-off block as present */
  includeOff: boolean;
}

export const EMPTY_FILTER: FilterSpec = {
  query: '',
  favouritesOnly: false,
  setList: null,
  gear: [],
  includeOff: false,
};

export interface FilterData {
  favourites: ReadonlySet<number>;
  setListSlots: (listId: 'any' | string) => ReadonlySet<number>;
  gear: (PatchGear | null)[];
  /** what an effect is based on (for the text search); absent = model names only */
  basedOnOf?: (effectId: number) => string;
}

/** Text shorter than this only matches the patch name and slot, never gear. */
export const MIN_GEAR_QUERY = 3;

/** The first block of a patch whose model the search text names. */
export interface GearHit {
  block: number;
  effectId: number;
  name: string;
  basedOn: string;
}

/**
 * Whether `effectId` is a real model in `block`. An empty block reads as id 0,
 * which is the PRE compressor and nothing in any other block.
 */
function isModel(block: number, effectId: number): boolean {
  if (!(effectId in EFFECT_MAP)) return false;
  return effectId !== 0 || block === 0;
}

const plain = (text: string) => text.replace(/[™®]/g, '').toLowerCase();

/**
 * The first block whose model name or "based on" text contains `query`
 * (case-insensitive, ignoring the trademark signs). Only text of at least
 * MIN_GEAR_QUERY characters searches gear, only switched-on blocks count
 * unless `includeOff`, and a patch whose gear is not read never matches.
 */
export function gearHit(
  gear: PatchGear | null | undefined,
  query: string,
  includeOff: boolean,
  basedOnOf: (effectId: number) => string = () => '',
): GearHit | null {
  const needle = plain(query.trim());
  if (!gear || needle.length < MIN_GEAR_QUERY) return null;
  for (let block = 0; block < gear.ids.length; block++) {
    const effectId = gear.ids[block];
    if (!includeOff && !isBlockOn(gear, block)) continue;
    if (!isModel(block, effectId)) continue;
    const name = getEffectName(effectId);
    const basedOn = basedOnOf(effectId);
    if (plain(name).includes(needle) || plain(basedOn).includes(needle)) {
      return { block, effectId, name, basedOn };
    }
  }
  return null;
}

/** Whether the search text is found in the patch name or slot label. */
export function textMatches(query: string, name: string | null, label: string): boolean {
  return `${name ?? ''} ${label}`.toLowerCase().includes(query.trim().toLowerCase());
}

/** Whether a patch has the clause's gear (a patch with unread gear never does). */
function clauseMatches(gear: PatchGear | null | undefined, clause: GearClause, includeOff: boolean): boolean {
  if (!gear) return false;
  if (!includeOff && !isBlockOn(gear, clause.block)) return false;
  if (clause.model === null) return true;
  return effectIdsNamed(clause.model).includes(gear.ids[clause.block]);
}

/** Whether the patch in `slot` passes every active condition. */
export function matchesFilters(
  slot: number,
  label: string,
  name: string | null,
  spec: FilterSpec,
  data: FilterData,
): boolean {
  const query = spec.query.trim().toLowerCase();
  if (query && !textMatches(query, name, label)
    && !gearHit(data.gear[slot], query, spec.includeOff, data.basedOnOf)) return false;
  if (spec.favouritesOnly && !data.favourites.has(slot)) return false;
  if (spec.setList !== null && !data.setListSlots(spec.setList).has(slot)) return false;
  return spec.gear.every((clause) => clauseMatches(data.gear[slot], clause, spec.includeOff));
}

/** How many of these slots have no gear read yet. */
export function unreadGearCount(slots: readonly number[], data: Pick<FilterData, 'gear'>): number {
  return slots.filter((slot) => !data.gear[slot]).length;
}

/** How many conditions are switched on (the text counts when not blank). */
export function activeFilterCount(spec: FilterSpec): number {
  return (spec.query.trim() ? 1 : 0)
    + (spec.favouritesOnly ? 1 : 0)
    + (spec.setList !== null ? 1 : 0)
    + spec.gear.length;
}

/** "AMP: JCM800" or "DLY: any". */
export function describeClause(clause: GearClause): string {
  return `${SLOT_MODULES[clause.block] ?? '?'}: ${clause.model ?? 'any'}`;
}
