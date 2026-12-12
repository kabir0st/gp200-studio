import { SysExCodec } from '@/core/SysExCodec';
import type { EntryStatus } from '@/core/setList';

/** The words for an entry whose patch is not what was remembered; null when nothing to say. */
export function statusWords(status: EntryStatus, remembered: string): { text: string; title: string } | null {
  switch (status.kind) {
    case 'changed':
      return { text: `now: ${status.now}`, title: `This slot now holds “${status.now}”, not “${remembered}”.` };
    case 'moved':
      return {
        text: `now in ${SysExCodec.slotToLabel(status.to)}`,
        title: `“${remembered}” is now in ${SysExCodec.slotToLabel(status.to)}. FOLLOW points this entry there.`,
      };
    case 'blank':
      return { text: 'erased', title: `This slot is blank now (it held “${remembered}”).` };
    default:
      return null;
  }
}
