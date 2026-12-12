import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import { EQ_SECTIONS, eqCutIsOff, eqIsOn } from '@/core/globalEq';
import type { EqSection, GlobalEqState } from '@/core/globalEq';
import { bandEdges, qFromEdge, sectionDb, totalDb } from '@/core/eqCurve';
import { eqNudge, eqOffValue } from './eqScale';
import {
  EQ_LOOK,
  areaPath,
  curvePath,
  dbLines,
  eqGeometry,
  fitRange,
  freqLines,
  pointOf,
  sectionReading,
} from './eqGeometry';
import type { EqRange, EqSectionId } from './eqGeometry';
import { wheelNotches } from './wheel';

interface EqGraphProps {
  state: GlobalEqState;
  /** Drawn as a thin dashed line to compare with, or null. */
  before: GlobalEqState | null;
  range: EqRange;
  selected: EqSectionId;
  onSelect: (id: EqSectionId) => void;
  setValue: (index: number, value: number) => void;
}

/** How close to a point a press has to be, in pixels. A finger gets more. */
const GRAB = { mouse: 18, touch: 28 };
/** Movement below this is a click, not a drag. */
const DEAD_ZONE_PX = 3;
/** Shift slows a drag this many times over. */
const FINE_DRAG = 10;
/** A cut dragged this far past the edge of the graph is OFF. */
const OFF_PX = 8;
/** A drag may run this far past the edge, so coming back doesn't first have to make up for it. */
const OVERRUN_PX = 18;
/** The width grips keep at least this distance from their point, however narrow the band is. */
const GRIP_GAP_PX = 20;
const FALLBACK_WIDTH = 900;
/** Height of the graph, and what it shrinks to on a phone or a low laptop screen so the dials stay in view. */
const TALL_PX = 350;
const LOW_PX = 250;

