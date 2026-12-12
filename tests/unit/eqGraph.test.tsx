import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { EqGraph } from '@/components/eq/EqGraph';
import { eqGeometry, fitRange, pointOf } from '@/components/eq/eqGeometry';
import type { EqRange, EqSectionId } from '@/components/eq/eqGeometry';
import { eqNudge, eqTravelOf, eqValueAt, parseEqEntry } from '@/components/eq/eqScale';
import { wheelNotches } from '@/components/eq/wheel';
import { bandEdges, highCutDb, lowCutDb, peakDb, qFromEdge, totalDb } from '@/core/eqCurve';
import { EQ_HIGH_CUT_OFF, EQ_LOW_CUT_OFF, EQ_SECTIONS, clampEqValue } from '@/core/globalEq';
import type { EqSection, GlobalEqState } from '@/core/globalEq';

const sec = (id: EqSectionId): EqSection => EQ_SECTIONS.find((s) => s.id === id) as EqSection;
const [LOW, B1, B2, HIGH] = [sec('lowCut'), sec('band1'), sec('band2'), sec('highCut')];

/** Low cut 40 Hz and Band 1 45 Hz at 0 dB: two points that nearly touch. */
const START: GlobalEqState = {
  masterOn: true,
  values: [1, 40, 0.71, 0, 20, 0.71, 0, 1, 45, 0.71, 0, 1, 314, 2.3, -5, 1, 1004, 0.71, 1, 1, 2680, 1.9, 2, 0, 20000, 0.71, 0, 1, 6869, 0.71, 50],
};

describe('the EQ curve', () => {
  it('has the gain at the centre of a band, half of it at its edges, and nothing far away', () => {
    for (const [q, gain] of [[0.71, 6], [2.3, -5], [10, 20], [0.1, -20]]) {
      expect(peakDb(1000, 1000, q, gain)).toBeCloseTo(gain, 6);
      const [low, high] = bandEdges(1000, q);
      expect(peakDb(low, 1000, q, gain)).toBeCloseTo(gain / 2, 6);
      expect(peakDb(high, 1000, q, gain)).toBeCloseTo(gain / 2, 6);
      expect((high - low) / 1000).toBeCloseTo(1 / q, 6); // what Q means
    }
    expect(peakDb(20, 5000, 2, 12)).toBeCloseTo(0, 2);
    expect(peakDb(300, 1000, 1, 0)).toBe(0);
  });

  it('gives the Q back from where an edge is', () => {
    for (const q of [0.1, 0.71, 3, 10]) {
      const [low, high] = bandEdges(500, q);
      expect(qFromEdge(500, low)).toBeCloseTo(q, 6);
      expect(qFromEdge(500, high)).toBeCloseTo(q, 6);
    }
    expect(qFromEdge(500, 500)).toBe(Infinity);
  });

  it('draws the cuts 3 dB down at the corner and 12 dB per octave beyond it', () => {
    expect(lowCutDb(100, 100)).toBeCloseTo(-3.01, 2);
    expect(lowCutDb(10, 100) - lowCutDb(5, 100)).toBeCloseTo(12.04, 1);
    expect(lowCutDb(5000, 100)).toBeCloseTo(0, 3);
    expect(highCutDb(5000, 5000)).toBeCloseTo(-3.01, 2);
    expect(highCutDb(50, 5000)).toBeCloseTo(0, 3);
  });

  it('adds up only what is switched on', () => {
    const only2 = { ...START, values: [...START.values] };
    for (const s of EQ_SECTIONS) if (s.id !== 'band2') only2.values[s.on] = 0;
    expect(totalDb(only2, EQ_SECTIONS, 314)).toBeCloseTo(-5, 6);
    only2.values[B2.on] = 0;
    expect(totalDb(only2, EQ_SECTIONS, 314)).toBe(0);
    const cutOff = { ...only2, values: [...only2.values] };
    cutOff.values[LOW.on] = 1;
    cutOff.values[LOW.freq] = EQ_LOW_CUT_OFF;
    expect(totalDb(cutOff, EQ_SECTIONS, 20)).toBe(0);
  });
});

