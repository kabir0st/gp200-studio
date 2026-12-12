import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PatchManagerSheet, type HostProps } from '../support/sheetHost';
import { sheetProps } from '../support/sheetProps';
import { SysExCodec } from '@/core/SysExCodec';
import { STORAGE_KEY } from '@/core/setListStore';
import type { SetListsApi } from '@/hooks/useSetLists';

const download = vi.hoisted(() => vi.fn());
vi.mock('@/lib/download', () => ({ downloadBlob: download }));

const label = (slot: number) => SysExCodec.slotToLabel(slot);
const baseNames = (): (string | null)[] => Array.from({ length: 256 }, (_u, slot) => `Patch ${slot}`);

let api: SetListsApi;
function renderSheet(overrides: Partial<HostProps> = {}) {
  const props = sheetProps({
    presetNames: baseNames(),
    onActivate: vi.fn().mockResolvedValue(undefined),
    onSetLists: (a) => { api = a; },
    ...overrides,
  });
  const utils = render(<PatchManagerSheet {...props} />);
  const again = (more: Partial<HostProps>) => utils.rerender(<PatchManagerSheet {...props} {...more} />);
  return { props, again, ...utils };
}

/** Make a list holding these slots, as if added earlier, then open the SET LISTS tab. */
function withList(slots: number[], names = baseNames(), listName = 'Gig') {
  act(() => {
    api.createList(listName);
  });
  act(() => {
    api.addToActive(slots, names);
  });
  fireEvent.click(screen.getByRole('tab', { name: 'SET LISTS' }));
}

const flush = () => act(async () => { await Promise.resolve(); });
const entry = (position: number) => document.querySelector<HTMLElement>(`.pp-row[role="option"][data-slot="${position}"]`)!;
const entryNames = () => [...document.querySelectorAll('.pp-row[role="option"] .pp-name')].map((n) => n.textContent);
const button = (name: string | RegExp) => screen.getByRole('button', { name });

const ROW = 40;
beforeEach(() => {
  localStorage.clear();
  download.mockReset();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const slot = this.dataset?.slot;
    const top = slot === undefined ? 0 : Number(slot) * ROW;
    const height = slot === undefined ? 0 : ROW;
    return { top, bottom: top + height, left: 0, right: 300, width: 300, height, x: 0, y: top, toJSON() {} } as DOMRect;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('sheet tabs', () => {
  it('has PATCHES and SET LISTS tabs that arrow keys move between', () => {
    renderSheet();
    const tabs = screen.getByRole('tablist');
    expect(within(tabs).getAllByRole('tab').map((t) => t.textContent)).toEqual(['PATCHES', 'SET LISTS']);
    expect(screen.getByRole('tab', { name: 'PATCHES' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'PATCHES' }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'SET LISTS' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('listbox', { name: 'Set list entries' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'ACTIVATE' })).toBeNull();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'SET LISTS' }), { key: 'ArrowLeft' });
    expect(screen.getByRole('button', { name: 'ACTIVATE' })).toBeTruthy();
  });

  it('keeps the patch selection while the other tab is open', () => {
    renderSheet();
    fireEvent.click(screen.getByText('Patch 4'));
    fireEvent.click(screen.getByRole('tab', { name: 'SET LISTS' }));
    fireEvent.click(screen.getByRole('tab', { name: 'PATCHES' }));
    expect(document.querySelector('.pp-row[data-slot="4"]')!.getAttribute('aria-selected')).toBe('true');
  });
});

