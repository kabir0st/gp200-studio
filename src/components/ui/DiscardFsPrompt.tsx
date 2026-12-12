import { Button } from '@/components/ui/Button';

/** Inline "discard your footswitch changes?" question, same pattern as the
 *  Patches sheet's pending-order question. Focus starts on the safe choice. */
export function DiscardFsPrompt({
  onKeep,
  onDiscard,
}: {
  onKeep: () => void;
  onDiscard: () => void;
}) {
  return (
    <div
      role="alertdialog"
      aria-label="Discard your footswitch changes?"
      className="px-4 py-3 mt-3"
      style={{
        border: '1px solid var(--accent-red, #c05050)',
        background: 'rgba(192,80,80,0.06)',
      }}
    >
      <p className="font-mono-display text-sm mb-2" style={{ color: 'var(--text-primary)' }}>
        Discard your footswitch changes?
      </p>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" autoFocus onClick={onKeep}>
          Keep editing
        </Button>
        <Button size="sm" variant="danger" onClick={onDiscard}>
          Discard
        </Button>
      </div>
    </div>
  );
}
