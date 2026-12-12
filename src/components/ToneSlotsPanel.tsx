import { useCallback, useEffect, useRef, useState } from 'react';
import { sanitizeIrName, USER_IR_NAME_MAX, USER_IR_SLOTS } from '@/core/userIr';
import { SNAPTONE_SLOTS, snapToneBank, type ToneKind, type ToneSlot } from '@/core/toneSlots';
import type { ToneRenameResult, UserIrSlotInfo } from '@/core/userIrDevice';

export interface ToneSlotsPanelProps {
  onReadUserIrSlots: () => Promise<UserIrSlotInfo[]>;
  onReadSnapToneSlots: () => Promise<ToneSlot[]>;
  onRenameToneSlot: (kind: ToneKind, slot: number, name: string) => Promise<ToneRenameResult>;
  /** A patch transfer is running: renaming waits until it has finished. */
  writing: boolean;
}

const BUTTON = `font-mono-display text-caption min-h-10 px-2 rounded border border-border-active
  hover:border-accent hover:text-accent disabled:opacity-40`;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const kindLabel = (kind: ToneKind) => (kind === 'ir' ? 'User IR' : 'SnapTone');

/**
 * The pedal's 20 User IR slots and 10 SnapTone slots as two lists. A filled slot
 * can be renamed in place; only the name is sent. Reads both lists when mounted
 * (the sheet mounts it when the section is opened).
 */
