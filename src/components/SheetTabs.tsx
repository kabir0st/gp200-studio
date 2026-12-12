import type { KeyboardEvent } from 'react';

export type SheetTab = 'patches' | 'lists';

const TABS: { id: SheetTab; label: string }[] = [
  { id: 'patches', label: 'PATCHES' },
  { id: 'lists', label: 'SET LISTS' },
];

/** Tab bar under the sheet header; Left / Right / Home / End move between tabs. */
export function SheetTabs({ tab, onChange }: { tab: SheetTab; onChange: (tab: SheetTab) => void }) {
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const at = TABS.findIndex((t) => t.id === tab);
    let to = at;
    if (event.key === 'ArrowRight') to = (at + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') to = (at - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') to = 0;
    else if (event.key === 'End') to = TABS.length - 1;
    else return;
    event.preventDefault();
    onChange(TABS[to].id);
    document.getElementById(`sheet-tab-${TABS[to].id}`)?.focus();
  }

  return (
    <div
      role="tablist"
      aria-label="Patch manager views"
      className="flex flex-shrink-0 px-4"
      style={{ borderBottom: '1px solid var(--border-active)' }}
      onKeyDown={onKeyDown}
    >
      {TABS.map((t) => (
        <button
          key={t.id}
          id={`sheet-tab-${t.id}`}
          type="button"
          role="tab"
          aria-selected={tab === t.id}
          aria-controls={`sheet-panel-${t.id}`}
          tabIndex={tab === t.id ? 0 : -1}
          onClick={() => onChange(t.id)}
          className="font-mono-display font-bold text-caption min-h-10 px-4"
          style={{
            color: tab === t.id ? 'var(--accent)' : 'var(--text-muted)',
            borderBottom: `2px solid ${tab === t.id ? 'var(--accent)' : 'transparent'}`,
            marginBottom: -1,
          }}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
