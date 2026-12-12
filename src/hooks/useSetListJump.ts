import { useCallback, useEffect, useRef, useState } from 'react';
import { positionOnPedal, stepPosition } from '@/core/setList';

interface JumpOptions {
  entries: readonly { slot: number }[];
  currentSlot: number | null;
  connected: boolean;
  /** Tell the pedal to change patch (the app's ACTIVATE). */
  onActivate: (slot: number) => Promise<void>;
  /** An entry became the target of a jump (the panel highlights it). */
  onTarget: (index: number) => void;
}

/**
 * Jumping around a set list. Jumps run one at a time: pressed while one is in
 * flight, only the newest is kept and runs when the first is done. The
 * position follows the slot the pedal is on, so a footswitch press on the
 * pedal moves it too; `cursor` (the last jump) settles duplicates of a slot.
 */
export function useSetListJump({ entries, currentSlot, connected, onActivate, onTarget }: JumpOptions) {
  const [cursor, setCursor] = useState<number | null>(null);
  const cursorRef = useRef<number | null>(null);
  const running = useRef(false);
  const queued = useRef<number | null>(null);
  const latest = useRef({ entries, onActivate, onTarget });
  useEffect(() => {
    latest.current = { entries, onActivate, onTarget };
  });

  const position = connected && currentSlot !== null
    ? positionOnPedal(entries, currentSlot, cursor)
    : null;

  const drain = useCallback(async (slot: number) => {
    running.current = true;
    let next: number | null = slot;
    while (next !== null) {
      try {
        await latest.current.onActivate(next);
      } catch {
        // the app reports a failed jump itself
      }
      next = queued.current;
      queued.current = null;
    }
    running.current = false;
  }, []);

  const jumpTo = useCallback((index: number) => {
    const entry = latest.current.entries[index];
    if (!entry) return;
    cursorRef.current = index;
    setCursor(index);
    latest.current.onTarget(index);
    if (running.current) queued.current = entry.slot;
    else void drain(entry.slot);
  }, [drain]);


  return {
    position,
    jumpTo,
    /** PREV / NEXT from the last jump while one is under way, else from where the pedal is. */
    step: (delta: -1 | 1) => {
      const from = running.current && cursorRef.current !== null ? cursorRef.current : position;
      const to = stepPosition(latest.current.entries.length, from, delta);
      if (to !== null) jumpTo(to);
    },
    canStep: (delta: -1 | 1) => connected && stepPosition(entries.length, position, delta) !== null,
    reset: () => {
      cursorRef.current = null;
      setCursor(null);
    },
  };
}