describe('adding patches', () => {
  it('adds the selection to the active list, making "Set list 1" when there is none', () => {
    renderSheet();
    fireEvent.click(screen.getByText('Patch 3'));
    fireEvent.click(screen.getByText('Patch 5'), { ctrlKey: true });
    fireEvent.click(button('ADD TO SET LIST'));
    expect(screen.getByText(/Made “Set list 1” and added 2 patches/)).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'SET LISTS' }));
    expect(entryNames()).toEqual(['Patch 3', 'Patch 5']);
    expect((screen.getByLabelText('Set list') as HTMLSelectElement).value).toBe(api.data.lists[0].id);
  });

  it('adds to the list that exists, and may add the same patch twice', () => {
    renderSheet();
    act(() => { api.createList('Gig'); });
    fireEvent.click(screen.getByText('Patch 3'));
    fireEvent.click(button('ADD TO SET LIST'));
    fireEvent.click(button('ADD TO SET LIST'));
    expect(screen.getByText(/Added 1 patch to “Gig”/)).toBeTruthy();
    expect(api.activeList?.entries.map((e) => e.slot)).toEqual([3, 3]);
  });

  it('stars the selection with FAVOURITE and unstars it again', () => {
    renderSheet();
    fireEvent.click(screen.getByText('Patch 7'));
    fireEvent.click(button(/FAVOURITE$/));
    expect(api.data.favourites.map((f) => f.slot)).toEqual([7]);
    expect(button(/FAVOURITE$/).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button(/FAVOURITE$/));
    expect(api.data.favourites).toEqual([]);
  });

  it('stars a row from its star and keeps the favourite after a reload', () => {
    renderSheet();
    const line = document.querySelector('.pp-row[data-slot="2"]')!.closest('.pp-line') as HTMLElement;
    fireEvent.click(within(line).getByRole('button', { name: 'Favourite' }));
    expect(within(line).getByRole('button', { name: 'Remove favourite' })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).favourites).toEqual([{ slot: 2, name: 'Patch 2' }]);
  });
});

describe('arranging', () => {
  it('moves the selected entry with UP and DOWN', () => {
    renderSheet();
    withList([1, 2, 3]);
    fireEvent.click(entry(1));
    fireEvent.click(button('▲ UP'));
    expect(entryNames()).toEqual(['Patch 2', 'Patch 1', 'Patch 3']);
    fireEvent.click(button('▼ DOWN'));
    fireEvent.click(button('▼ DOWN'));
    expect(entryNames()).toEqual(['Patch 1', 'Patch 3', 'Patch 2']);
    expect((button('▼ DOWN') as HTMLButtonElement).disabled).toBe(true);
  });

  it('moves with Alt+Arrow and removes with Delete from the keyboard', () => {
    renderSheet();
    withList([1, 2, 3]);
    fireEvent.click(entry(2));
    fireEvent.keyDown(entry(2), { key: 'ArrowUp', altKey: true });
    expect(entryNames()).toEqual(['Patch 1', 'Patch 3', 'Patch 2']);
    fireEvent.keyDown(entry(1), { key: 'Delete' });
    expect(entryNames()).toEqual(['Patch 1', 'Patch 2']);
  });

  it('plain arrows move the selection', () => {
    renderSheet();
    withList([1, 2, 3]);
    fireEvent.click(entry(0));
    fireEvent.keyDown(entry(0), { key: 'ArrowDown' });
    expect(entry(1).getAttribute('aria-selected')).toBe('true');
  });

  const dragTo = (from: number, y: number, pointerType = 'mouse', source: Element = entry(from)) => {
    const at = (clientY: number) => ({ button: 0, pointerId: 1, pointerType, clientX: 50, clientY });
    fireEvent.pointerDown(source, at(from * ROW + 20));
    fireEvent.pointerMove(source, at(from * ROW + 40));
    fireEvent.pointerMove(source, at(y));
    fireEvent.pointerUp(source, at(y));
  };

  it('reorders by dragging a row', () => {
    renderSheet();
    withList([1, 2, 3, 4]);
    dragTo(0, 3 * ROW + 5); // dropped before the fourth entry
    expect(entryNames()).toEqual(['Patch 2', 'Patch 3', 'Patch 1', 'Patch 4']);
  });

  it('lets a finger drag only from the grip', () => {
    renderSheet();
    withList([1, 2, 3]);
    dragTo(0, 2 * ROW + 5, 'touch');
    expect(entryNames()).toEqual(['Patch 1', 'Patch 2', 'Patch 3']);
    dragTo(0, 2 * ROW + 5, 'touch', entry(0).querySelector('.pp-grip')!);
    expect(entryNames()).toEqual(['Patch 2', 'Patch 1', 'Patch 3']);
  });

  it('removes an entry and brings it back with UNDO', () => {
    renderSheet();
    withList([1, 2, 3]);
    fireEvent.click(entry(1));
    fireEvent.click(button('REMOVE'));
    expect(entryNames()).toEqual(['Patch 1', 'Patch 3']);
    fireEvent.click(button('UNDO'));
    expect(entryNames()).toEqual(['Patch 1', 'Patch 2', 'Patch 3']);
  });
});

