import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { dropIndexFromRects } from '@/core/slotOrder';

const START_DISTANCE = 5;
const EDGE_ZONE = 40;
const MAX_SCROLL_STEP = 18;

export interface RowDragView {
  /** The row the drag started on. */
  slot: number;
  x: number;
  y: number;
  /** The slot the dragged rows would land just before, or null when the pointer is not over a row. */
  insertBefore: number | null;
}

interface RowDragOptions {
  listRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  /** Called once, when the pointer has moved far enough to count as a drag. */
  onBegin: (slot: number) => void;
  onDrop: (slot: number, insertBefore: number) => void;
}

function rowRects(list: HTMLElement) {
  return [...list.querySelectorAll<HTMLElement>('.pp-row[data-slot]')].map((node) => {
    const rect = node.getBoundingClientRect();
    return { slot: Number(node.dataset.slot), top: rect.top, bottom: rect.bottom };
  });
}

/**
 * Pointer-event drag for the rows of a list (HTML5 drag and drop never fires on
 * touch). A mouse or pen drags from anywhere on a row once it has moved a few
 * pixels; a finger only from the grip, so the list can still be scrolled.
 * Knows nothing about what the rows are: it reports where a drag ended.
 */
export function useRowDrag({ listRef, enabled, onBegin, onDrop }: RowDragOptions) {
  const [drag, setDrag] = useState<RowDragView | null>(null);
  const latest = useRef({ enabled, onBegin, onDrop });
  const stopRef = useRef<(() => void) | null>(null);
  const swallowClick = useRef(false);

  useEffect(() => {
    latest.current = { enabled, onBegin, onDrop };
  });

  // A drag in flight must not outlive its list, or the host turning it off.
  useEffect(() => {
    if (!enabled) stopRef.current?.();
  }, [enabled]);
  useEffect(() => () => stopRef.current?.(), []);

  const start = useCallback((event: ReactPointerEvent<HTMLElement>, slot: number) => {
    if (!latest.current.enabled || stopRef.current) return;
    if (event.button !== 0) return;
    const fromGrip = (event.target as Element).closest?.('.pp-grip') != null;
    if (event.pointerType === 'touch' && !fromGrip) return;

    const { pointerId, clientX: startX, clientY: startY } = event;
    const row = event.currentTarget;
    let began = false;
    let x = startX;
    let y = startY;
    let insertBefore: number | null = null;
    let frame = 0;

    function refresh() {
      const list = listRef.current;
      insertBefore = list ? dropIndexFromRects(rowRects(list), y) : null;
      setDrag({ slot, x, y, insertBefore });
    }

    function tick() {
      const list = listRef.current;
      if (list) {
        const rect = list.getBoundingClientRect();
        let step = 0;
        if (y < rect.top + EDGE_ZONE) {
          step = -Math.min(MAX_SCROLL_STEP, 2 + (rect.top + EDGE_ZONE - y) / 3);
        } else if (y > rect.bottom - EDGE_ZONE) {
          step = Math.min(MAX_SCROLL_STEP, 2 + (y - (rect.bottom - EDGE_ZONE)) / 3);
        }
        if (step !== 0) {
          const before = list.scrollTop;
          list.scrollTop += step;
          if (list.scrollTop !== before) refresh();
        }
      }
      frame = requestAnimationFrame(tick);
    }

    function onMove(move: PointerEvent) {
      if (move.pointerId !== pointerId) return;
      x = move.clientX;
      y = move.clientY;
      if (!began) {
        if (Math.hypot(x - startX, y - startY) <= START_DISTANCE) return;
        began = true;
        latest.current.onBegin(slot);
        window.addEventListener('keydown', onKey, true);
        try {
          row.setPointerCapture?.(pointerId);
        } catch {
          // the pointer is already gone; the window listeners still end the drag
        }
        frame = requestAnimationFrame(tick);
      }
      refresh();
    }

    function onUp(up: PointerEvent) {
      if (up.pointerId !== pointerId) return;
      x = up.clientX;
      y = up.clientY;
      if (began) {
        const list = listRef.current;
        insertBefore = list ? dropIndexFromRects(rowRects(list), y) : null;
      }
      const target = insertBefore;
      const wasDrag = began;
      stop();
      if (wasDrag && target !== null) latest.current.onDrop(slot, target);
    }

    function onCancel(cancel: PointerEvent) {
      if (cancel.pointerId === pointerId) stop();
    }

    // A finger holds the pointer on whatever it touched, and moving the hold to
    // the row announces the loss of the first on its way up: not an end.
    function onLost(lost: Event) {
      if (lost.target === row) stop();
    }

    // Dialog closes on Escape from a document listener; this runs first.
    function onKey(key: KeyboardEvent) {
      if (key.key !== 'Escape') return;
      key.preventDefault();
      key.stopPropagation();
      stop();
    }

    function stop() {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      row.removeEventListener('lostpointercapture', onLost);
      cancelAnimationFrame(frame);
      stopRef.current = null;
      if (began) {
        swallowClick.current = true;
        setTimeout(() => { swallowClick.current = false; }, 0);
      }
      setDrag(null);
    }

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    row.addEventListener('lostpointercapture', onLost);
    stopRef.current = stop;
  }, [listRef]);

  /** True once, for the click a finished drag leaves behind. */
  const consumeClick = useCallback(() => {
    const swallowed = swallowClick.current;
    swallowClick.current = false;
    return swallowed;
  }, []);

  return { drag, start, consumeClick };
}
