import type { EntryStatus } from '@/core/setList';
import { statusWords } from './entryStatusWords';

/** A small warning chip; `big` is the stage-sized one. */
export function EntryStatusChip({ status, remembered, big = false }: {
  status: EntryStatus;
  remembered: string;
  big?: boolean;
}) {
  const words = statusWords(status, remembered);
  if (!words) return null;
  return (
    <span className={big ? 'sl-chip big' : 'sl-chip'} title={words.title}>
      {words.text}
    </span>
  );
}