describe('list management', () => {
  it('creates, renames, duplicates and deletes with a confirmation', () => {
    renderSheet();
    fireEvent.click(screen.getByRole('tab', { name: 'SET LISTS' }));
    expect(screen.getByText(/No set lists yet\. Press NEW/)).toBeTruthy();
    fireEvent.click(button('NEW'));
    fireEvent.click(button('RENAME LIST'));
    fireEvent.change(screen.getByLabelText('List name'), { target: { value: 'Friday' } });
    fireEvent.keyDown(screen.getByLabelText('List name'), { key: 'Enter' });
    expect(api.activeList?.name).toBe('Friday');
    fireEvent.click(button('DUPLICATE'));
    expect(api.data.lists.map((l) => l.name)).toEqual(['Friday', 'Friday copy']);
    fireEvent.click(button('DELETE'));
    expect(screen.getByRole('alertdialog', { name: 'Delete set list?' })).toBeTruthy();
    fireEvent.click(button('Cancel'));
    expect(api.data.lists).toHaveLength(2);
    fireEvent.click(button('DELETE'));
    fireEvent.click(button('Delete'));
    expect(api.data.lists.map((l) => l.name)).toEqual(['Friday']);
    fireEvent.click(button('UNDO'));
    expect(api.data.lists).toHaveLength(2);
  });

  it('says it is saved in this browser only', () => {
    renderSheet();
    fireEvent.click(screen.getByRole('tab', { name: 'SET LISTS' }));
    expect(screen.getByText('Saved in this browser only')).toBeTruthy();
  });
});

describe('statuses', () => {
  /** A list of slots 10, 11, 12, 13 remembered under the current names. */
  function remembered(connected = true, namesLoadProgress = 256) {
    const view = renderSheet({ connected, namesLoadProgress });
    withList([10, 11, 12, 13]);
    return view;
  }
  const chips = () => [...document.querySelectorAll('.sl-chip')].map((c) => c.textContent);

  it('shows nothing when every name still matches', () => {
    remembered();
    expect(chips()).toEqual([]);
  });

  it('flags changed, moved and erased patches', () => {
    const { again } = remembered();
    const names = baseNames();
    names[10] = 'Something else';
    names[11] = 'INIT';
    names[40] = 'Patch 12'; // 12 moved to slot 40
    names[12] = 'Other';
    again({ presetNames: names });
    expect(chips()).toEqual(['now: Something else', 'erased', `now in ${label(40)}`]);
  });

  it('never warns without a pedal or while the names are still loading', () => {
    const { again } = remembered(false, 0);
    const names = baseNames();
    names[10] = 'Changed';
    again({ presetNames: names });
    expect(chips()).toEqual([]);
  });

  it('accepts a new name for one entry and follows a moved one', () => {
    const { again } = remembered();
    const names = baseNames();
    names[10] = 'Fresh';
    names[40] = 'Patch 12';
    names[12] = 'Other';
    again({ presetNames: names });
    fireEvent.click(entry(0));
    fireEvent.click(button('ACCEPT NAME'));
    expect(api.activeList?.entries[0].name).toBe('Fresh');
    fireEvent.click(entry(2));
    fireEvent.click(button('FOLLOW'));
    expect(api.activeList?.entries[2].slot).toBe(40);
  });

  it('fixes everything with FIX ALL and says what it did', () => {
    const { again } = remembered();
    const names = baseNames();
    names[10] = 'Fresh';
    names[40] = 'Patch 12';
    names[12] = 'Other';
    again({ presetNames: names });
    fireEvent.click(button('FIX ALL'));
    expect(api.activeList?.entries.map((e) => [e.slot, e.name])).toEqual([[10, 'Fresh'], [11, 'Patch 11'], [40, 'Patch 12'], [13, 'Patch 13']]);
    expect(screen.getByText(/Fixed 2 entries: 1 followed/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'FIX ALL' })).toBeNull();
  });
});

