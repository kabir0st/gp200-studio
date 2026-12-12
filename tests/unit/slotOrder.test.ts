import { describe, expect, it } from 'vitest';
import {
  canRedo,
  canUndo,
  dropIndexFromRects,
  identityOrder,
  initialHistory,
  isIdentity,
  movedPositions,
  moveBlock,
  planCycles,
  positionOf,
  pushOrder,
  redoOrder,
  shiftBlock,
  slotAfterMove,
  undoOrder,
} from '@/core/slotOrder';

const isPermutation = (order: readonly number[]) => (
  order.length === 256 && new Set(order).size === 256 && order.every((s) => s >= 0 && s < 256)
);
const head = (order: readonly number[], count = 8) => order.slice(0, count);

describe('moveBlock', () => {
  it('moves one patch down and up', () => {
    const down = moveBlock(identityOrder(), [1], 4);
    expect(head(down.order)).toEqual([0, 2, 3, 1, 4, 5, 6, 7]);
    expect(down.positions).toEqual([3]);
    const up = moveBlock(identityOrder(), [4], 1);
    expect(head(up.order)).toEqual([0, 4, 1, 2, 3, 5, 6, 7]);
    expect(up.positions).toEqual([1]);
  });

  it('keeps a block together in its own order, from several places', () => {
    const { order, positions } = moveBlock(identityOrder(), [6, 2, 3], 5);
    expect(head(order)).toEqual([0, 1, 4, 2, 3, 6, 5, 7]);
    expect(positions).toEqual([3, 4, 5]);
    expect(isPermutation(order)).toBe(true);
  });

  it('moves to the very start and the very end', () => {
    expect(head(moveBlock(identityOrder(), [3, 4], 0).order)).toEqual([3, 4, 0, 1, 2, 5, 6, 7]);
    const end = moveBlock(identityOrder(), [0, 1], 256);
    expect(end.order.slice(-4)).toEqual([254, 255, 0, 1]);
    expect(end.positions).toEqual([254, 255]);
  });

  it('gives back the same array when nothing changes', () => {
    const order = identityOrder();
    for (const before of [2, 3, 4, 5]) {
      const moved = moveBlock(order, [2, 3, 4], before);
      expect(moved.order).toBe(order);
      expect(moved.positions).toEqual([2, 3, 4]);
    }
    expect(moveBlock(order, [255], 256).order).toBe(order);
  }, 5000);

  it('stays a permutation whatever is moved', () => {
    let order = identityOrder();
    const picks: [number[], number][] = [[[5, 9, 200], 0], [[0, 1], 256], [[100, 99, 101], 50], [[255], 3]];
    for (const [positions, before] of picks) {
      order = moveBlock(order, positions, before).order;
      expect(isPermutation(order)).toBe(true);
    }
  });
});

describe('shiftBlock', () => {
  it('moves a block one place', () => {
    const up = shiftBlock(identityOrder(), [3, 4], -1);
    expect(head(up.order)).toEqual([0, 1, 3, 4, 2, 5, 6, 7]);
    expect(up.positions).toEqual([2, 3]);
    const down = shiftBlock(identityOrder(), [3, 4], 1);
    expect(head(down.order)).toEqual([0, 1, 2, 5, 3, 4, 6, 7]);
    expect(down.positions).toEqual([4, 5]);
  });

  it('does nothing at the edges', () => {
    const order = identityOrder();
    expect(shiftBlock(order, [0, 1], -1).order).toBe(order);
    expect(shiftBlock(order, [254, 255], 1).order).toBe(order);
    expect(shiftBlock(order, [], 1).order).toBe(order);
  });
});

describe('lookups', () => {
  it('finds where a patch went, and what moved', () => {
    const { order } = moveBlock(identityOrder(), [1], 4);
    expect(positionOf(order, 1)).toBe(3);
    expect(movedPositions(order)).toEqual([1, 2, 3]);
    expect(isIdentity(order)).toBe(false);
    expect(isIdentity(identityOrder())).toBe(true);
  });
});