describe('the dial travel', () => {
  it('goes there and back', () => {
    for (const [index, value] of [[B2.freq, 314], [B2.q as number, 2.3], [B2.gain as number, -5], [30, 50]]) {
      expect(eqValueAt(index, eqTravelOf(index, value))).toBeCloseTo(value, 5);
    }
    expect(eqValueAt(B2.freq, 0.5)).toBe(632); // logarithmic
    expect(eqValueAt(B2.freq, -1)).toBe(20);
    expect(eqValueAt(LOW.freq, -1)).toBe(EQ_LOW_CUT_OFF);
    expect(eqValueAt(LOW.freq, 2)).toBe(20000);
    expect(eqValueAt(HIGH.freq, 2)).toBe(EQ_HIGH_CUT_OFF);
    expect(eqValueAt(HIGH.freq, 1)).toBe(20000);
  });

  it('always moves by at least one step, and reaches Off only past the end', () => {
    expect(eqNudge(B2.freq, 20, 1, true)).toBe(21);
    expect(eqNudge(B2.freq, 20, -1)).toBe(20);
    expect(eqNudge(B2.q as number, 0.1, 1, true)).toBeCloseTo(0.11, 6);
    expect(eqNudge(LOW.freq, 21, -1)).toBe(20);
    expect(eqNudge(LOW.freq, 20, -1)).toBe(EQ_LOW_CUT_OFF);
    expect(eqNudge(LOW.freq, EQ_LOW_CUT_OFF, -1)).toBe(EQ_LOW_CUT_OFF);
    expect(eqNudge(LOW.freq, EQ_LOW_CUT_OFF, 1)).toBe(20);
    expect(eqNudge(HIGH.freq, 19000, 1)).toBe(20000);
    expect(eqNudge(HIGH.freq, 20000, 1)).toBe(EQ_HIGH_CUT_OFF);
    expect(eqNudge(HIGH.freq, EQ_HIGH_CUT_OFF, -1)).toBe(20000);
  });

  it('reads what a player types', () => {
    expect(parseEqEntry(B2.freq, '1.5k')).toBe(1500);
    expect(parseEqEntry(B2.freq, '1,5 kHz')).toBe(1500);
    expect(parseEqEntry(B2.freq, '314 Hz')).toBe(314);
    expect(parseEqEntry(B2.gain as number, '-3.2 dB')).toBe(-3.2);
    expect(parseEqEntry(B2.gain as number, '+50')).toBe(20);
    expect(parseEqEntry(B2.freq, 'off')).toBeNull();
    expect(parseEqEntry(LOW.freq, 'Off')).toBe(EQ_LOW_CUT_OFF);
    expect(parseEqEntry(LOW.freq, '5')).toBe(20); // a number is never Off
    expect(parseEqEntry(B2.freq, 'loud')).toBeNull();
    expect(parseEqEntry(B2.freq, '')).toBeNull();
  });

  it('counts whole wheel notches and keeps the rest', () => {
    const turn = (deltaY: number, over: Partial<WheelEvent> = {}) =>
      ({ deltaY, deltaX: 0, deltaMode: 0, shiftKey: false, ...over }) as WheelEvent;
    expect(wheelNotches(turn(-100), 0)).toEqual({ notches: 1, rest: 0 });
    expect(wheelNotches(turn(-60), 0)).toEqual({ notches: 0, rest: 60 });
    expect(wheelNotches(turn(-60), 60)).toEqual({ notches: 1, rest: 20 });
    expect(wheelNotches(turn(30), 90).notches).toBe(0); // turning back starts again
    expect(wheelNotches(turn(0, { deltaX: 100, shiftKey: true }), 0).notches).toBe(-1);
    expect(wheelNotches(turn(-2000), 0).notches).toBe(4);
  });
});

