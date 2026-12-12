import { useMemo } from 'react';
import type { PatchGear } from '@/core/patchGear';
import type { PatchNames } from '@/core/setList';
import type { PatchPickerFilters } from '@/components/PatchPicker';
import type { SetListsApi } from './useSetLists';

/** Positions that hold a patch from one of `slots` (identity order: the slots themselves). */
function atPositions(slots: ReadonlySet<number>, order: readonly number[]): Set<number> {
  return new Set(order.flatMap((from, position) => (slots.has(from) ? [position] : [])));
}

/**
 * What the patch picker needs for its favourite, set list and gear filters.
 * While a rearrangement is pending the rows show patches at their previewed
 * positions, so the pedal-slot facts are moved along with them; stars are then
 * read-only because a row no longer stands for the pedal slot it shows.
 */
export function usePickerFilters(
  setLists: SetListsApi,
  slotGear: (PatchGear | null)[],
  names: PatchNames,
  order: readonly number[],
  pending: boolean,
): PatchPickerFilters {
  const { data, toggleFavourite } = setLists;
  return useMemo(() => {
    const place = (set: ReadonlySet<number>) => (pending ? atPositions(set, order) : set);
    const favourites = place(new Set(data.favourites.map((f) => f.slot)));
    return {
      favourites,
      lists: data.lists.map((l) => ({ id: l.id, name: l.name, slots: place(new Set(l.entries.map((e) => e.slot))) })),
      gear: pending ? order.map((from) => slotGear[from] ?? null) : slotGear,
      starsDisabled: pending,
      onToggleFavourite: (slot: number) => toggleFavourite(slot, names),
    };
  }, [data, slotGear, names, order, pending, toggleFavourite]);
}
