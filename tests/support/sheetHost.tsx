import { PatchManagerSheet as Sheet } from '@/components/PatchManagerSheet';
import { useSetLists } from '@/hooks/useSetLists';
import type { SetListsApi } from '@/hooks/useSetLists';
import type { PatchGear } from '@/core/patchGear';

export type SheetProps = Parameters<typeof Sheet>[0];
export type HostProps = Omit<SheetProps, 'setLists' | 'slotGear'> & {
  slotGear?: (PatchGear | null)[];
  /** called with the live set-list object on every render, so a test can read or drive it */
  onSetLists?: (api: SetListsApi) => void;
};

const NO_GEAR: (PatchGear | null)[] = new Array<PatchGear | null>(256).fill(null);

/** The Patch Manager with real set-list state, as App provides it. */
export function PatchManagerSheet({ slotGear = NO_GEAR, onSetLists, ...props }: HostProps) {
  const setLists = useSetLists();
  onSetLists?.(setLists);
  return <Sheet {...props} slotGear={slotGear} setLists={setLists} />;
}
