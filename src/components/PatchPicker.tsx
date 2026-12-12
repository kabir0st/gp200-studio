import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { SysExCodec } from '@/core/SysExCodec';
import { useRowDrag } from '@/hooks/useRowDrag';
import {
  activeFilterCount, EMPTY_FILTER, gearHit, matchesFilters, textMatches, unreadGearCount,
} from '@/core/patchFilter';
import type { FilterData, FilterSpec, GearHit } from '@/core/patchFilter';
import { SLOT_MODULES } from '@/core/effectNames';
import { basedOnOf, usePedalManifest } from '@/components/board/pedalManifest';
import type { PatchGear } from '@/core/patchGear';
import { PatchFilterBar } from './PatchFilterBar';

/** Turns on the star on each row and the filter bar. Slots here are the rows' own. */
export interface PatchPickerFilters {
  favourites: ReadonlySet<number>;
  lists: { id: string; name: string; slots: ReadonlySet<number> }[];
  gear: (PatchGear | null)[];
  onToggleFavourite: (slot: number) => void;
  /** stars are shown but cannot be pressed */
  starsDisabled?: boolean;
}

export interface PatchPickerReorder {
  /** Rows whose patch is not where the pedal has it. */
  moved: ReadonlySet<number>;
  /** Rows were dragged: `draggedSlot` is the row the drag started on. */
  onMove: (draggedSlot: number, insertBefore: number) => void;
  /** Alt+Up / Alt+Down on a focused row. */
  onNudge: (delta: -1 | 1) => void;
  disabled?: boolean;
}

export interface PatchPickerProps {
  presetNames: (string | null)[];
  namesLoadProgress: number;
  currentSlot: number | null;
  /** single-select highlight (the anchor row) */
  selected: number | null;
  /** Extra rows painted as selected. Omit for hosts that only single-select. */
  multiSelected?: ReadonlySet<number>;
  /** Modifiers let a host build shift-ranges and ctrl-toggles; hosts that
   *  only single-select can ignore the second argument. */
  onSelect: (slot: number, modifiers?: { shift: boolean; toggle: boolean }) => void;
  /** double-click / Enter confirm */
  onActivate?: (slot: number) => void;
  /** Turns on drag and keyboard rearranging. Without it the list only selects. */
  reorder?: PatchPickerReorder;
  /** Stars and the favourite / set list / gear filters. Without it the list only searches. */
  filters?: PatchPickerFilters;
  /** Show only patches using this model (the board's "find patches" button). A new object applies again. */
  incomingGear?: { block: number; model: string; nonce: number } | null;
}

interface PatchRow {
  slot: number;
  label: string;
  bank: number;
  name: string | null;
}

interface BankCategory {
  bank: number;
  /** how many slots in this bank have a known name */
  named: number;
}

interface BankGroup {
  bank: number;
  rows: PatchRow[];
}

const ALL = -1;
const TOTAL_SLOTS = 256;

/** All 256 slots decorated with their bank + label. */
function buildRows(presetNames: (string | null)[]): PatchRow[] {
  return Array.from({ length: TOTAL_SLOTS }, (_unused, slot) => ({
    slot,
    label: SysExCodec.slotToLabel(slot),
    bank: Math.floor(slot / 4) + 1,
    name: presetNames[slot] ?? null,
  }));
}

/** One rail entry per bank, carrying its count of named slots. */
function buildBankCategories(rows: PatchRow[]): BankCategory[] {
  const named = new Map<number, number>();
  for (const row of rows) {
    if (row.name !== null) named.set(row.bank, (named.get(row.bank) ?? 0) + 1);
  }
  return Array.from({ length: 64 }, (_unused, index) => {
    const bank = index + 1;
    return { bank, named: named.get(bank) ?? 0 };
  });
}

const NO_SLOTS: ReadonlySet<number> = new Set();

