import { useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { exportToFile } from '@/lib/setListDownload';
import { MAX_IMPORT_BYTES } from '@/core/setListFile';
import { LIMITS } from '@/core/setList';
import type { SetListsApi } from '@/hooks/useSetLists';

const FIELD = 'font-mono-display text-sm rounded px-2 border border-border-active min-h-10 sm:min-h-8';
const FIELD_STYLE = { background: 'var(--bg-input)', color: 'var(--text-primary)' };
const RED_BOX = {
  borderTop: '1px solid var(--accent-red, #c05050)',
  background: 'rgba(192,80,80,0.06)',
};

function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('The file could not be read.'));
    reader.readAsText(file);
  });
}

interface SetListToolbarProps {
  setLists: SetListsApi;
  onStatus: (message: string) => void;
}

/** Picking, creating, renaming, deleting, exporting and importing set lists, and the storage warnings. */
export function SetListToolbar({ setLists, onStatus }: SetListToolbarProps) {
  const { data, activeList, problem, saveError } = setLists;
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const full = data.lists.length >= LIMITS.lists;

  function commitRename() {
    if (activeList) setLists.renameList(activeList.id, name);
    setRenaming(false);
  }

  async function handleImport(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      onStatus('That file is too big to be a set list file.');
      return;
    }
    try {
      onStatus(setLists.importText(await readText(file)).message);
    } catch (error) {
      onStatus(error instanceof Error ? error.message : 'The file could not be read.');
    }
  }

  return (
    <div className="flex-shrink-0">
      {problem && (
        <div role="alert" className="px-4 py-2 font-mono-display text-caption" style={{ ...RED_BOX, color: 'var(--accent-red, #c05050)' }}>
          {problem.message}
        </div>
      )}
      {saveError && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 px-4 py-2 font-mono-display text-caption"
          style={{ ...RED_BOX, color: 'var(--accent-red, #c05050)' }}
        >
          <span className="flex-1 min-w-0">
            Not saved: {saveError} Your changes stay until you close this tab. EXPORT keeps a copy.
          </span>
          <Button size="sm" variant="danger" onClick={() => exportToFile(setLists)}>EXPORT</Button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5 px-4 py-2">
        {renaming && activeList ? (
          <>
            <input
              aria-label="List name"
              className={`${FIELD} flex-1 min-w-[12rem]`}
              style={FIELD_STYLE}
              value={name}
              maxLength={LIMITS.listName}
              autoFocus
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') { e.stopPropagation(); setRenaming(false); }
              }}
            />
            <Button size="sm" onClick={commitRename}>OK</Button>
            <Button size="sm" variant="ghost" onClick={() => setRenaming(false)}>CANCEL</Button>
          </>
        ) : (
          <>
            <select
              aria-label="Set list"
              className={`${FIELD} flex-1 min-w-[12rem]`}
              style={FIELD_STYLE}
              value={activeList?.id ?? ''}
              disabled={data.lists.length === 0}
              onChange={(e) => setLists.setActive(e.target.value)}
            >
              {data.lists.length === 0 && <option value="">No set lists yet</option>}
              {data.lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
            <Button size="sm" disabled={full} onClick={() => setLists.createList()} title={full ? 'The limit of 50 lists is reached' : 'Start a new, empty set list'}>
              NEW
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!activeList}
              onClick={() => { setName(activeList?.name ?? ''); setRenaming(true); setConfirmDelete(false); }}
              title="Rename this set list"
            >
              RENAME LIST
            </Button>
            <Button size="sm" variant="ghost" disabled={!activeList || full} onClick={() => activeList && setLists.duplicateList(activeList.id)} title="Make a copy of this set list">
              DUPLICATE
            </Button>
            <Button size="sm" variant="ghost" disabled={!activeList} onClick={() => setConfirmDelete(true)} title="Delete this set list">
              DELETE
            </Button>
          </>
        )}
      </div>

      {confirmDelete && activeList && (
        <div role="alertdialog" aria-label="Delete set list?" className="px-4 py-3" style={RED_BOX}>
          <p className="font-mono-display text-sm mb-2" style={{ color: 'var(--text-primary)' }}>
            Delete “{activeList.name}” ({activeList.entries.length} entries)? UNDO brings it back.
          </p>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" autoFocus onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button
              size="sm"
              variant="danger"
              onClick={() => { setLists.deleteList(activeList.id); setConfirmDelete(false); }}
            >
              Delete
            </Button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5 px-4 pb-2">
        <Button size="sm" variant="ghost" disabled={!setLists.canUndo} onClick={setLists.undo} title="Undo the last change to the lists or favourites">
          UNDO
        </Button>
        <Button size="sm" variant="ghost" onClick={() => exportToFile(setLists)} title="Download every set list and the favourites as a .json file">
          EXPORT
        </Button>
        <Button size="sm" variant="ghost" onClick={() => fileRef.current?.click()} title="Add the lists in a .json file exported earlier">
          IMPORT
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          aria-label="Import set lists file"
          tabIndex={-1}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            void handleImport(file);
          }}
        />
        <span className="font-mono-display text-caption" style={{ color: 'var(--text-muted)' }}>
          Saved in this browser only
        </span>
      </div>
    </div>
  );
}