describe('jumping', () => {
  const deferred = () => {
    let done!: () => void;
    const promise = new Promise<void>((resolve) => { done = resolve; });
    return { promise, done };
  };

  it('JUMP switches the pedal to the selected entry; so does a double click', async () => {
    const { props } = renderSheet();
    withList([5, 6, 7]);
    fireEvent.click(entry(1));
    fireEvent.click(button('JUMP'));
    expect(props.onActivate).toHaveBeenLastCalledWith(6);
    await flush();
    fireEvent.doubleClick(entry(2));
    expect(props.onActivate).toHaveBeenLastCalledWith(7);
  });

  it('steps with NEXT and PREV from the patch the pedal is on, and stops at the ends', async () => {
    const { props, again } = renderSheet({ currentSlot: 6 });
    withList([5, 6, 7]);
    fireEvent.click(button(/NEXT/));
    expect(props.onActivate).toHaveBeenLastCalledWith(7);
    await flush();
    again({ currentSlot: 7 });
    expect((button(/NEXT/) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button(/PREV/));
    expect(props.onActivate).toHaveBeenLastCalledWith(6);
  });

  it('follows a patch change made on the pedal', () => {
    const { again } = renderSheet({ currentSlot: 5 });
    withList([5, 6, 7]);
    expect(entry(0).textContent).toContain('NOW');
    again({ currentSlot: 7 });
    expect(entry(2).textContent).toContain('NOW');
    expect(entry(0).textContent).not.toContain('NOW');
  });

  it('runs jumps one at a time and keeps only the newest while one is under way', async () => {
    const first = deferred();
    const onActivate = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
    renderSheet({ onActivate });
    withList([5, 6, 7, 8]);
    fireEvent.doubleClick(entry(0));
    fireEvent.doubleClick(entry(1));
    fireEvent.doubleClick(entry(2));
    fireEvent.doubleClick(entry(3));
    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(onActivate).toHaveBeenLastCalledWith(5);
    await act(async () => { first.done(); });
    await waitFor(() => expect(onActivate).toHaveBeenCalledTimes(2));
    expect(onActivate).toHaveBeenLastCalledWith(8);
  });

  it('is disabled with a visible reason when no pedal is connected, but editing works', () => {
    renderSheet({ connected: false, currentSlot: null });
    withList([5, 6, 7]);
    fireEvent.click(entry(1));
    expect((button('JUMP') as HTMLButtonElement).disabled).toBe(true);
    expect((button(/PREV/) as HTMLButtonElement).disabled).toBe(true);
    expect((button(/NEXT/) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Connect the GP-200 to jump/)).toBeTruthy();
    fireEvent.click(button('▲ UP'));
    expect(entryNames()).toEqual(['Patch 6', 'Patch 5', 'Patch 7']);
  });
});

describe('stage', () => {
  const enterStage = (overrides: Partial<HostProps> = {}) => {
    const view = renderSheet(overrides);
    withList([5, 6, 7], baseNames());
    fireEvent.click(button('STAGE'));
    return view;
  };

  it('widens the sheet and shows the patch, its place in the list and big buttons', () => {
    enterStage({ currentSlot: 6 });
    expect(screen.getByRole('dialog').className).toContain('max-w-none');
    expect(document.querySelector('.sl-stage-name')!.textContent).toBe('Patch 6');
    expect(screen.getByText('2 of 3')).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
    fireEvent.click(button('EXIT STAGE'));
    expect(screen.getByRole('dialog').className).toContain('max-w-2xl');
  });

  it('turns pages with the arrow and page keys, not while typing', async () => {
    const { props, again } = enterStage({ currentSlot: 6 });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(props.onActivate).toHaveBeenLastCalledWith(7);
    await flush();
    again({ currentSlot: 7 });
    fireEvent.keyDown(window, { key: 'PageUp' });
    expect(props.onActivate).toHaveBeenLastCalledWith(6);
    const field = document.createElement('input');
    document.body.appendChild(field);
    const before = (props.onActivate as ReturnType<typeof vi.fn>).mock.calls.length;
    fireEvent.keyDown(field, { key: 'ArrowRight' });
    expect((props.onActivate as ReturnType<typeof vi.fn>).mock.calls.length).toBe(before);
    field.remove();
  });

  it('jumps when a big row is tapped', () => {
    const { props } = enterStage();
    fireEvent.click(within(screen.getByRole('group', { name: 'Set list' })).getByText('Patch 7'));
    expect(props.onActivate).toHaveBeenLastCalledWith(7);
  });

  it('Escape leaves stage first and only the next one closes the sheet', () => {
    const { props } = enterStage({ onClose: vi.fn() });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(props.onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'EXIT STAGE' })).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('still shows a changed patch as a warning without blocking the jump', () => {
    const { props, again } = enterStage({ currentSlot: 6 });
    const names = baseNames();
    names[6] = 'Not that';
    again({ presetNames: names });
    expect(document.querySelector('.sl-chip.big')!.textContent).toBe('now: Not that');
    fireEvent.click(button(/NEXT/));
    expect(props.onActivate).toHaveBeenLastCalledWith(7);
  });
});

describe('saving, loading, import and export', () => {
  it('says so, with an EXPORT button, when the browser will not save', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    renderSheet();
    withList([1, 2]);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Not saved: This browser has no room left to save set lists.');
    expect(alert.textContent).toContain('Your changes stay until you close this tab. EXPORT keeps a copy.');
    expect(entryNames()).toEqual(['Patch 1', 'Patch 2']); // the change is still there
    fireEvent.click(within(alert).getByRole('button', { name: 'EXPORT' }));
    expect(download).toHaveBeenCalledTimes(1);
    setItem.mockRestore();
    fireEvent.click(entry(0));
    fireEvent.click(button('REMOVE'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reports data it could not read, keeps it aside and starts empty', () => {
    localStorage.setItem(STORAGE_KEY, '{not json');
    renderSheet();
    fireEvent.click(screen.getByRole('tab', { name: 'SET LISTS' }));
    expect(screen.getByRole('alert').textContent).toContain('could not be read');
    expect(localStorage.getItem('gp200:setlists:v1:unreadable')).toBe('{not json');
    expect(screen.getByText(/No set lists yet\. Press NEW/)).toBeTruthy();
  });

  it('exports all lists and favourites, and imports them back as new lists', async () => {
    renderSheet();
    fireEvent.click(screen.getByText('Patch 9'));
    fireEvent.click(button(/FAVOURITE$/));
    withList([1, 2, 3]);
    fireEvent.click(button('EXPORT'));
    expect(download).toHaveBeenCalledTimes(1);
    const [text, filename, type] = download.mock.calls[0] as [string, string, string];
    expect(filename).toMatch(/^gp200-set-list-gig-\d{4}-\d{2}-\d{2}\.json$/);
    expect(type).toBe('application/json');
    expect(JSON.parse(text).favourites).toEqual([{ slot: 9, name: 'Patch 9' }]);

    const file = new File([text], filename, { type: 'application/json' });
    fireEvent.change(screen.getByLabelText('Import set lists file'), { target: { files: [file] } });
    await waitFor(() => expect(screen.getByText(/Added 1 list, 3 entries, 0 favourites/)).toBeTruthy());
    expect(api.data.lists.map((l) => l.name)).toEqual(['Gig', 'Gig (2)']);
    expect(api.activeList?.entries.map((e) => e.slot)).toEqual([1, 2, 3]);
  });

  it('shows why a file was refused', async () => {
    renderSheet();
    fireEvent.click(screen.getByRole('tab', { name: 'SET LISTS' }));
    const file = new File(['[1,2'], 'x.json');
    fireEvent.change(screen.getByLabelText('Import set lists file'), { target: { files: [file] } });
    await waitFor(() => expect(screen.getByRole('status').textContent).not.toBe(''));
    expect(api.data.lists).toEqual([]);
  });

  it('reloads when another tab saves, without saving back', () => {
    renderSheet();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const other = { v: 1, activeListId: 'x', lists: [{ id: 'x', name: 'Elsewhere', updatedAt: 1, entries: [] }], favourites: [] };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(other));
    setItem.mockClear();
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY })); });
    expect(api.data.lists.map((l) => l.name)).toEqual(['Elsewhere']);
    expect(setItem).not.toHaveBeenCalled();
  });
});