describe('EqGraph', () => {
  // jsdom has no layout: the graph falls back to this size, at the corner of the page.
  const at = (id: EqSectionId, state: GlobalEqState, range: EqRange = 12) => {
    const height = window.innerHeight < 840 ? 250 : 350;
    return pointOf(eqGeometry(900, height, range), state, sec(id));
  };
  let held: GlobalEqState = START;

  function Host({ start = START }: { start?: GlobalEqState }) {
    const [state, setState] = useState(start);
    const [selected, setSelected] = useState<EqSectionId>('band2');
    held = state;
    return (
      <EqGraph
        state={state}
        before={null}
        range={12}
        selected={selected}
        onSelect={setSelected}
        setValue={(index, value) => setState((s) => {
          const values = [...s.values];
          values[index] = clampEqValue(index, value);
          return { ...s, values };
        })}
      />
    );
  }

  function drag(id: EqSectionId, dx: number, dy: number, over: Record<string, unknown> = {}) {
    const svg = screen.getByRole('group', { name: 'Global EQ graph' });
    const p = at(id, held, fitRange(12, held));
    fireEvent.pointerDown(svg, { pointerId: 1, button: 0, clientX: p.x, clientY: p.y, ...over });
    for (const part of [0.25, 0.5, 0.75, 1]) {
      fireEvent.pointerMove(svg, { pointerId: 1, clientX: p.x + dx * part, clientY: p.y + dy * part, ...over });
    }
    fireEvent.pointerUp(svg, { pointerId: 1 });
  }
  const changed = () => held.values.flatMap((v, i) => (v === START.values[i] ? [] : [i]));

  it('sets frequency and gain of the point that is dragged, and nothing else', () => {
    render(<Host />);
    drag('band2', 100, -40);
    expect(changed()).toEqual([B2.freq, B2.gain]);
    expect(held.values[B2.freq]).toBeGreaterThan(600);
    expect(held.values[B2.freq]).toBeLessThan(750);
    expect(held.values[B2.gain as number]).toBeGreaterThan(-5);
    expect(screen.getByRole('slider', { name: 'Band 2 point' }).getAttribute('class')).toContain('selected');
  });

  it('does nothing on a click, or on a press where there is no point', () => {
    render(<Host />);
    drag('band2', 1, 1);
    const svg = screen.getByRole('group', { name: 'Global EQ graph' });
    fireEvent.pointerDown(svg, { pointerId: 1, button: 0, clientX: 450, clientY: 30 });
    fireEvent.pointerMove(svg, { pointerId: 1, clientX: 600, clientY: 90 });
    fireEvent.pointerUp(svg, { pointerId: 1 });
    expect(changed()).toEqual([]);
  });

  it('takes the nearest of two points that almost touch', () => {
    render(<Host />);
    drag('band1', 0, -30);
    expect(changed()).toEqual([B1.gain]);
    drag('lowCut', 40, 0);
    expect(changed()).toEqual([LOW.freq, B1.gain]);
  });

  it('turns a cut Off past the edge of the graph and back on from there', () => {
    render(<Host />);
    drag('lowCut', -200, 0);
    expect(held.values[LOW.freq]).toBe(EQ_LOW_CUT_OFF);
    drag('lowCut', 40, 0);
    expect(held.values[LOW.freq]).toBeGreaterThan(20);
    expect(held.values[LOW.freq]).toBeLessThan(40);
    drag('highCut', 500, 0);
    expect(held.values[HIGH.freq]).toBe(EQ_HIGH_CUT_OFF);
    expect(changed()).toEqual([LOW.freq, HIGH.freq]);
  });

  it('lets one drag go past the range on show, and then shows more', () => {
    render(<Host />);
    expect(fitRange(12, held)).toBe(12);
    drag('band2', 0, -900);
    expect(held.values[B2.gain as number]).toBe(20);
    expect(fitRange(12, held)).toBe(24);
    expect(screen.getByText('+24')).toBeTruthy();
  });

  it('goes slowly with Shift, and back to 0 dB with a double-click', () => {
    render(<Host />);
    drag('band2', 100, 0, { shiftKey: true });
    expect(held.values[B2.freq]).toBeGreaterThan(330);
    expect(held.values[B2.freq]).toBeLessThan(350);
    const p = at('band2', held);
    fireEvent.doubleClick(screen.getByRole('group', { name: 'Global EQ graph' }), { clientX: p.x, clientY: p.y });
    expect(held.values[B2.gain as number]).toBe(0);
  });

  it('sets Q with the wheel over a point, and leaves the page to scroll elsewhere', () => {
    render(<Host />);
    const svg = screen.getByRole('group', { name: 'Global EQ graph' });
    const p = at('band2', held);
    expect(fireEvent.wheel(svg, { clientX: p.x, clientY: p.y, deltaY: -100 })).toBe(false); // prevented
    expect(held.values[B2.q as number]).toBeCloseTo(2.53, 2);
    expect(fireEvent.wheel(svg, { clientX: 450, clientY: 30, deltaY: -100 })).toBe(true);
    expect(changed()).toEqual([B2.q]);
  });

  it('keeps the page still while a finger holds a point, and lets it scroll otherwise', () => {
    render(<Host />);
    const svg = screen.getByRole('group', { name: 'Global EQ graph' });
    const p = at('band2', START);
    expect(fireEvent.touchMove(svg)).toBe(true); // true: not prevented
    fireEvent.pointerDown(svg, { pointerId: 1, button: 0, pointerType: 'touch', clientX: p.x + 15, clientY: p.y + 15 });
    expect(fireEvent.touchMove(svg)).toBe(false);
    fireEvent.pointerUp(svg, { pointerId: 1 });
    expect(fireEvent.touchMove(svg)).toBe(true);
  });

  it('works from the keyboard', () => {
    render(<Host />);
    const point = screen.getByRole('slider', { name: 'Band 2 point' });
    fireEvent.keyDown(point, { key: 'ArrowUp' });
    expect(held.values[B2.gain as number]).toBe(-4.5);
    fireEvent.keyDown(point, { key: 'ArrowRight' });
    expect(held.values[B2.freq]).toBe(333);
    fireEvent.keyDown(point, { key: 'PageDown' });
    expect(held.values[B2.q as number]).toBeCloseTo(2.09, 2);
  });
});