/** What matchesFilters looks things up in; with no `filters` prop nothing but the text applies. */
function filterDataOf(
  filters: PatchPickerFilters | undefined,
  basedOn: (effectId: number) => string,
): FilterData {
  if (!filters) return { favourites: NO_SLOTS, setListSlots: () => NO_SLOTS, gear: [], basedOnOf: basedOn };
  return {
    basedOnOf: basedOn,
    favourites: filters.favourites,
    setListSlots: (which) => {
      if (which !== 'any') return filters.lists.find((l) => l.id === which)?.slots ?? NO_SLOTS;
      return new Set(filters.lists.flatMap((l) => [...l.slots]));
    },
    gear: filters.gear,
  };
}

/** Bucket visible rows by bank, in ascending bank order. */
function groupRows(rows: PatchRow[]): BankGroup[] {
  const byBank = new Map<number, PatchRow[]>();
  for (const row of rows) {
    const bucket = byBank.get(row.bank) ?? [];
    bucket.push(row);
    byBank.set(row.bank, bucket);
  }
  const banks = [...byBank.keys()].sort((first, second) => first - second);
  return banks.map((bank) => ({ bank, rows: byBank.get(bank)! }));
}

function bankLabel(bank: number): string {
  return `BANK ${String(bank).padStart(2, '0')}`;
}

/** "AMP · JCM800", plus what it is based on when that adds something. */
function gearTag(hit: GearHit): string {
  const parts = [SLOT_MODULES[hit.block] ?? '?', hit.name];
  if (hit.basedOn && hit.basedOn !== hit.name) parts.push(hit.basedOn);
  return parts.join(' · ');
}

function slotName(name: string | null, namesLoadProgress: number): string {
  if (name !== null) return name;
  if (namesLoadProgress < TOTAL_SLOTS) return '…';
  return '-';
}

/**
 * Rich patch browser: a bank rail + search + scrolling list of labelled
 * rows, modelled on EffectPicker. Presentational: selection lives in the
 * host (DeviceSlotBrowser modal, PatchManagerSheet side sheet).
 */