describe('history', () => {
  it('undoes and redoes, and a new move drops the redo', () => {
    const a = moveBlock(identityOrder(), [0], 3).order;
    const b = moveBlock(a, [5], 0).order;
    let h = initialHistory();
    expect(canUndo(h)).toBe(false);
    h = pushOrder(pushOrder(h, a), b);
    expect(h.present).toBe(b);
    h = undoOrder(h);
    expect(h.present).toBe(a);
    expect(canRedo(h)).toBe(true);
    expect(redoOrder(h).present).toBe(b);
    const c = moveBlock(a, [2], 0).order;
    h = pushOrder(h, c);
    expect(canRedo(h)).toBe(false);
    expect(undoOrder(undoOrder(undoOrder(h))).present).toEqual(identityOrder());
  });

  it('ignores a move that changes nothing, and empty undo and redo', () => {
    const h = initialHistory();
    expect(pushOrder(h, h.present)).toBe(h);
    expect(pushOrder(h, identityOrder())).toBe(h);
    expect(undoOrder(h)).toBe(h);
    expect(redoOrder(h)).toBe(h);
  });

  it('keeps the last hundred steps', () => {
    let h = initialHistory();
    for (let i = 0; i < 150; i++) h = pushOrder(h, moveBlock(h.present, [0], 2).order);
    expect(h.past).toHaveLength(100);
  });
});

describe('planCycles', () => {
  it('lists swaps and longer cycles, lowest slot first, without fixed points', () => {
    const order = identityOrder();
    [order[3], order[7]] = [order[7], order[3]];
    [order[1], order[2], order[10]] = [order[2], order[10], order[1]];
    expect(planCycles(order)).toEqual([[1, 2, 10], [3, 7]]);
    expect(planCycles(identityOrder())).toEqual([]);
  });

  it('never loses a patch except the first one of the cycle being written', () => {
    const orders = [
      moveBlock(identityOrder(), [1], 6).order,
      moveBlock(moveBlock(identityOrder(), [10, 11], 0).order, [200], 256).order,
      identityOrder().reverse(),
    ];
    for (const order of orders) {
      const pedal = identityOrder();
      for (const cycle of planCycles(order)) {
        for (const [j, slot] of cycle.entries()) {
          pedal[slot] = j === cycle.length - 1 ? cycle[0] : pedal[cycle[j + 1]];
          const missing = identityOrder().filter((patch) => !pedal.includes(patch));
          expect(missing.length === 0 || (missing.length === 1 && missing[0] === cycle[0])).toBe(true);
        }
      }
      expect(pedal).toEqual(order);
    }
  });
});

describe('slotAfterMove', () => {
  const { order } = moveBlock(identityOrder(), [1], 4);

  it('follows the player\'s patch to where it was written', () => {
    expect(slotAfterMove(order, [1, 2, 3], 1)).toBe(3);
    expect(slotAfterMove(order, [1, 2, 3], 2)).toBe(1);
  });

  it('stays put when the patch was not moved, or not written yet', () => {
    expect(slotAfterMove(order, [1, 2, 3], 9)).toBe(9);
    expect(slotAfterMove(order, [1, 2], 1)).toBe(1);
    expect(slotAfterMove(order, [], 2)).toBe(2);
  });
});

describe('dropIndexFromRects', () => {
  const rows = [3, 4, 5].map((slot, i) => ({ slot, top: i * 40, bottom: i * 40 + 40 }));

  it('goes by the half of the row under the pointer', () => {
    expect(dropIndexFromRects(rows, 10)).toBe(3);
    expect(dropIndexFromRects(rows, 50)).toBe(4);
    expect(dropIndexFromRects(rows, 70)).toBe(5);
    expect(dropIndexFromRects(rows, 110)).toBe(6);
  });

  it('uses the closest row outside the list, or none', () => {
    expect(dropIndexFromRects(rows, -50)).toBe(3);
    expect(dropIndexFromRects(rows, 500)).toBe(6);
    expect(dropIndexFromRects([], 5)).toBeNull();
  });
});
