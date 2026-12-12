// Rearranging patches as a permutation of the 256 slots. `order[i]` is the slot
// whose patch sits at position i. Pure: nothing here talks to the pedal.

import { SLOT_COUNT } from './bulkApply';

export { SLOT_COUNT };

const HISTORY_LIMIT = 100;

export function identityOrder(): number[] {
  return Array.from({ length: SLOT_COUNT }, (_, i) => i);
}

export function isIdentity(order: readonly number[]): boolean {
  return order.every((slot, i) => slot === i);
}

function sameOrder(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((slot, i) => slot === b[i]);
}

/** Move the patches at `positions` as one block, in their current relative
 *  order, to just before the patch now at `insertBefore` (SLOT_COUNT = the end).
 *  When nothing changes, `order` itself comes back. */
export function moveBlock(
  order: readonly number[],
  positions: readonly number[],
  insertBefore: number,
): { order: number[]; positions: number[] } {
  const sorted = [...new Set(positions)].sort((a, b) => a - b);
  const chosen = new Set(sorted);
  const block = sorted.map((position) => order[position]);
  const rest = order.filter((_, position) => !chosen.has(position));
  let at = 0;
  for (let position = 0; position < insertBefore; position++) {
    if (!chosen.has(position)) at++;
  }
  const next = [...rest.slice(0, at), ...block, ...rest.slice(at)];
  if (sameOrder(next, order)) return { order: order as number[], positions: sorted };
  return { order: next, positions: block.map((_, i) => at + i) };
}

/** Move the block one place up or down: its neighbour jumps over all of it. */
export function shiftBlock(
  order: readonly number[],
  positions: readonly number[],
  delta: -1 | 1,
): { order: number[]; positions: number[] } {
  const sorted = [...new Set(positions)].sort((a, b) => a - b);
  if (sorted.length === 0) return { order: order as number[], positions: sorted };
  if (delta < 0) {
    if (sorted[0] === 0) return { order: order as number[], positions: sorted };
    return moveBlock(order, sorted, sorted[0] - 1);
  }
  const last = sorted[sorted.length - 1];
  if (last >= order.length - 1) return { order: order as number[], positions: sorted };
  return moveBlock(order, sorted, last + 2);
}

/** Where the patch that started in `slot` is now. */
export function positionOf(order: readonly number[], slot: number): number {
  return order.indexOf(slot);
}

/** Positions that hold another slot's patch than their own. */
export function movedPositions(order: readonly number[]): number[] {
  const moved: number[] = [];
  order.forEach((slot, i) => {
    if (slot !== i) moved.push(i);
  });
  return moved;
}

export interface OrderHistory {
  past: number[][];
  present: number[];
  future: number[][];
}

export function initialHistory(): OrderHistory {
  return { past: [], present: identityOrder(), future: [] };
}

export function pushOrder(history: OrderHistory, next: number[]): OrderHistory {
  if (next === history.present || sameOrder(next, history.present)) return history;
  return {
    past: [...history.past, history.present].slice(-HISTORY_LIMIT),
    present: next,
    future: [],
  };
}

export function canUndo(history: OrderHistory): boolean {
  return history.past.length > 0;
}

export function canRedo(history: OrderHistory): boolean {
  return history.future.length > 0;
}

export function undoOrder(history: OrderHistory): OrderHistory {
  if (!canUndo(history)) return history;
  return {
    past: history.past.slice(0, -1),
    present: history.past[history.past.length - 1],
    future: [history.present, ...history.future],
  };
}

export function redoOrder(history: OrderHistory): OrderHistory {
  if (!canRedo(history)) return history;
  return {
    past: [...history.past, history.present],
    present: history.future[0],
    future: history.future.slice(1),
  };
}

/** The permutation as cycles, each in a safe write order. In `[c0, c1, ...]`,
 *  slot c_j receives the patch that starts in c_(j+1), and the last slot gets
 *  c0's. Written in this order, only c0's patch is ever missing from the pedal. */
export function planCycles(order: readonly number[]): number[][] {
  const seen = new Set<number>();
  const cycles: number[][] = [];
  for (let start = 0; start < order.length; start++) {
    if (seen.has(start) || order[start] === start) continue;
    const cycle: number[] = [];
    for (let slot = start; !seen.has(slot); slot = order[slot]) {
      seen.add(slot);
      cycle.push(slot);
    }
    cycles.push(cycle);
  }
  return cycles;
}

/** The slot the player's patch is in after the `written` slots were rewritten. */
export function slotAfterMove(
  order: readonly number[],
  written: readonly number[],
  activeSlot: number,
): number {
  const target = written.find((slot) => order[slot] === activeSlot);
  return target ?? activeSlot;
}

/** Where a drop at pointer height `y` lands, as "insert before this position".
 *  The row under the pointer decides, by its half; outside every row, the
 *  closest one does. */
export function dropIndexFromRects(
  rows: readonly { slot: number; top: number; bottom: number }[],
  y: number,
): number | null {
  if (rows.length === 0) return null;
  let best = rows[0];
  let bestDistance = Infinity;
  for (const row of rows) {
    const distance = y < row.top ? row.top - y : y > row.bottom ? y - row.bottom : 0;
    if (distance < bestDistance) {
      best = row;
      bestDistance = distance;
    }
  }
  return y < (best.top + best.bottom) / 2 ? best.slot : best.slot + 1;
}