export function PatchPicker({
  presetNames,
  namesLoadProgress,
  currentSlot,
  selected,
  multiSelected,
  onSelect,
  onActivate,
  reorder,
  filters,
  incomingGear,
}: PatchPickerProps) {
  const rows = useMemo(() => buildRows(presetNames), [presetNames]);
  const categories = useMemo(() => buildBankCategories(rows), [rows]);
  const totalNamed = useMemo(
    () => rows.filter((row) => row.name !== null).length,
    [rows],
  );

  const [bank, setBank] = useState(ALL);
  const [query, setQuery] = useState('');
  const [spec, setSpec] = useState<FilterSpec>(EMPTY_FILTER);
  const artIndex = usePedalManifest();
  const listRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<HTMLButtonElement>(null);
  const latestSelected = useRef(selected);
  useEffect(() => {
    latestSelected.current = selected;
  });

  const { drag, start: startDrag, consumeClick } = useRowDrag({
    listRef,
    enabled: reorder !== undefined && !reorder.disabled,
    onBegin: (slot) => {
      if (slot !== selected && !multiSelected?.has(slot)) onSelect(slot);
    },
    onDrop: (slot, insertBefore) => reorder?.onMove(slot, insertBefore),
  });

  // "Find patches that use this model": start from a clean filter with that one clause
  useEffect(() => {
    if (!incomingGear) return;
    setSpec({ ...EMPTY_FILTER, gear: [{ block: incomingGear.block, model: incomingGear.model }] });
    setQuery('');
    setBank(ALL);
  }, [incomingGear]);

  // bring the selected (or current) slot into view when the list first renders
  useEffect(() => {
    const node = selectedRef.current;
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'center' });
    }
  }, []);

  const normalizedQuery = query.trim().toLowerCase();
  const filterData = filterDataOf(filters, (effectId) => basedOnOf(artIndex, effectId));
  const active = filters ? { ...spec, query: normalizedQuery } : { ...EMPTY_FILTER, query: normalizedQuery };
  const filtered = rows.filter((row) => matchesFilters(row.slot, row.label, row.name, active, filterData));
  const visibleRows = filtered.filter((row) => {
    return bank === ALL || row.bank === bank || normalizedQuery !== '';
  });
  // rows found only through their gear go in their own group after the name matches
  const gearHits = new Map<number, GearHit>();
  if (normalizedQuery !== '') {
    for (const row of visibleRows) {
      if (textMatches(normalizedQuery, row.name, row.label)) continue;
      const hit = gearHit(filterData.gear[row.slot], normalizedQuery, active.includeOff, filterData.basedOnOf);
      if (hit) gearHits.set(row.slot, hit);
    }
  }
  const nameRows = visibleRows.filter((row) => !gearHits.has(row.slot));
  const gearRows = visibleRows.filter((row) => gearHits.has(row.slot));
  const groups = groupRows(nameRows);

  function railClass(target: number): string {
    const classes = ['pp-cat'];
    if (bank === target && normalizedQuery === '') classes.push('active');
    return classes.join(' ');
  }

  function handleActivate(slot: number) {
    onActivate?.(slot);
  }

  // ↑/↓ move focus between visible rows; Home/End jump to the ends
  function handleListKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    if (reorder && event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      if (reorder.disabled) return;
      reorder.onNudge(event.key === 'ArrowUp' ? -1 : 1);
      // the host re-renders with the new order first; then follow the anchor
      setTimeout(() => {
        const anchor = latestSelected.current;
        if (anchor === null) return;
        listRef.current?.querySelector<HTMLElement>(`.pp-row[data-slot="${anchor}"]`)?.focus();
      }, 0);
      return;
    }
    const foundRows = listRef.current?.querySelectorAll<HTMLButtonElement>('.pp-row');
    const buttons = [...(foundRows ?? [])];
    if (buttons.length === 0) return;
    event.preventDefault();
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const targets: Record<string, number> = {
      ArrowDown: Math.min(current + 1, buttons.length - 1),
      ArrowUp: Math.max(current - 1, 0),
      Home: 0,
      End: buttons.length - 1,
    };
    buttons[targets[event.key]]?.focus();
  }

  const dragged = drag === null ? null : draggedSlots(drag.slot, selected, multiSelected);
  let dropRow: { slot: number; after: boolean } | null = null;
  if (drag?.insertBefore != null) {
    if (visibleRows.some((row) => row.slot === drag.insertBefore)) {
      dropRow = { slot: drag.insertBefore, after: false };
    } else {
      const before = visibleRows.filter((row) => row.slot < drag.insertBefore!);
      const last = before[before.length - 1];
      if (last) dropRow = { slot: last.slot, after: true };
    }
  }
  let ghostLabel = '';
  if (drag && dragged) {
    ghostLabel = dragged.size > 1
      ? `${dragged.size} patches`
      : (rows[drag.slot].name ?? SysExCodec.slotToLabel(drag.slot));
  }

  function renderRow(row: PatchRow, hit?: GearHit) {
    const isAnchor = row.slot === selected;
    const isSelected = isAnchor || (multiSelected?.has(row.slot) ?? false);
    const isCurrent = row.slot === currentSlot;
    const rowClasses = ['pp-row'];
    if (isSelected) rowClasses.push('selected');
    if (isCurrent) rowClasses.push('current');
    const isMoved = reorder?.moved.has(row.slot) ?? false;
    if (isMoved) rowClasses.push('moved');
    if (dragged?.has(row.slot)) rowClasses.push('dragging');
    if (dropRow?.slot === row.slot) {
      rowClasses.push(dropRow.after ? 'drop-after' : 'drop-before');
    }
    const starred = filters?.favourites.has(row.slot) ?? false;
    return (
      <div key={row.slot} className={filters ? 'pp-line has-star' : 'pp-line'}>
      <button
        type="button"
        ref={(node) => {
          if (isAnchor || (selected === null && isCurrent)) {
            selectedRef.current = node;
          }
        }}
        className={rowClasses.join(' ')}
        data-slot={row.slot}
        aria-current={isAnchor}
        aria-selected={isSelected}
        onPointerDown={reorder ? (event) => startDrag(event, row.slot) : undefined}
        onClick={(event) => {
          if (consumeClick()) return;
          onSelect(row.slot, {
            shift: event.shiftKey,
            toggle: event.ctrlKey || event.metaKey,
          });
        }}
        onDoubleClick={() => handleActivate(row.slot)}
      >
        {reorder && <span className="pp-grip" aria-hidden="true">⠿</span>}
        <span className="pp-badge">{row.label}</span>
        {hit ? (
          <span className="pp-text">
            <span className="pp-name">{slotName(row.name, namesLoadProgress)}</span>
            <span className="pp-gear-tag">{gearTag(hit)}</span>
          </span>
        ) : (
          <span className="pp-name">{slotName(row.name, namesLoadProgress)}</span>
        )}
        {isMoved && <span className="pp-moved" title="Not in this place on the pedal yet">moved</span>}
        {isCurrent && <span className="pp-now">NOW</span>}
      </button>
      {filters && (
        <button
          type="button"
          className={starred ? 'pp-star on' : 'pp-star'}
          aria-label={starred ? 'Remove favourite' : 'Favourite'}
          title={`${starred ? 'Remove favourite' : 'Favourite'}: ${row.label} ${row.name ?? ''}`.trim()}
          disabled={filters.starsDisabled}
          onClick={() => filters.onToggleFavourite(row.slot)}
        >
          <span aria-hidden="true">{starred ? '★' : '☆'}</span>
        </button>
      )}
      </div>
    );
  }

  return (
    <div className="patch-picker">
      <header className="pp-head">
        <input
          className="pp-search"
          type="search"
          placeholder="Search patches, slot (63B) or gear (JCM800)…"
          value={query}
          aria-label="Search patches"
          onChange={(event) => setQuery(event.target.value)}
        />
      </header>

      {filters && (
        <PatchFilterBar
          spec={spec}
          onChange={setSpec}
          query={normalizedQuery}
          lists={filters.lists}
          shown={visibleRows.length}
          total={TOTAL_SLOTS}
          unread={unreadGearCount(rows.map((row) => row.slot), filterData)}
          onClear={() => { setSpec(EMPTY_FILTER); setQuery(''); }}
        />
      )}

      <div className="pp-body">
        <nav className="pp-rail" aria-label="Patch banks">
          <button type="button" className={railClass(ALL)} onClick={() => setBank(ALL)}>
            <span>All banks</span>
            <span className="pp-cat-count">{totalNamed}</span>
          </button>
          {categories.map((category) => (
            <button
              key={category.bank}
              type="button"
              className={railClass(category.bank)}
              onClick={() => setBank(category.bank)}
            >
              <span>{bankLabel(category.bank)}</span>
              <span className="pp-cat-count">{category.named}</span>
            </button>
          ))}
        </nav>

        <div className="pp-list" ref={listRef} onKeyDown={handleListKeyDown}>
          {groups.length === 0 && gearRows.length === 0 && (
            <p className="pp-empty">
              {filters && activeFilterCount(spec) > 0
                ? 'No patches match these filters.'
                : `No patches match “${query}”.`}
            </p>
          )}
          {groups.map((group) => (
            <section key={group.bank} className="pp-group">
              <h3 className="pp-group-head">{bankLabel(group.bank)}</h3>
              {group.rows.map((row) => renderRow(row))}
            </section>
          ))}
          {gearRows.length > 0 && (
            <section className="pp-group">
              <h3 className="pp-group-head">USES “{query.trim()}”</h3>
              {gearRows.map((row) => renderRow(row, gearHits.get(row.slot)))}
            </section>
          )}
        </div>
      </div>
      {drag && dragged && createPortal(
        <div className="pp-ghost" style={{ left: drag.x + 14, top: drag.y + 10 }}>
          {ghostLabel}
        </div>,
        document.body,
      )}
    </div>
  );
}

/** The rows a drag moves: the whole selection when it started on one of them. */
function draggedSlots(
  slot: number,
  selected: number | null,
  multiSelected: ReadonlySet<number> | undefined,
): Set<number> {
  const inSelection = slot === selected || (multiSelected?.has(slot) ?? false);
  if (!inSelection) return new Set([slot]);
  const all = new Set(multiSelected);
  if (selected !== null) all.add(selected);
  return all;
}
