import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import type { SetListsApi } from '@/hooks/useSetLists';

interface PatchSetListActionsProps {
  setLists: SetListsApi;
  /** the selected pedal slots */
  slots: number[];
  names: (string | null)[];
  /** a rearrangement is pending: the rows no longer stand for pedal slots */
  hold: boolean;
}

const HOLD = 'Apply or reset the new order first';

/** ADD TO SET LIST and FAVOURITE for the selected patches, with a line saying what happened. */
export function PatchSetListActions({ setLists, slots, names, hold }: PatchSetListActionsProps) {
  const [message, setMessage] = useState('');
  const none = slots.length === 0;
  const allStarred = !none && slots.every((s) => setLists.data.favourites.some((f) => f.slot === s));
  const list = setLists.activeList;

  function add() {
    const out = setLists.addToActive(slots, names);
    const noun = `${out.added} patch${out.added === 1 ? '' : 'es'}`;
    const where = out.created ? `Made “${out.listName}” and added ${noun} to it.` : `Added ${noun} to “${out.listName}”.`;
    setMessage(out.refused > 0 ? `${where} ${out.refused} did not fit (256 per list).` : where);
  }

  function favourite() {
    if (allStarred) setLists.removeFavourites(slots);
    else setLists.addFavourites(slots, names);
    setMessage(allStarred ? 'Removed from favourites.' : 'Added to favourites.');
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Button
        size="sm"
        variant="ghost"
        disabled={none || hold}
        onClick={add}
        title={hold ? HOLD : list ? `Add the selected patches to “${list.name}”` : 'There is no set list yet: this makes “Set list 1” and adds them'}
      >
        ADD TO SET LIST
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={none || hold}
        aria-pressed={allStarred}
        onClick={favourite}
        title={hold ? HOLD : allStarred ? 'Remove the selected patches from the favourites' : 'Star the selected patches'}
      >
        ★ FAVOURITE
      </Button>
      <span className="font-mono-display text-caption" aria-live="polite" style={{ color: 'var(--text-secondary)' }}>
        {message}
      </span>
    </div>
  );
}
