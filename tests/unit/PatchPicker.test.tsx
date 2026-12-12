import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { PatchPicker } from '@/components/PatchPicker';

const names = Array.from({ length: 256 }, (_unused, slot) => `Patch ${slot}`);

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const slot = this.dataset?.slot;
    const top = slot === undefined ? 0 : Number(slot) * 40;
    return { top, bottom: top + 40, left: 0, right: 300, width: 300, height: 40, x: 0, y: top, toJSON() {} } as DOMRect;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function setup(reorder?: Parameters<typeof PatchPicker>[0]['reorder']) {
  const onSelect = vi.fn();
  const utils = render(
    <PatchPicker
      presetNames={names}
      namesLoadProgress={256}
      currentSlot={0}
      selected={null}
      onSelect={onSelect}
      reorder={reorder}
    />,
  );
  const row = (slot: number) => utils.container.querySelector<HTMLElement>(`.pp-row[data-slot="${slot}"]`)!;
  return { onSelect, row, ...utils };
}

const at = (y: number) => ({ button: 0, pointerId: 1, pointerType: 'mouse', clientX: 50, clientY: y });

describe('PatchPicker', () => {
  it('without reorder there is no grip and a drag does nothing', () => {
    const { row, onSelect, container } = setup();
    expect(container.querySelector('.pp-grip')).toBeNull();
    fireEvent.pointerDown(row(0), at(20));
    fireEvent.pointerMove(row(0), at(100));
    expect(document.querySelector('.pp-ghost')).toBeNull();
    fireEvent.pointerUp(row(0), at(100));
    fireEvent.click(row(0));
    expect(onSelect).toHaveBeenCalledOnce();
    expect(container.querySelector('.moved')).toBeNull();
  });

  it('Alt+Arrow keeps moving focus between rows when there is no reorder', () => {
    const { row } = setup();
    row(0).focus();
    fireEvent.keyDown(row(0), { key: 'ArrowDown', altKey: true });
    expect(document.activeElement).toBe(row(1));
  });

  it('with reorder it shows grips and marks moved rows', () => {
    const { row } = setup({ moved: new Set([3]), onMove: vi.fn(), onNudge: vi.fn() });
    expect(row(0).querySelector('.pp-grip')?.getAttribute('aria-hidden')).toBe('true');
    expect(row(3).classList.contains('moved')).toBe(true);
    expect(row(4).classList.contains('moved')).toBe(false);
  });

  it('reports a drop, selecting the dragged row first, and swallows the click after it', () => {
    const onMove = vi.fn();
    const { row, onSelect } = setup({ moved: new Set(), onMove, onNudge: vi.fn() });
    fireEvent.pointerDown(row(2), at(100));
    fireEvent.pointerMove(row(2), at(140));
    fireEvent.pointerMove(row(2), at(405));
    fireEvent.pointerUp(row(2), at(405));
    expect(onSelect).toHaveBeenCalledWith(2);
    expect(onMove).toHaveBeenCalledWith(2, 10);
    fireEvent.click(row(10));
    expect(onSelect).toHaveBeenCalledOnce();
  });

  it('does nothing while disabled, and Alt+Arrow reports a nudge', () => {
    const onMove = vi.fn();
    const onNudge = vi.fn();
    const { row, rerender, onSelect } = setup({ moved: new Set(), onMove, onNudge, disabled: true });
    fireEvent.pointerDown(row(2), at(100));
    fireEvent.pointerMove(row(2), at(405));
    fireEvent.pointerUp(row(2), at(405));
    expect(onMove).not.toHaveBeenCalled();
    rerender(
      <PatchPicker
        presetNames={names}
        namesLoadProgress={256}
        currentSlot={0}
        selected={2}
        onSelect={onSelect}
        reorder={{ moved: new Set(), onMove, onNudge }}
      />,
    );
    row(2).focus();
    fireEvent.keyDown(row(2), { key: 'ArrowUp', altKey: true });
    expect(onNudge).toHaveBeenCalledWith(-1);
  });
});
