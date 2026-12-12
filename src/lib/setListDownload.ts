import { downloadBlob } from '@/lib/download';
import type { SetListsApi } from '@/hooks/useSetLists';

/** Save every set list and the favourites to a .json file the player can keep. */
export function exportToFile(setLists: Pick<SetListsApi, 'exportAll'>) {
  const { filename, text } = setLists.exportAll();
  downloadBlob(text, filename, 'application/json');
}
