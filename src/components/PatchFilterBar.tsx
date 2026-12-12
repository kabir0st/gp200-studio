import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { SLOT_MODULES } from '@/core/effectNames';
import { blockModelOptions } from '@/core/patchGear';
import { activeFilterCount, describeClause, MIN_GEAR_QUERY } from '@/core/patchFilter';
import type { FilterSpec } from '@/core/patchFilter';
import { useToneNamesVersion } from '@/hooks/useToneNamesVersion';

export interface PatchFilterBarProps {
  spec: FilterSpec;
  onChange: (spec: FilterSpec) => void;
  /** the search text lives in the picker; it counts as a condition here */
  query: string;
  lists: { id: string; name: string }[];
  shown: number;
  total: number;
  /** slots whose gear has not been read yet (matters with gear clauses or a gear search) */
  unread: number;
  onClear: () => void;
}

const FIELD = 'font-mono-display text-caption min-h-10 sm:min-h-8 rounded px-2 border border-border-active';

/** Favourites, set list and gear filters for the patch list. Pure controls: the picker applies them. */
export function PatchFilterBar({
  spec, onChange, query, lists, shown, total, unread, onClear,
}: PatchFilterBarProps) {
  useToneNamesVersion(); // re-render when a User IR or SnapTone is renamed
  const [open, setOpen] = useState(false);
  const [block, setBlock] = useState(3);
  const [model, setModel] = useState('');
  const options = blockModelOptions(block);
  const active = activeFilterCount({ ...spec, query });
  const showUnread = unread > 0 && (spec.gear.length > 0 || query.length >= MIN_GEAR_QUERY);
  const fieldStyle = { background: 'var(--bg-input)', color: 'var(--text-primary)' };

  function addClause() {
    const clause = { block, model: model === '' ? null : model };
    const same = spec.gear.some((c) => c.block === clause.block && c.model === clause.model);
    if (!same) onChange({ ...spec, gear: [...spec.gear, clause] });
  }

  return (
    <div className="pp-filters" role="group" aria-label="Patch filters">
      <div className="pp-filter-row">
        <Button
          size="sm"
          variant={spec.favouritesOnly ? 'primary' : 'secondary'}
          aria-pressed={spec.favouritesOnly}
          onClick={() => onChange({ ...spec, favouritesOnly: !spec.favouritesOnly })}
          title="Show only starred patches"
        >
          ★ FAVOURITES
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          title="Filter by set list or by the gear a patch uses"
        >
          FILTERS{active > 0 ? ` (${active})` : ''}
        </Button>
        <span className="pp-count" aria-live="polite">{shown} of {total}</span>
        <Button
          size="sm"
          variant="ghost"
          disabled={active === 0 && !spec.includeOff}
          onClick={onClear}
          title="Remove every filter and the search text"
        >
          CLEAR FILTERS
        </Button>
      </div>

      {open && (
        <div className="pp-filter-row">
          <label className="pp-filter-field">
            <span>IN SET LIST</span>
            <select
              className={FIELD}
              style={fieldStyle}
              value={spec.setList ?? ''}
              onChange={(e) => onChange({ ...spec, setList: e.target.value === '' ? null : e.target.value })}
            >
              <option value="">Off</option>
              <option value="any">Any list</option>
              {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </label>
          <label className="pp-filter-field">
            <span>GEAR</span>
            <select
              className={FIELD}
              style={fieldStyle}
              aria-label="Gear block"
              value={block}
              onChange={(e) => { setBlock(Number(e.target.value)); setModel(''); }}
            >
              {SLOT_MODULES.map((m, i) => <option key={m} value={i}>{m}</option>)}
            </select>
          </label>
          <select
            className={`${FIELD} pp-model`}
            style={fieldStyle}
            aria-label="Gear model"
            value={model}
            onChange={(e) => setModel(e.target.value)}
          >
            <option value="">Any model</option>
            {options.map((o) => <option key={o.effectId} value={o.name}>{o.name}</option>)}
          </select>
          <Button size="sm" variant="secondary" onClick={addClause} title="Only show patches that use this gear">
            ADD
          </Button>
          <label className="pp-filter-check">
            <input
              type="checkbox"
              checked={spec.includeOff}
              onChange={(e) => onChange({ ...spec, includeOff: e.target.checked })}
            />
            include switched-off blocks
          </label>
        </div>
      )}

      {(spec.gear.length > 0 || showUnread) && (
        <div className="pp-filter-row">
          {spec.gear.map((clause, i) => (
            <button
              key={`${clause.block}:${clause.model ?? ''}`}
              type="button"
              className="pp-chip"
              aria-label={`Remove filter ${describeClause(clause)}`}
              onClick={() => onChange({ ...spec, gear: spec.gear.filter((_, at) => at !== i) })}
            >
              {describeClause(clause)} <span aria-hidden="true">✕</span>
            </button>
          ))}
          {showUnread && (
            <span className="pp-note">{unread} patches not read yet</span>
          )}
        </div>
      )}
    </div>
  );
}
