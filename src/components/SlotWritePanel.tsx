import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { SysExCodec } from '@/core/SysExCodec';
import type { RejectedFile } from '@/core/patchBackup';

/** What the panel lists: each slot and the name of the patch going there. */
export interface ListedWrites {
  writes: { slot: number; preset: { patchName: string } }[];
  rejected: RejectedFile[];
}

interface SlotWritePanelProps {
  title: string;
  plan: ListedWrites;
  presetNames: (string | null)[];
  /** False while the pedal is away or busy. */
  canWrite: boolean;
  onConfirm: (backup: boolean) => void;
  onCancel: () => void;
  /** Shown under the list. */
  note?: string;
}

/**
 * Shows what a restore, import or erase is about to do, slot by slot, and asks.
 * Inline in the patch manager for the same reason as its overwrite prompt: a
 * nested Dialog would double-bind Escape.
 */
export function SlotWritePanel({
  title,
  plan,
  presetNames,
  canWrite,
  onConfirm,
  onCancel,
  note,
}: SlotWritePanelProps) {
  const [backup, setBackup] = useState(true);
  const { writes, rejected } = plan;
  const count = writes.length === 1 ? '1 PATCH' : `${writes.length} PATCHES`;

  return (
    <div
      role="alertdialog"
      aria-label={title}
      className="px-4 py-3 flex-shrink-0 font-mono-display text-caption space-y-2"
      style={{
        borderTop: '1px solid var(--accent-red, #c05050)',
        background: 'rgba(192,80,80,0.06)',
        color: 'var(--text-primary)',
      }}
    >
      <p className="text-sm">{title}</p>

      {rejected.length > 0 && (
        <div style={{ color: 'var(--accent-red, #c05050)' }}>
          <p>{writes.length > 0 ? 'These files will be left out:' : 'Nothing can be written:'}</p>
          <ul className="max-h-24 overflow-y-auto">
            {rejected.map((file, i) => (
              <li key={i}>{file.name}: {file.reason}</li>
            ))}
          </ul>
        </div>
      )}

      {writes.length > 0 && (
        <>
          <ul className="max-h-40 overflow-y-auto" aria-label="Patches to write">
            {writes.map(({ slot, preset }) => (
              <li key={slot} className="flex gap-2">
                <span className="w-8 flex-shrink-0" style={{ color: 'var(--text-muted)' }}>
                  {SysExCodec.slotToLabel(slot)}
                </span>
                <span className="truncate">← {preset.patchName || '-'}</span>
                <span className="truncate ml-auto" style={{ color: 'var(--text-muted)' }}>
                  now: {presetNames[slot] ?? '-'}
                </span>
              </li>
            ))}
          </ul>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={backup}
              onChange={(event) => setBackup(event.target.checked)}
            />
            <span>Download a backup of these slots first</span>
          </label>
          {note && <p style={{ color: 'var(--text-muted)' }}>{note}</p>}
          <p style={{ color: 'var(--text-muted)' }}>
            Edits you haven’t saved on the current patch will be lost.
          </p>
        </>
      )}

      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {writes.length > 0 ? 'Cancel' : 'Close'}
        </Button>
        {writes.length > 0 && (
          <Button
            size="sm"
            variant="danger"
            disabled={!canWrite}
            onClick={() => onConfirm(backup)}
          >
            WRITE {count}
          </Button>
        )}
      </div>
    </div>
  );
}
