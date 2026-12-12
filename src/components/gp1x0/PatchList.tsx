import { useMemo, useState } from 'react';

interface PatchListProps {
  names: string[];
  connected: boolean;
  /** Slot (from 0) shown in the viewer. */
  selected: number | null;
  /** Slot (from 0) the pedal is on. */
  current: number | null;
  busy: boolean;
  onRead: (slot: number) => void;
  onSwitch: (slot: number) => void;
}

export function PatchList({ names, connected, selected, current, busy, onRead, onSwitch }: PatchListProps) {
  const [filter, setFilter] = useState('');
  const rows = useMemo(() => {
    const f = filter.trim().toLowerCase();
    const all = Array.from({ length: 200 }, (_, slot) => ({ slot, number: String(slot + 1).padStart(3, '0'), name: names[slot] ?? '' }));
    return f ? all.filter((r) => r.name.toLowerCase().includes(f) || r.number.includes(f)) : all;
  }, [names, filter]);

  return (
    <section className="g1-panel" aria-labelledby="g1-list-title">
      <h2 id="g1-list-title" className="g1-h2">
        Patches on the pedal
      </h2>
      {!connected ? <p className="g1-small">Connect the pedal to see its patch names and read them. You can still open files below.</p> : null}
      <label className="g1-field">
        <span className="g1-field-label">Filter by name or number</span>
        <input type="search" aria-label="Filter patches" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </label>
      <ul className="g1-list" aria-label="Patch list">
        {rows.map((r) => (
          <li key={r.slot} className="g1-row" data-selected={selected === r.slot ? 'true' : 'false'}>
            <button
              type="button"
              className="g1-row-btn"
              disabled={!connected || busy}
              aria-label={`Read patch ${r.number}${r.name ? ` ${r.name}` : ''}`}
              aria-current={selected === r.slot ? 'true' : undefined}
              onClick={() => onRead(r.slot)}
            >
              <span className="g1-row-num">{r.number}</span>
              <span className="g1-row-name">{connected ? r.name || '(empty name)' : ''}</span>
              {current === r.slot ? <span className="g1-tag">on the pedal now</span> : null}
            </button>
            {connected && selected === r.slot ? (
              <button type="button" className="g1-btn g1-btn-small" disabled={busy} onClick={() => onSwitch(r.slot)}>
                Switch the pedal to this patch
              </button>
            ) : null}
          </li>
        ))}
        {rows.length === 0 ? <li className="g1-small">No patch matches that.</li> : null}
      </ul>
    </section>
  );
}
