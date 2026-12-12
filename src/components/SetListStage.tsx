import { useEffect } from 'react';
import { Button } from '@/components/ui/Button';
import { SysExCodec } from '@/core/SysExCodec';
import type { EntryStatus, SetEntry } from '@/core/setList';
import type { useSetListJump } from '@/hooks/useSetListJump';
import type { SetListsApi } from '@/hooks/useSetLists';
import { EntryStatusChip } from './EntryStatusChip';

interface SetListStageProps {
  setLists: SetListsApi;
  entries: SetEntry[];
  statuses: EntryStatus[];
  presetNames: (string | null)[];
  currentSlot: number | null;
  connected: boolean;
  jump: ReturnType<typeof useSetListJump>;
  selectedId: string | null;
  onExit: () => void;
}

const NEXT_KEYS = ['ArrowRight', 'ArrowDown', 'PageDown'];
const PREVIOUS_KEYS = ['ArrowLeft', 'ArrowUp', 'PageUp'];
const OFFLINE = 'Connect the GP-200 to jump between patches.';

/** True when the key press belongs to a form field. */
function typingInField(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable);
}

/** The set list as a big, thumb-sized screen for playing live. Escape is handled by the sheet. */
export function SetListStage({
  setLists, entries, statuses, presetNames, connected, jump, selectedId, onExit,
}: SetListStageProps) {
  const highlighted = entries.findIndex((e) => e.id === selectedId);
  const shownAt = jump.position ?? (highlighted >= 0 ? highlighted : null);
  const shown = shownAt === null ? null : entries[shownAt];

  // Page-turner pedals send PageUp / PageDown; arrows work from a keyboard.
  const { step } = jump;
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.altKey || event.ctrlKey || event.metaKey || typingInField(event.target)) return;
      const delta = NEXT_KEYS.includes(event.key) ? 1 : PREVIOUS_KEYS.includes(event.key) ? -1 : 0;
      if (delta === 0) return;
      event.preventDefault();
      if (connected) step(delta);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [connected, step]);

  const total = entries.length;
  const big = { minHeight: 64, fontSize: '1.25rem' } as const;

  return (
    <div className="patch-picker sl-stage gap-3 px-4 py-3">
      <div className="flex items-center gap-3 flex-shrink-0">
        <Button size="sm" variant="secondary" onClick={onExit} title="Back to the set list (Escape)">EXIT STAGE</Button>
        <span className="font-mono-display text-caption" style={{ color: 'var(--text-muted)' }}>
          {setLists.activeList?.name}
        </span>
        <span className="font-mono-display ml-auto" style={{ color: 'var(--text-secondary)' }} aria-live="polite">
          {shownAt === null ? `– of ${total}` : `${shownAt + 1} of ${total}`}
        </span>
      </div>

      <div className="sl-stage-now flex-shrink-0" aria-live="polite">
        <span className="sl-stage-name font-mono-display">
          {shown ? (presetNames[shown.slot] ?? shown.name) || '-' : 'Not on the list'}
        </span>
        <span className="flex items-center gap-3">
          {shown && (
            <span className="font-mono-display" style={{ color: 'var(--text-muted)', fontSize: '1.25rem' }}>
              {SysExCodec.slotToLabel(shown.slot)}
            </span>
          )}
          {shown && shownAt !== null && (
            <EntryStatusChip status={statuses[shownAt]} remembered={shown.name} big />
          )}
        </span>
      </div>

      {!connected && (
        <p className="font-mono-display text-caption" role="status" style={{ color: 'var(--accent-red, #c05050)' }}>{OFFLINE}</p>
      )}

      <div className="grid grid-cols-2 gap-3 flex-shrink-0">
        <Button variant="secondary" style={big} disabled={!jump.canStep(-1)} onClick={() => jump.step(-1)} title={connected ? 'Previous patch (Left, Up, Page Up)' : OFFLINE}>
          ◀ PREV
        </Button>
        <Button variant="primary" style={big} disabled={!jump.canStep(1)} onClick={() => jump.step(1)} title={connected ? 'Next patch (Right, Down, Page Down)' : OFFLINE}>
          NEXT ▶
        </Button>
      </div>
      <Button
        variant="secondary"
        style={{ minHeight: 48 }}
        disabled={!connected || highlighted < 0}
        onClick={() => jump.jumpTo(highlighted)}
        className="flex-shrink-0"
        title={connected ? 'Switch the pedal to the highlighted patch' : OFFLINE}
      >
        JUMP TO HIGHLIGHTED
      </Button>

      <div className="sl-stage-list flex-1 min-h-0 overflow-y-auto" role="group" aria-label="Set list">
        {entries.map((entry, i) => (
          <button
            key={entry.id}
            type="button"
            disabled={!connected}
            className={`sl-stage-row${i === shownAt ? ' current' : ''}${entry.id === selectedId ? ' selected' : ''}`}
            onClick={() => jump.jumpTo(i)}
          >
            <span className="sl-pos">{i + 1}</span>
            <span className="sl-stage-rowname font-mono-display">{presetNames[entry.slot] ?? entry.name ?? '-'}</span>
            <EntryStatusChip status={statuses[i]} remembered={entry.name} />
            <span className="pp-badge">{SysExCodec.slotToLabel(entry.slot)}</span>
            {i === shownAt && <span className="pp-now">NOW</span>}
          </button>
        ))}
      </div>
    </div>
  );
}
