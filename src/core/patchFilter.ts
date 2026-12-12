// Live filters for the patch list: text, favourites, set list membership and
// which gear a patch uses. All conditions are ANDed. Pure.

import { SLOT_MODULES } from './effectNames';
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
  if (query && !`${name ?? ''} ${label}`.toLowerCase().includes(query)) return false;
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
