import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/Button';
import { SysExCodec } from '@/core/SysExCodec';
import { entryStatus } from '@/core/setList';
import type { EntryStatus } from '@/core/setList';
import { useRowDrag } from '@/hooks/useRowDrag';
import { useSetListJump } from '@/hooks/useSetListJump';
import type { SetListsApi } from '@/hooks/useSetLists';
import { EntryStatusChip } from './EntryStatusChip';
import { SetListStage } from './SetListStage';
import { SetListToolbar } from './SetListToolbar';

export interface SetListPanelProps {
  setLists: SetListsApi;
  presetNames: (string | null)[];
  namesLoadProgress: number;
  currentSlot: number | null;
  connected: boolean;
  onActivate: (slot: number) => Promise<void>;
  stage: boolean;
  onStageChange: (stage: boolean) => void;
}

const OFFLINE = 'Connect the GP-200 to jump between patches. Editing the list works without it.';

/** The SET LISTS tab: pick a list, arrange it, jump through it on the pedal. */
export function SetListPanel({
  setLists, presetNames, namesLoadProgress, currentSlot, connected, onActivate, stage, onStageChange,
}: SetListPanelProps) {
  const entries = useMemo(() => setLists.activeList?.entries ?? [], [setLists.activeList]);
  const listId = setLists.activeList?.id ?? null;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const namesReady = connected && namesLoadProgress >= 256;
  const statuses = useMemo<EntryStatus[]>(
    () => entries.map((e) => entryStatus(e, presetNames, namesReady)),
    [entries, presetNames, namesReady],
  );

  const selectedIndex = entries.findIndex((e) => e.id === selectedId);
  const selected = selectedIndex >= 0 ? entries[selectedIndex] : null;
  const selectedStatus = selectedIndex >= 0 ? statuses[selectedIndex] : null;
  const fixable = statuses.some((s) => s.kind === 'changed' || s.kind === 'moved');

  const jump = useSetListJump({
    entries, currentSlot, connected, onActivate,
    onTarget: (index) => setSelectedId(entries[index]?.id ?? null),
  });

  // A different list starts with nothing selected and no memory of the last jump.
  useEffect(() => {
    setSelectedId(null);
    jump.reset();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [listId]);

  // Nothing to show on stage when the list is emptied or the pedal goes away.
  useEffect(() => {
    if (stage && entries.length === 0) onStageChange(false);
  }, [stage, entries.length, onStageChange]);

  const { drag, start: startDrag, consumeClick } = useRowDrag({
    listRef,
    enabled: entries.length > 1,
    onBegin: (position) => setSelectedId(entries[position]?.id ?? null),
    onDrop: (position, insertBefore) => {
      const entry = entries[position];
      if (entry) setLists.moveEntries([entry.id], insertBefore);
    },
  });

  function focusEntry(id: string) {
    setTimeout(() => listRef.current?.querySelector<HTMLElement>(`[data-entry="${id}"]`)?.focus(), 0);
  }

  function remove() {
    if (!selected) return;
    const next = entries[selectedIndex + 1] ?? entries[selectedIndex - 1] ?? null;
    setLists.removeEntries([selected.id]);
    setSelectedId(next?.id ?? null);
    setMessage(`Removed “${selected.name || SysExCodec.slotToLabel(selected.slot)}”. UNDO brings it back.`);
  }

  function shift(delta: -1 | 1) {
    if (!selected) return;
    setLists.shiftEntries([selected.id], delta);
    focusEntry(selected.id);
  }

  function fixAll() {
    const { followed, renamed } = setLists.fixAll(presetNames, namesReady);
    setMessage(`Fixed ${followed + renamed} entries: ${followed} followed to a new slot, ${renamed} renamed.`);
  }

  function onRowKey(event: KeyboardEvent<HTMLDivElement>) {
    const row = (event.target as Element).closest<HTMLElement>('[data-entry]');
    if (!row || (event.target as Element).tagName === 'INPUT') return;
    const at = entries.findIndex((e) => e.id === row.dataset.entry);
    const go = (to: number) => {
      const entry = entries[Math.max(0, Math.min(entries.length - 1, to))];
      if (!entry) return;
      setSelectedId(entry.id);
      focusEntry(entry.id);
    };
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      setSelectedId(entries[at].id);
      setLists.shiftEntries([entries[at].id], event.key === 'ArrowUp' ? -1 : 1);
      focusEntry(entries[at].id);
    } else if (event.key === 'ArrowDown') { event.preventDefault(); go(at + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); go(at - 1); }
    else if (event.key === 'Home') { event.preventDefault(); go(0); }
    else if (event.key === 'End') { event.preventDefault(); go(entries.length - 1); }
    else if (event.key === 'Delete') { event.preventDefault(); remove(); }
    else if (event.key === 'Enter' && connected) { event.preventDefault(); jump.jumpTo(at); }
  }

  const stageProps = { setLists, entries, statuses, presetNames, currentSlot, connected, jump, selectedId };
  const jumpTitle = connected ? 'Switch the pedal to this patch' : OFFLINE;

  if (stage) {
    return <SetListStage {...stageProps} onExit={() => onStageChange(false)} />;
  }

  const dragged = drag ? entries[drag.slot] : null;
  let dropAt: { position: number; after: boolean } | null = null;
  if (drag?.insertBefore != null) {
    dropAt = drag.insertBefore >= entries.length
      ? { position: entries.length - 1, after: true }
      : { position: drag.insertBefore, after: false };
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <SetListToolbar setLists={setLists} onStatus={setMessage} />
      <p className="px-4 font-mono-display text-caption" role="status" aria-live="polite" style={{ color: 'var(--text-secondary)', minHeight: '1.25em' }}>
        {message}
      </p>

      <div className="flex flex-wrap items-center gap-1.5 px-4 py-2 flex-shrink-0">
        <Button size="sm" disabled={!connected || !selected} onClick={() => jump.jumpTo(selectedIndex)} title={jumpTitle}>JUMP</Button>
        <Button size="sm" variant="ghost" disabled={!jump.canStep(-1)} onClick={() => jump.step(-1)} title={connected ? 'Previous patch in the list' : OFFLINE}>◀ PREV</Button>
        <Button size="sm" variant="ghost" disabled={!jump.canStep(1)} onClick={() => jump.step(1)} title={connected ? 'Next patch in the list' : OFFLINE}>NEXT ▶</Button>
        <Button size="sm" variant="ghost" disabled={!selected || selectedIndex === 0} onClick={() => shift(-1)} title="Move this entry up (Alt+Up)">▲ UP</Button>
        <Button size="sm" variant="ghost" disabled={!selected || selectedIndex === entries.length - 1} onClick={() => shift(1)} title="Move this entry down (Alt+Down)">▼ DOWN</Button>
        <Button size="sm" variant="ghost" disabled={!selected} onClick={remove} title="Take this entry out of the list (Delete)">REMOVE</Button>
        {selected && (selectedStatus?.kind === 'changed' || selectedStatus?.kind === 'blank' || selectedStatus?.kind === 'moved') && (
          <Button size="sm" variant="secondary" onClick={() => setLists.acceptName(selected.id, presetNames)} title="Remember the pedal's current name for this entry">
            ACCEPT NAME
          </Button>
        )}
        {selected && selectedStatus?.kind === 'moved' && (
          <Button size="sm" variant="secondary" onClick={() => setLists.follow(selected.id, presetNames)} title="Point this entry at the slot that now holds the patch">
            FOLLOW
          </Button>
        )}
        {fixable && (
          <Button size="sm" variant="secondary" onClick={fixAll} title="Follow moved patches and take the new name of changed ones">FIX ALL</Button>
        )}
        <Button size="sm" variant="ghost" disabled={entries.length === 0} onClick={() => onStageChange(true)} title="Big, readable view for playing live">STAGE</Button>
      </div>
      {!connected && (
        <p className="px-4 font-mono-display text-caption" style={{ color: 'var(--text-muted)' }}>{OFFLINE}</p>
      )}

      <div className="patch-picker sl-entries flex-1 min-h-0 px-2 pb-2">
        <div
          className="pp-list"
          ref={listRef}
          role="listbox"
          aria-label="Set list entries"
          onKeyDown={onRowKey}
        >
          {entries.length === 0 && (
            <p className="pp-empty">
              {setLists.activeList
                ? 'This list is empty. Select patches on the PATCHES tab and press ADD TO SET LIST.'
                : 'No set lists yet. Press NEW, or select patches on the PATCHES tab and press ADD TO SET LIST.'}
            </p>
          )}
          {entries.map((entry, position) => {
            const classes = ['pp-row'];
            if (entry.id === selectedId) classes.push('selected');
            if (position === jump.position) classes.push('current');
            if (dragged && position === drag?.slot) classes.push('dragging');
            if (dropAt?.position === position) classes.push(dropAt.after ? 'drop-after' : 'drop-before');
            return (
              <div
                key={entry.id}
                role="option"
                tabIndex={entry.id === selectedId || (selectedId === null && position === 0) ? 0 : -1}
                aria-selected={entry.id === selectedId}
                className={classes.join(' ')}
                data-slot={position}
                data-entry={entry.id}
                onPointerDown={(event) => startDrag(event, position)}
                onClick={() => { if (!consumeClick()) setSelectedId(entry.id); }}
                onDoubleClick={() => { if (connected) jump.jumpTo(position); }}
              >
                <span className="pp-grip" aria-hidden="true">⠿</span>
                <span className="sl-pos">{position + 1}</span>
                <span className="pp-name">{entry.name || presetNames[entry.slot] || '-'}</span>
                <EntryStatusChip status={statuses[position]} remembered={entry.name} />
                <span className="pp-badge">{SysExCodec.slotToLabel(entry.slot)}</span>
                {position === jump.position && <span className="pp-now">NOW</span>}
              </div>
            );
          })}
        </div>
      </div>
      {drag && dragged && createPortal(
        <div className="pp-ghost" style={{ left: drag.x + 14, top: drag.y + 10 }}>
          {dragged.name || SysExCodec.slotToLabel(dragged.slot)}
        </div>,
        document.body,
      )}
    </div>
  );
}