type Part = 'point' | 'lower' | 'upper';
interface Target { section: EqSection; part: Part }
interface Drag extends Target {
  pointerId: number;
  x: number;
  y: number;
  /** Where the dragged thing would be without any limits. */
  rawX: number;
  rawY: number;
  moved: boolean;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/**
 * The Global EQ as a graph: one point per section to drag, the curve of each section in its colour and
 * the sum of all of them. Across is frequency, up and down is gain. The wheel over a point, or the two
 * small grips beside the selected one, set its Q. Everything here is also on the dials below the graph.
 */
export function EqGraph({ state, before, range, selected, onSelect, setValue }: EqGraphProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const pointRefs = useRef(new Map<EqSectionId, SVGGElement>());
  const [{ width, height }, setSize] = useState({ width: FALLBACK_WIDTH, height: TALL_PX });
  const dragRef = useRef<Drag | null>(null);
  /** Set while dragging. The dB range stays what it was at the start, or the point would run from the pointer. */
  const [dragging, setDragging] = useState<{ id: EqSectionId; range: EqRange } | null>(null);
  const [hovered, setHovered] = useState<EqSectionId | null>(null);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const measure = () => {
      const next = box.clientWidth || FALLBACK_WIDTH;
      const low = next < 520 || window.innerHeight < 840;
      setSize({ width: next, height: low ? LOW_PX : TALL_PX });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  const shownRange = dragging?.range ?? fitRange(range, state);
  const g = useMemo(() => eqGeometry(width, height, shownRange), [width, height, shownRange]);

  const points = EQ_SECTIONS.map((section) => ({ section, ...pointOf(g, state, section) }));
  const current = points.find((p) => p.section.id === selected) ?? points[0];

  /** The two width grips of the selected band, on its curve at half its gain. */
  const grips: { part: 'lower' | 'upper'; x: number; y: number }[] = [];
  if (current.section.kind === 'peak') {
    const centre = state.values[current.section.freq];
    const edges = bandEdges(centre, state.values[current.section.q as number]);
    const y = clamp(g.yOf((state.values[current.section.gain as number]) / 2), g.top, g.bottom);
    const lower = Math.min(g.xOf(edges[0]), current.x - GRIP_GAP_PX);
    const upper = Math.max(g.xOf(edges[1]), current.x + GRIP_GAP_PX);
    if (lower >= g.left) grips.push({ part: 'lower', x: lower, y });
    if (upper <= g.right) grips.push({ part: 'upper', x: upper, y });
  }

  /** What a press at this place takes hold of: the nearest point or grip, so overlapping ones stay reachable. */
  const targetAt = (clientX: number, clientY: number, reach: number): Target | null => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best: Target | null = null;
    let nearest = reach;
    for (const p of points) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < nearest) { nearest = d; best = { section: p.section, part: 'point' }; }
    }
    for (const grip of grips) {
      const d = Math.hypot(grip.x - x, grip.y - y);
      if (d < nearest) { nearest = d; best = { section: current.section, part: grip.part }; }
    }
    return best;
  };
  const reachOf = (pointerType: string) => (pointerType === 'touch' ? GRAB.touch : GRAB.mouse);

  const turnQ = useCallback((section: EqSection, steps: number, fine: boolean) => {
    if (section.q === undefined) return;
    setValue(section.q, eqNudge(section.q, state.values[section.q], steps, fine));
  }, [setValue, state]);

  // React's onWheel is passive, so the page would scroll behind the point: a native listener, attached
  // once, that reads the newest handler through a ref.
  const wheel = useRef<(event: WheelEvent) => void>(() => undefined);
  const carried = useRef(0);
  useEffect(() => {
    wheel.current = (event) => {
      const section = dragRef.current?.section ?? targetAt(event.clientX, event.clientY, GRAB.mouse)?.section;
      if (!section || section.q === undefined) return; // not on a band: let the page scroll
      event.preventDefault();
      const { notches, rest } = wheelNotches(event, carried.current);
      carried.current = rest;
      if (notches !== 0) {
        onSelect(section.id);
        turnQ(section, notches, event.shiftKey);
      }
    };
  });
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (event: WheelEvent) => wheel.current(event);
    // A finger that holds a point drags it; anywhere else on the graph it scrolls the page. CSS
    // touch-action can't tell the two apart: the points' own setting is ignored inside an <svg>.
    const onTouchMove = (event: TouchEvent) => { if (dragRef.current) event.preventDefault(); };
    svg.addEventListener('wheel', onWheel, { passive: false });
    svg.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => {
      svg.removeEventListener('wheel', onWheel);
      svg.removeEventListener('touchmove', onTouchMove);
    };
  }, []);

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || dragRef.current) return;
    const target = targetAt(event.clientX, event.clientY, reachOf(event.pointerType));
    if (!target) return;
    event.preventDefault();
    // optional: jsdom has no pointer capture
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.currentTarget.dataset.pointer = ''; // focus came from a press: no keyboard ring
    const { section, part } = target;
    const point = pointOf(g, state, section);
    let rawX = part === 'point' ? point.x : (grips.find((grip) => grip.part === part)?.x ?? point.x);
    // A cut that is OFF is already past the edge; a small move inwards brings it back.
    if (part === 'point' && eqCutIsOff(state, section)) rawX = section.kind === 'low-cut' ? g.left - OFF_PX : g.right + OFF_PX;
    const rawY = section.gain !== undefined ? g.yOf(state.values[section.gain]) : point.y;
    dragRef.current = { section, part, pointerId: event.pointerId, x: event.clientX, y: event.clientY, rawX, rawY, moved: false };
    setDragging({ id: section.id, range: shownRange });
    onSelect(section.id);
    pointRefs.current.get(section.id)?.focus({ preventScroll: true });
  };

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag) {
      const over = event.pointerType === 'touch' ? null : targetAt(event.clientX, event.clientY, GRAB.mouse);
      setHovered(over?.section.id ?? null);
      return;
    }
    if (event.pointerId !== drag.pointerId) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DEAD_ZONE_PX) return;
    drag.moved = true;
    const speed = event.shiftKey ? 1 / FINE_DRAG : 1;
    drag.rawX = clamp(drag.rawX + (event.clientX - drag.x) * speed, g.left - OVERRUN_PX, g.right + OVERRUN_PX);
    drag.rawY = clamp(drag.rawY + (event.clientY - drag.y) * speed, g.yOf(20), g.yOf(-20));
    drag.x = event.clientX;
    drag.y = event.clientY;

    const { section, part } = drag;
    if (part !== 'point') {
      setValue(section.q as number, Math.min(10, qFromEdge(state.values[section.freq], g.hzOf(drag.rawX))));
      return;
    }
    const pastEdge = section.kind === 'low-cut' ? drag.rawX <= g.left - OFF_PX : drag.rawX >= g.right + OFF_PX;
    const off = eqOffValue(section.freq);
    if (off !== undefined && pastEdge) setValue(section.freq, off);
    else setValue(section.freq, g.hzOf(clamp(drag.rawX, g.left, g.right)));
    if (section.gain !== undefined) setValue(section.gain, g.dbOf(drag.rawY));
  };

  const endDrag = (event: PointerEvent<SVGSVGElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(null);
  };

  const onDoubleClick = (event: MouseEvent<SVGSVGElement>) => {
    const section = targetAt(event.clientX, event.clientY, GRAB.mouse)?.section;
    if (section?.gain !== undefined) setValue(section.gain, 0);
  };

  const onPointKey = (event: KeyboardEvent<SVGGElement>, section: EqSection) => {
    delete svgRef.current?.dataset.pointer;
    const v = state.values;
    const fine = event.shiftKey;
    const freq = (steps: number) => setValue(section.freq, eqNudge(section.freq, v[section.freq], steps, fine));
    const gain = (steps: number) => {
      if (section.gain !== undefined) setValue(section.gain, eqNudge(section.gain, v[section.gain], steps, fine));
    };
    switch (event.key) {
      case 'ArrowLeft': freq(-1); break;
      case 'ArrowRight': freq(1); break;
      case 'ArrowUp': gain(1); break;
      case 'ArrowDown': gain(-1); break;
      case 'PageUp': turnQ(section, 1, fine); break;
      case 'PageDown': turnQ(section, -1, fine); break;
      default: return;
    }
    event.preventDefault();
  };

  const curves = useMemo(
    () => EQ_SECTIONS.map((section) => {
      const at = (hz: number) => sectionDb(state, section, hz);
      return { id: section.id, on: eqIsOn(state, section), line: curvePath(g, at), area: areaPath(g, at) };
    }),
    [g, state],
  );
  const total = useMemo(() => curvePath(g, (hz) => totalDb(state, EQ_SECTIONS, hz)), [g, state]);
  const ghost = useMemo(() => (before ? curvePath(g, (hz) => totalDb(before, EQ_SECTIONS, hz)) : null), [g, before]);

  const masterOff = state.masterOn === false;
  const readoutId = dragging?.id ?? hovered;
  const readout = points.find((p) => p.section.id === readoutId);

  return (
    <div ref={boxRef} className="eq-graph" data-testid="eq-graph">
      <svg
        ref={svgRef}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className={dragging ? 'dragging' : undefined}
        role="group"
        aria-label="Global EQ graph"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onPointerLeave={() => setHovered(null)}
        onDoubleClick={onDoubleClick}
      >
        <defs>
          <clipPath id="eq-plot"><rect x={g.left} y={g.top} width={g.right - g.left} height={g.bottom - g.top} /></clipPath>
        </defs>

        <g aria-hidden="true" className="eq-grid">
          {freqLines(g).map(({ hz, label }) => (
            <g key={hz}>
              <line x1={g.xOf(hz)} x2={g.xOf(hz)} y1={g.top} y2={g.bottom} className={label ? 'major' : undefined} />
              {label && <text x={g.xOf(hz)} y={g.height - 7} textAnchor={hz === 20000 ? 'end' : 'middle'}>{label}</text>}
            </g>
          ))}
          {dbLines(g).map((db) => (
            <g key={db}>
              <line x1={g.left} x2={g.right} y1={g.yOf(db)} y2={g.yOf(db)} className={db === 0 ? 'zero' : 'major'} />
              <text x={g.left - 7} y={g.yOf(db) + 3} textAnchor="end">{db > 0 ? `+${db}` : db === 0 ? '0' : `−${-db}`}</text>
            </g>
          ))}
        </g>

        <g aria-hidden="true" clipPath="url(#eq-plot)" className={masterOff ? 'eq-curves bypassed' : 'eq-curves'}>
          {curves.map(({ id, on, line, area }) => (
            <g key={id} className={`eq-band ${on ? '' : 'off'} ${id === selected ? 'selected' : ''}`} style={{ color: EQ_LOOK[id].color }}>
              {on && <path d={area} className="area" />}
              <path d={line} className="line" />
            </g>
          ))}
          {ghost && <path d={ghost} className="eq-ghost" data-testid="eq-ghost" />}
          <path d={total} className="eq-total" data-testid="eq-total" />
        </g>

        {grips.map((grip) => (
          <g key={grip.part} className="eq-grip" style={{ color: EQ_LOOK[selected].color }} data-grip={grip.part}>
            <circle cx={grip.x} cy={grip.y} r={14} className="hit" />
            <rect x={grip.x - 3} y={grip.y - 8} width={6} height={16} rx={3} />
          </g>
        ))}

        {points.map(({ section, x, y }) => {
          const { color, mark } = EQ_LOOK[section.id];
          const live = eqIsOn(state, section) && !eqCutIsOff(state, section);
          const main = section.gain ?? section.freq;
          const limit = section.gain !== undefined ? 20 : 20001;
          return (
            <g
              key={section.id}
              ref={(el) => { if (el) pointRefs.current.set(section.id, el); else pointRefs.current.delete(section.id); }}
              role="slider"
              tabIndex={0}
              aria-label={`${section.label} point`}
              aria-valuemin={section.gain !== undefined ? -20 : 19}
              aria-valuemax={limit}
              aria-valuenow={Number(state.values[main].toFixed(2))}
              aria-valuetext={`${sectionReading(state, section)}${eqIsOn(state, section) ? '' : ', switched off'}`}
              className={`eq-point ${live ? '' : 'off'} ${section.id === selected ? 'selected' : ''}`}
              style={{ color }}
              transform={`translate(${x.toFixed(1)} ${y.toFixed(1)})`}
              onFocus={() => onSelect(section.id)}
              onKeyDown={(event) => onPointKey(event, section)}
            >
              <circle r={GRAB.mouse} className="hit" />
              <circle r={15} className="ring" />
              <circle r={10} className="dot" />
              <text y={3.5} textAnchor="middle">{mark}</text>
            </g>
          );
        })}
      </svg>

      {readout && (
        <div
          aria-hidden="true"
          className="eq-readout"
          style={{
            left: clamp(readout.x, 95, Math.max(95, width - 95)),
            top: readout.y > 62 ? readout.y - 22 : readout.y + 22,
            transform: `translate(-50%, ${readout.y > 62 ? '-100%' : '0'})`,
          }}
        >
          <b style={{ color: EQ_LOOK[readout.section.id].color }}>{readout.section.label}</b>{' '}
          {sectionReading(state, readout.section)}
        </div>
      )}
    </div>
  );
}