export function ToneSlotsPanel({
  onReadUserIrSlots, onReadSnapToneSlots, onRenameToneSlot, writing,
}: ToneSlotsPanelProps) {
  const [irSlots, setIrSlots] = useState<ToneSlot[] | null>(null);
  const [snapSlots, setSnapSlots] = useState<ToneSlot[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [irError, setIrError] = useState<string | null>(null);
  const [snapError, setSnapError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ kind: ToneKind; slot: number } | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setIrError(null);
    setSnapError(null);
    try {
      const infos = await onReadUserIrSlots();
      if (alive.current) setIrSlots(infos.map((i) => ({ slot: i.slot, name: i.name, filled: !i.empty })));
    } catch (err) {
      if (alive.current) setIrError(errorText(err));
    }
    try {
      const slots = await onReadSnapToneSlots();
      if (alive.current) setSnapSlots(slots);
    } catch (err) {
      if (alive.current) setSnapError(errorText(err));
    }
    if (alive.current) setLoading(false);
  }, [onReadUserIrSlots, onReadSnapToneSlots]);

  useEffect(() => { void load(); }, [load]);

  const locked = busy || writing || loading;

  function startEdit(kind: ToneKind, slot: ToneSlot) {
    setEditing({ kind, slot: slot.slot });
    setDraft(slot.name);
    setMessage(null);
  }

  function cancelEdit() {
    setEditing(null);
    setDraft('');
  }

  async function save() {
    if (!editing || locked) return;
    const { kind, slot } = editing;
    const clean = sanitizeIrName(draft);
    if (!clean) {
      setMessage({ text: 'Type a name first: plain letters and numbers, up to 15 characters.', ok: false });
      return;
    }
    setBusy(true);
    setMessage(null);
    let result: ToneRenameResult;
    try {
      result = await onRenameToneSlot(kind, slot, clean);
    } catch (err) {
      result = { status: 'failed', message: `Renaming failed (${errorText(err)}).`, nameNow: null, nameBefore: null, sumChanged: null };
    }
    if (!alive.current) return;
    const shown = result.nameNow ?? (result.status === 'done-unchecked' ? clean : null);
    if (shown !== null) {
      const patch = (list: ToneSlot[] | null) => list && list.map((s) => (s.slot === slot ? { ...s, name: shown } : s));
      if (kind === 'ir') setIrSlots(patch);
      else setSnapSlots(patch);
    }
    setMessage({ text: result.message, ok: result.status === 'done' });
    if (result.status !== 'failed') cancelEdit();
    setBusy(false);
  }

  function renderRow(kind: ToneKind, slot: ToneSlot) {
    const isEditing = editing?.kind === kind && editing.slot === slot.slot;
    const number = String(slot.slot + 1).padStart(2, '0');
    const label = `${kindLabel(kind)} ${kind === 'snaptone' ? `${snapToneBank(slot.slot)} ${(slot.slot % 5) + 1}` : number}`;
    if (isEditing) {
      return (
        <li key={slot.slot} className="flex flex-wrap items-center gap-2 py-1 min-w-0">
          <span style={{ color: 'var(--text-muted)' }}>{number}</span>
          <input
            type="text"
            value={draft}
            maxLength={USER_IR_NAME_MAX}
            autoFocus
            aria-label={`New name for ${label}`}
            disabled={locked}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); void save(); }
              else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelEdit(); }
            }}
            className="font-mono-display text-caption min-h-10 px-2 rounded border border-border-active flex-1 min-w-0"
            style={{ background: 'var(--bg-input)', color: 'var(--text-primary)' }}
          />
          <button
            type="button" className={BUTTON} disabled={locked}
            aria-label={`Save name for ${label}`} onClick={() => void save()}
            style={{ color: 'var(--text-secondary)' }}
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
          <button
            type="button" className={BUTTON} disabled={busy}
            aria-label={`Cancel renaming ${label}`} onClick={cancelEdit}
            style={{ color: 'var(--text-secondary)' }}
          >
            Cancel
          </button>
        </li>
      );
    }
    return (
      <li
        key={slot.slot}
        className="flex items-center gap-2 py-0.5 min-w-0"
        style={{ opacity: slot.filled ? 1 : 0.6 }}
      >
        <span style={{ color: 'var(--text-muted)' }}>{number}</span>
        <span className="truncate flex-1 min-w-0">{slot.name || '—'}</span>
        {slot.filled ? (
          <button
            type="button" className={BUTTON} disabled={locked}
            aria-label={`Rename ${label}, now called ${slot.name}`}
            title={writing ? 'Wait for the patch transfer to finish' : 'Change the name only; the sound stays as it is'}
            onClick={() => startEdit(kind, slot)}
            style={{ color: 'var(--text-secondary)' }}
          >
            Rename
          </button>
        ) : (
          <span
            className="px-1.5 rounded border border-border-active"
            style={{ color: 'var(--text-muted)', fontSize: '0.85em' }}
          >
            empty
          </span>
        )}
      </li>
    );
  }

  const listClass = 'mt-1 font-mono-display text-caption';
  const status = (error: string | null, slots: ToneSlot[] | null, what: string) => {
    if (error) return <p role="alert" className="text-caption" style={{ color: 'var(--accent-red)' }}>Could not read the {what}: {error}</p>;
    if (!slots && loading) return <p className="text-caption" style={{ color: 'var(--text-muted)' }}>Reading…</p>;
    return null;
  };
  const snapAmp = snapSlots?.filter((s) => snapToneBank(s.slot) === 'AMP') ?? [];
  const snapDst = snapSlots?.filter((s) => snapToneBank(s.slot) === 'DST') ?? [];

  return (
    <div className="mt-2" style={{ color: 'var(--text-secondary)' }}>
      <div className="flex items-center gap-2">
        <button
          type="button" className={BUTTON} disabled={loading || busy}
          onClick={() => void load()} aria-label="Refresh the User IR and SnapTone lists"
          style={{ color: 'var(--text-secondary)' }}
        >
          Refresh
        </button>
        {loading && <span className="font-mono-display text-caption" style={{ color: 'var(--text-muted)' }}>Reading…</span>}
      </div>

      <section aria-label="User IRs" className="mt-2">
        <h3 className="font-mono-display text-caption" style={{ color: 'var(--text-muted)' }}>
          User IRs ({USER_IR_SLOTS})
        </h3>
        {status(irError, irSlots, 'User IR names')}
        {irSlots && (
          <ol aria-label="User IR slots" className={`${listClass}`}>
            {irSlots.map((s) => renderRow('ir', s))}
          </ol>
        )}
      </section>

      <section aria-label="SnapTones" className="mt-3">
        <h3 className="font-mono-display text-caption" style={{ color: 'var(--text-muted)' }}>
          SnapTones ({SNAPTONE_SLOTS})
        </h3>
        {status(snapError, snapSlots, 'SnapTone names')}
        {snapSlots && (
          <>
            <p className="font-mono-display text-caption mt-1" style={{ color: 'var(--text-muted)' }}>AMP 1-5</p>
            <ol aria-label="SnapTone AMP slots" className={listClass}>
              {snapAmp.map((s) => renderRow('snaptone', s))}
            </ol>
            <p className="font-mono-display text-caption mt-1" style={{ color: 'var(--text-muted)' }}>DST 1-5</p>
            <ol aria-label="SnapTone DST slots" className={listClass}>
              {snapDst.map((s) => renderRow('snaptone', s))}
            </ol>
          </>
        )}
      </section>

      <p
        role="status" aria-live="polite"
        className="font-mono-display text-caption mt-2"
        style={{ color: message && !message.ok ? 'var(--accent-red)' : 'var(--text-secondary)', minHeight: '1.25em' }}
      >
        {message?.text ?? ''}
      </p>
    </div>
  );
}
