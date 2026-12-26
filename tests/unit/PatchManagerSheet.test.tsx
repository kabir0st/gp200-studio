import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PatchManagerSheet } from '../support/sheetHost';
import { PRSTEncoder } from '@/core/PRSTEncoder';
import { createDefaultPreset } from '@/core/defaultPreset';
import { createZip } from '@/core/zipStore';

function makeNames(): (string | null)[] {
  const names = new Array<string | null>(256).fill(null);
  names[0] = 'Clean';
  names[1] = 'Crunch';
  names[248] = 'American Idiot';
  return names;
}

function renderSheet(overrides: Partial<Parameters<typeof PatchManagerSheet>[0]> = {}) {
  const props = {
    open: true,
    onClose: vi.fn(),
    connected: true,
    presetNames: makeNames(),
    namesLoadProgress: 256,
    currentSlot: 0,
    onActivate: vi.fn(),
    onOpenInEditor: vi.fn().mockResolvedValue(undefined),
    onExportSlot: vi.fn().mockResolvedValue(undefined),
    onExportSlots: vi.fn().mockResolvedValue(undefined),
    bulkProgress: null,
    onCancelBulk: vi.fn(),
    onImportToSlot: vi.fn().mockResolvedValue(undefined),
    onWriteSlots: vi.fn().mockResolvedValue(undefined),
    onReadSlot: vi.fn().mockRejectedValue(new Error('unused')),
    onCopySlot: vi.fn().mockResolvedValue(undefined),
    onPasteToSlot: vi.fn().mockResolvedValue(undefined),
    onSwapSlots: vi.fn().mockResolvedValue(undefined),
    onMoveSlots: vi.fn().mockResolvedValue(true),
    clipboardLabel: null as string | null,
    onRenameSlot: vi.fn().mockResolvedValue(undefined),
    onRefreshNames: vi.fn(),
    onImportFile: vi.fn(),
    onExportRequest: vi.fn(),
    userIrNames: [] as string[],
    onReadUserIrSlots: vi.fn().mockResolvedValue([]),
    onReadSnapToneSlots: vi.fn().mockResolvedValue([]),
    onRenameToneSlot: vi.fn(),
    onUploadUserIr: vi.fn(),
    ...overrides,
  };
  const utils = render(<PatchManagerSheet {...props} />);
  return { props, ...utils };
}

const ROW_HEIGHT = 40;

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const slot = this.dataset?.slot;
    const top = slot === undefined ? 0 : Number(slot) * ROW_HEIGHT;
    const height = slot === undefined ? 0 : ROW_HEIGHT;
    return {
      top, bottom: top + height, left: 0, right: 300, width: 300, height, x: 0, y: top, toJSON() { },
    } as DOMRect;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const rowAt = (slot: number) => document.querySelector<HTMLElement>(`.pp-row[data-slot="${slot}"]`)!;
const nameAt = (slot: number) => rowAt(slot).querySelector('.pp-name')!.textContent;
/** The middle of the upper half of a row: dropping there lands before it. */
const above = (slot: number) => slot * ROW_HEIGHT + 5;
const pointer = (y: number, pointerType = 'mouse') => ({
  button: 0, pointerId: 1, pointerType, clientX: 50, clientY: y,
});

function dragTo(slot: number, y: number, pointerType = 'mouse', from: Element = rowAt(slot)) {
  fireEvent.pointerDown(from, pointer(slot * ROW_HEIGHT + 20, pointerType));
  fireEvent.pointerMove(from, pointer(slot * ROW_HEIGHT + 40, pointerType));
  fireEvent.pointerMove(from, pointer(y, pointerType));
  fireEvent.pointerUp(from, pointer(y, pointerType));
}

describe('PatchManagerSheet', () => {
  it('renders the patch browser with loaded names', () => {
    renderSheet();
    expect(screen.getByText('Clean')).toBeTruthy();
    expect(screen.getByText('American Idiot')).toBeTruthy();
    expect(screen.getByText('now: 1A')).toBeTruthy();
  });

  describe('MATCH LOUDNESS', () => {
    const matchButton = () => screen.getByRole('button', { name: 'MATCH LOUDNESS' }) as HTMLButtonElement;

    it('is there and works on the current bank when nothing is selected', () => {
      renderSheet();
      expect(matchButton().disabled).toBe(false);
      fireEvent.click(matchButton());
      const dialog = screen.getByRole('dialog', { name: 'Match loudness' });
      expect(within(dialog).getByText('Patches to match (4)')).toBeTruthy();
    });

    it('works on the selection when 2 or more are selected', () => {
      renderSheet();
      fireEvent.click(screen.getByText('Clean'));
      fireEvent.click(screen.getByText('Crunch'), { shiftKey: true });
      fireEvent.click(matchButton());
      const dialog = screen.getByRole('dialog', { name: 'Match loudness' });
      expect(within(dialog).getByText('Patches to match (2)')).toBeTruthy();
    });

    it('is disabled, with the reason, when the pedal is not connected', () => {
      renderSheet({ connected: false });
      expect(matchButton().disabled).toBe(true);
      expect(matchButton().title).toMatch(/Connect the pedal/);
    });

    it('is disabled with fewer than 2 patches to match', () => {
      renderSheet({ currentSlot: null });
      expect(matchButton().disabled).toBe(true);
      expect(matchButton().title).toMatch(/at least 2/);
    });

    it('is disabled while a batch runs', () => {
      renderSheet({ bulkProgress: { phase: 'Reading', done: 1, total: 4, slot: 0 } });
      expect(matchButton().disabled).toBe(true);
    });

    it('keeps the rest of the sheet from starting pedal work while it is open', () => {
      const { props } = renderSheet();
      fireEvent.click(matchButton());
      const exportAll = screen.getByRole('button', { name: 'EXPORT ALL', hidden: true }) as HTMLButtonElement;
      expect(exportAll.disabled).toBe(true);
      expect(props.onActivate).not.toHaveBeenCalled();
    });
  });

  it('filters slots via search', () => {
    renderSheet();
    fireEvent.change(screen.getByPlaceholderText(/Search patches/), {
      target: { value: 'crunch' },
    });
    expect(screen.getByText('Crunch')).toBeTruthy();
    expect(screen.queryByText('American Idiot')).toBeNull();
  });

  it('activates the selected slot', () => {
    const { props } = renderSheet();
    fireEvent.click(screen.getByText('Crunch'));
    fireEvent.click(screen.getByText('ACTIVATE'));
    expect(props.onActivate).toHaveBeenCalledWith(1);
  });

  it('exports the selected bank (4 slots)', () => {
    const { props } = renderSheet();
    fireEvent.click(screen.getByText('Crunch')); // slot 1 → bank slots 0..3
    fireEvent.click(screen.getByText('EXPORT BANK'));
    expect(props.onExportSlots).toHaveBeenCalledWith([0, 1, 2, 3]);
  });

  it('disables slot actions while disconnected', () => {
    renderSheet({ connected: false });
    const activate = screen.getByText('ACTIVATE').closest('button');
    expect(activate?.disabled).toBe(true);
  });

  describe('FILE row import', () => {
    const pick = (container: HTMLElement) => {
      const file = new File([new Uint8Array([1, 2, 3])], 'a.prst');
      const input = container.ownerDocument.querySelector('input[type="file"]');
      fireEvent.change(input!, { target: { files: [file] } });
    };

    it('asks before overwriting the active slot, since it saves there', async () => {
      const { props, container } = renderSheet({ currentSlot: 1 });
      pick(container);
      const prompt = await screen.findByRole('alertdialog');
      expect(prompt.textContent).toMatch(/Overwrite 1-?B “Crunch”/);
      expect(props.onImportFile).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText('Overwrite'));
      expect(props.onImportFile).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]));
      expect(props.onImportToSlot).not.toHaveBeenCalled();
      expect(props.onClose).toHaveBeenCalled();
    });

    it('imports nothing when the prompt is cancelled', async () => {
      const { props, container } = renderSheet();
      pick(container);
      await screen.findByRole('alertdialog');
      fireEvent.click(screen.getByText('Cancel'));
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(props.onImportFile).not.toHaveBeenCalled();
    });

    it('opens the file straight away when no pedal is connected', async () => {
      const { props, container } = renderSheet({ connected: false, currentSlot: null });
      pick(container);
      await vi.waitFor(() => expect(props.onImportFile).toHaveBeenCalled());
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
  });

  it('editor-file export works offline and closes the sheet first', () => {
    const { props } = renderSheet({ connected: false });
    const exportButton = screen.getByText('EXPORT .PRST').closest('button');
    expect(exportButton?.disabled).toBe(false);
    fireEvent.click(exportButton!);
    expect(props.onClose).toHaveBeenCalled();
    expect(props.onExportRequest).toHaveBeenCalled();
  });

  it('keeps the User IR and SnapTone lists behind a collapsible toggle, read when opened', async () => {
    const { props } = renderSheet({
      userIrNames: ['My 4x12', 'User IR', 'User IR'],
      onReadUserIrSlots: vi.fn().mockResolvedValue(
        Array.from({ length: 20 }, (_, slot) => ({
          slot, name: slot === 0 ? 'My 4x12' : 'User IR', flag: slot === 0 ? 0 : 1, empty: slot !== 0,
        })),
      ),
      onReadSnapToneSlots: vi.fn().mockResolvedValue(
        Array.from({ length: 10 }, (_, slot) => ({ slot, name: 'SnapTone', filled: false })),
      ),
    });
    expect(screen.queryByText('My 4x12')).toBeNull();
    expect(props.onReadUserIrSlots).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /USER IRS & SNAPTONES/ }));
    expect(await screen.findByText('My 4x12')).toBeTruthy();
    expect(props.onReadSnapToneSlots).toHaveBeenCalled();
    expect(screen.getByText(/User IRs \(20\)/)).toBeTruthy();
    expect(screen.getByText(/SnapTones \(10\)/)).toBeTruthy();
    expect(within(screen.getByLabelText('User IR slots')).getAllByRole('listitem')).toHaveLength(20);
  });

  it('opens the IR loader from its button, and only when connected', async () => {
    const { props } = renderSheet({ userIrNames: ['A', 'B'] });
    fireEvent.click(screen.getByRole('button', { name: /Load IR from WAV/ }));
    expect(screen.getByRole('button', { name: 'Choose WAV file' })).toBeTruthy();
    await waitFor(() => expect(props.onReadUserIrSlots).toHaveBeenCalled());
    cleanup();
    renderSheet({ connected: false, userIrNames: ['A'] });
    expect(screen.queryByRole('button', { name: /Load IR from WAV/ })).toBeNull();
  });

  it.each([
    ['IR loader', /Load IR from WAV/, 'Choose WAV file'],
    ['NAM importer', /Import NAM/, 'Choose NAM file'],
  ])('Escape in the %s closes only that dialog', async (_what, opener, inside) => {
    const { props } = renderSheet({ userIrNames: ['A', 'B'], onUploadSnapTone: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: opener }));
    expect(screen.getByRole('button', { name: inside })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('button', { name: inside })).toBeNull());
    expect(props.onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: opener })).toBeTruthy();
  });

  it('still shows the Load IR button next to the lists toggle', () => {
    renderSheet({ userIrNames: ['A'] });
    expect(screen.getByRole('button', { name: /Load IR from WAV/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /USER IRS & SNAPTONES/ })).toBeTruthy();
  });

  it('hides the User-IR section offline and when the sweep returned nothing', () => {
    renderSheet({ userIrNames: [] });
    expect(screen.queryByText(/USER IRS & SNAPTONES/)).toBeNull();
    renderSheet({ connected: false, userIrNames: ['User IR'] });
    expect(screen.queryByText(/USER IRS & SNAPTONES/)).toBeNull();
  });

  it('keeps Import NAM when connected even if the sweep returned no names', () => {
    renderSheet({ userIrNames: [], onUploadSnapTone: vi.fn() });
    expect(screen.getByRole('button', { name: /Import NAM/ })).toBeTruthy();
  });

  it('shows bulk progress with a cancel control', () => {
    const { props } = renderSheet({
      bulkProgress: { phase: 'Reading', done: 12, total: 256, slot: 12 },
    });
    expect(screen.getByText('Reading 12/256')).toBeTruthy();
    fireEvent.click(screen.getByText('cancel'));
    expect(props.onCancelBulk).toHaveBeenCalled();
  });

  it('commits a rename through the inline input', async () => {
    const { props } = renderSheet();
    fireEvent.click(screen.getByText('Crunch'));
    fireEvent.click(screen.getByText('RENAME'));
    const input = screen.getByDisplayValue('Crunch');
    fireEvent.change(input, { target: { value: 'Lead Boost' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await vi.waitFor(() => {
      expect(props.onRenameSlot).toHaveBeenCalledWith(1, 'Lead Boost');
    });
  });
});

describe('PatchManagerSheet: selection and arrange', () => {
  it('shift-clicking a second row selects the range between them', () => {
    renderSheet();
    fireEvent.click(screen.getByText('Clean'));
    fireEvent.click(screen.getByText('Crunch'), { shiftKey: true });
    expect(screen.getByRole('status')).toHaveTextContent('2 selected');
  });

  it('SELECT BANK picks all four slots in the bank', () => {
    renderSheet();
    fireEvent.click(screen.getByText('Clean'));
    fireEvent.click(screen.getByRole('button', { name: 'SELECT BANK' }));
    expect(screen.getByRole('status')).toHaveTextContent('4 selected');
  });

  it('CLEAR drops back to the single anchor row', () => {
    renderSheet();
    fireEvent.click(screen.getByText('Clean'));
    fireEvent.click(screen.getByRole('button', { name: 'SELECT BANK' }));
    fireEvent.click(screen.getByRole('button', { name: 'CLEAR' }));
    expect(screen.getByRole('status')).not.toHaveTextContent('selected');
  });

  it('EXPORT SELECTED sends every selected slot, not just the anchor', () => {
    const { props } = renderSheet();
    fireEvent.click(screen.getByText('Clean'));
    fireEvent.click(screen.getByRole('button', { name: 'SELECT BANK' }));
    fireEvent.click(screen.getByRole('button', { name: 'EXPORT SELECTED' }));
    expect(props.onExportSlots).toHaveBeenCalledWith([0, 1, 2, 3]);
  });

  it('PASTE stays disabled until something has been copied', () => {
    renderSheet();
    fireEvent.click(screen.getByText('Clean'));
    expect(screen.getByRole('button', { name: /^PASTE/ })).toBeDisabled();
  });

  it('PASTE targets the selected slot once the clipboard has a patch', () => {
    const { props } = renderSheet({ clipboardLabel: '01-A' });
    fireEvent.click(screen.getByText('Crunch'));
    fireEvent.click(screen.getByRole('button', { name: /^PASTE/ }));
    expect(props.onPasteToSlot).toHaveBeenCalledWith(1);
  });

  it('SWAP needs exactly two slots selected', () => {
    const { props } = renderSheet();
    fireEvent.click(screen.getByText('Clean'));
    expect(screen.getByRole('button', { name: 'SWAP' })).toBeDisabled();
    fireEvent.click(screen.getByText('Crunch'), { shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'SWAP' }));
    expect(props.onSwapSlots).toHaveBeenCalledWith(0, 1);
  });

  it('DOWN only previews the move, and writes nothing', () => {
    const { props } = renderSheet();
    fireEvent.click(screen.getByText('Clean'));
    fireEvent.click(screen.getByRole('button', { name: '▼ DOWN' }));
    expect(nameAt(0)).toBe('Crunch');
    expect(nameAt(1)).toBe('Clean');
    expect(props.onSwapSlots).not.toHaveBeenCalled();
    expect(props.onMoveSlots).not.toHaveBeenCalled();
    expect(screen.getByText('2 patches moved')).toBeTruthy();
  });

  it('UP is unavailable on the very first slot', () => {
    renderSheet();
    fireEvent.click(screen.getByText('Clean'));
    expect(screen.getByRole('button', { name: '▲ UP' })).toBeDisabled();
  });

  it('shows a failed action inside the sheet, where the overlay cannot hide it', () => {
    const onDismissError = vi.fn();
    renderSheet({ errorMessage: 'Export is incomplete: 15A, 15C', onDismissError });
    expect(screen.getByRole('alert').textContent).toContain('15A, 15C');
    fireEvent.click(screen.getByLabelText('Dismiss error'));
    expect(onDismissError).toHaveBeenCalledOnce();
  });
});

describe('PatchManagerSheet: writing many slots (#10, #11)', () => {
  const prst = (patchName: string) => (
    new Uint8Array(new PRSTEncoder().encode({ ...createDefaultPreset(), patchName }))
  );
  const pick = (accept: string, files: File[]) => {
    const inputs = document.querySelectorAll<HTMLInputElement>(`input[type="file"][accept="${accept}"]`);
    fireEvent.change(inputs[inputs.length - 1], { target: { files } });
  };
  const panel = () => screen.findByRole('alertdialog');
  const rows = (prompt: HTMLElement) => (
    within(within(prompt).getByRole('list', { name: 'Patches to write' }))
      .getAllByRole('listitem').map((row) => row.textContent)
  );
  const written = (props: { onWriteSlots: ReturnType<typeof vi.fn> }) => (
    props.onWriteSlots.mock.calls[0][0].map(
      ({ slot, preset }: { slot: number; preset: { patchName: string } }) => [slot, preset.patchName],
    )
  );

  it('RESTORE ZIP shows what goes where, then writes it with a backup', async () => {
    const { props } = renderSheet();
    const zip = createZip([
      { name: '1B Solo.prst', data: prst('Solo') },
      { name: 'notes/Odd.prst', data: prst('Odd') },
    ]);
    pick('.zip', [new File([zip], 'mine.zip')]);
    const prompt = await panel();
    expect(prompt).toHaveTextContent('Restore mine.zip?');
    expect(rows(prompt)).toEqual(['1B← Solonow: Crunch']);
    expect(prompt).toHaveTextContent(/left out.*notes\/Odd\.prst/);
    expect(props.onWriteSlots).not.toHaveBeenCalled();
    fireEvent.click(within(prompt).getByText('WRITE 1 PATCH'));
    expect(written(props)).toEqual([[1, 'Solo']]);
    expect(props.onWriteSlots.mock.calls[0][1]).toBe(true);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('says what is wrong with a file that is not a ZIP, and offers no write', async () => {
    renderSheet();
    pick('.zip', [new File(['hello'], 'mine.zip')]);
    const prompt = await panel();
    expect(prompt).toHaveTextContent('mine.zip: not a ZIP file');
    expect(within(prompt).queryByText(/WRITE/)).toBeNull();
    fireEvent.click(within(prompt).getByText('Close'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('importing several files fills the slots from the selected one on', async () => {
    const { props } = renderSheet();
    fireEvent.click(screen.getByText('Crunch'));
    pick('.prst', [new File([prst('B')], 'b.prst'), new File([prst('A')], 'a.prst')]);
    const prompt = await panel();
    expect(prompt).toHaveTextContent('Import 2 files, starting at 1B?');
    fireEvent.click(within(prompt).getByLabelText(/Download a backup/));
    fireEvent.click(within(prompt).getByText('WRITE 2 PATCHES'));
    expect(written(props)).toEqual([[1, 'A'], [2, 'B']]);
    expect(props.onWriteSlots.mock.calls[0][1]).toBe(false);
  });

  it('importing one file keeps the simple overwrite prompt', async () => {
    const file = prst('A');
    const { props } = renderSheet();
    fireEvent.click(screen.getByText('Crunch'));
    pick('.prst', [new File([file], 'a.prst')]);
    const prompt = await panel();
    expect(prompt).toHaveTextContent('Overwrite 1B “Crunch”');
    fireEvent.click(within(prompt).getByText('Overwrite'));
    expect(props.onImportToSlot).toHaveBeenCalledWith(1, file);
    expect(props.onWriteSlots).not.toHaveBeenCalled();
  });

  it('ERASE asks first, and covers the whole selection', async () => {
    const { props } = renderSheet();
    fireEvent.click(screen.getByText('Clean'));
    fireEvent.click(screen.getByText('Crunch'), { shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'ERASE' }));
    const prompt = await panel();
    fireEvent.click(within(prompt).getByText('Cancel'));
    expect(props.onWriteSlots).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'ERASE' }));
    fireEvent.click(within(await panel()).getByText('WRITE 2 PATCHES'));
    expect(written(props)).toEqual([[0, 'INIT'], [1, 'INIT']]);
  });

  it('asks one question at a time', async () => {
    renderSheet();
    fireEvent.click(screen.getByText('Clean'));
    pick('.prst', [new File([prst('One')], 'One.prst')]);
    await vi.waitFor(() => expect(screen.getByText('Overwrite')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'ERASE' }));
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    expect(screen.queryByText('Overwrite')).toBeNull();
  });

  it('cannot be closed while patches are being written', async () => {
    let finish = () => { };
    const { props } = renderSheet({
      onWriteSlots: vi.fn(() => new Promise<void>((resolve) => { finish = resolve; })),
    });
    fireEvent.click(screen.getByText('Clean'));
    fireEvent.click(screen.getByRole('button', { name: 'ERASE' }));
    fireEvent.click(within(await panel()).getByText('WRITE 1 PATCH'));
    const close = screen.getByLabelText('Close patch manager');
    expect(close).toBeDisabled();
    // FILE's import would save over the patch being written, and its export
    // closes the sheet.
    const fileButtons = [screen.getByText('IMPORT .PRST'), screen.getByText('EXPORT .PRST')];
    fileButtons.forEach((fileButton) => expect(fileButton).toBeDisabled());
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(props.onClose).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() => expect(close).toBeEnabled());
    fileButtons.forEach((fileButton) => expect(fileButton).toBeEnabled());
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it('shows how the last run went', () => {
    const onDismissNotice = vi.fn();
    renderSheet({ noticeMessage: '3 patches written.', onDismissNotice });
    expect(screen.getByText('3 patches written.')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Dismiss message'));
    expect(onDismissNotice).toHaveBeenCalledOnce();
  });
});

describe('PatchManagerSheet: rearranging', () => {
  const unchanged = () => {
    expect(nameAt(0)).toBe('Clean');
    expect(nameAt(1)).toBe('Crunch');
  };

  it('dragging a row to another place previews the order and writes nothing', () => {
    const { props } = renderSheet();
    dragTo(0, above(2));
    expect(nameAt(0)).toBe('Crunch');
    expect(nameAt(1)).toBe('Clean');
    expect(rowAt(1).classList.contains('moved')).toBe(true);
    expect(props.onSwapSlots).not.toHaveBeenCalled();
    expect(props.onWriteSlots).not.toHaveBeenCalled();
    expect(props.onMoveSlots).not.toHaveBeenCalled();
  });

  it('shows a drop line and a ghost while dragging', () => {
    renderSheet();
    fireEvent.pointerDown(rowAt(0), pointer(20));
    fireEvent.pointerMove(rowAt(0), pointer(above(3)));
    expect(rowAt(3).classList.contains('drop-before')).toBe(true);
    expect(document.querySelector('.pp-ghost')?.textContent).toBe('Clean');
    fireEvent.pointerUp(rowAt(0), pointer(above(3)));
    expect(document.querySelector('.pp-ghost')).toBeNull();
  });

  it('dragging a selected row moves the whole selection', () => {
    renderSheet();
    fireEvent.click(rowAt(0));
    fireEvent.click(rowAt(1), { shiftKey: true });
    fireEvent.pointerDown(rowAt(0), pointer(20));
    fireEvent.pointerMove(rowAt(0), pointer(above(5)));
    expect(document.querySelector('.pp-ghost')?.textContent).toBe('2 patches');
    fireEvent.pointerUp(rowAt(0), pointer(above(5)));
    expect(nameAt(3)).toBe('Clean');
    expect(nameAt(4)).toBe('Crunch');
    expect(screen.getByRole('status')).toHaveTextContent('2 selected');
    expect(rowAt(3).getAttribute('aria-current')).toBe('true');
  });

  it('a click right after a drag does not select anything', () => {
    renderSheet();
    dragTo(0, above(2));
    fireEvent.click(rowAt(7));
    expect(rowAt(7).getAttribute('aria-selected')).toBe('false');
  });

  it('a small wobble is still a click', () => {
    renderSheet();
    fireEvent.pointerDown(rowAt(0), pointer(20));
    fireEvent.pointerMove(rowAt(0), pointer(22));
    fireEvent.pointerUp(rowAt(0), pointer(22));
    fireEvent.click(rowAt(0));
    unchanged();
    expect(rowAt(0).getAttribute('aria-selected')).toBe('true');
  });

  it('Escape during a drag cancels only the drag', () => {
    const { props } = renderSheet();
    fireEvent.pointerDown(rowAt(0), pointer(20));
    fireEvent.pointerMove(rowAt(0), pointer(above(4)));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.querySelector('.pp-ghost')).toBeNull();
    fireEvent.pointerUp(rowAt(0), pointer(above(4)));
    unchanged();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(screen.queryByText('APPLY')).toBeNull();
  });

  it('a touch drag starts only from the grip', () => {
    renderSheet();
    dragTo(0, above(2), 'touch');
    unchanged();
    const grip = rowAt(0).querySelector('.pp-grip')!;
    dragTo(0, above(2), 'touch', grip);
    expect(nameAt(0)).toBe('Crunch');
    expect(nameAt(1)).toBe('Clean');
  });

  it('a touch drag survives the grip losing its implicit pointer capture', () => {
    renderSheet();
    const grip = rowAt(0).querySelector('.pp-grip')!;
    fireEvent.pointerDown(grip, pointer(20, 'touch'));
    fireEvent.pointerMove(grip, pointer(40, 'touch'));
    // What a finger does when the row takes the pointer over from the grip.
    fireEvent.pointerMove(grip, pointer(above(2), 'touch'));
    fireEvent(grip, new Event('lostpointercapture', { bubbles: true }));
    fireEvent.pointerUp(grip, pointer(above(2), 'touch'));
    expect(nameAt(0)).toBe('Crunch');
  });

  it('losing the pointer capture on the row itself ends the drag', () => {
    renderSheet();
    fireEvent.pointerDown(rowAt(0), pointer(20));
    fireEvent.pointerMove(rowAt(0), pointer(40));
    fireEvent(rowAt(0), new Event('lostpointercapture'));
    fireEvent.pointerUp(rowAt(0), pointer(above(2)));
    unchanged();
  });

  it('undoes and redoes with the buttons and with Ctrl+Z', () => {
    renderSheet();
    expect(screen.getByRole('button', { name: 'UNDO' })).toBeDisabled();
    dragTo(0, above(2));
    fireEvent.click(screen.getByRole('button', { name: 'UNDO' }));
    unchanged();
    expect(screen.queryByText('APPLY')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'REDO' }));
    expect(nameAt(0)).toBe('Crunch');
    fireEvent.keyDown(rowAt(0), { key: 'z', ctrlKey: true });
    unchanged();
    fireEvent.keyDown(rowAt(0), { key: 'z', ctrlKey: true, shiftKey: true });
    expect(nameAt(0)).toBe('Crunch');
    fireEvent.keyDown(rowAt(0), { key: 'z', ctrlKey: true });
    fireEvent.keyDown(rowAt(0), { key: 'y', ctrlKey: true });
    expect(nameAt(0)).toBe('Crunch');
  });

  it('does not undo from inside the search box', () => {
    renderSheet();
    dragTo(0, above(2));
    fireEvent.keyDown(screen.getByPlaceholderText(/Search patches/), { key: 'z', ctrlKey: true });
    expect(nameAt(0)).toBe('Crunch');
  });

  it('RESET goes back to the pedal order, and can be undone', () => {
    renderSheet();
    dragTo(0, above(2));
    fireEvent.click(screen.getByRole('button', { name: 'RESET' }));
    unchanged();
    expect(screen.queryByText('APPLY')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'UNDO' }));
    expect(nameAt(0)).toBe('Crunch');
  });

  it('Alt+Arrow moves the selection and keeps focus on it', async () => {
    renderSheet();
    fireEvent.click(rowAt(0));
    rowAt(0).focus();
    fireEvent.keyDown(rowAt(0), { key: 'ArrowDown', altKey: true });
    expect(nameAt(1)).toBe('Clean');
    await waitFor(() => expect(document.activeElement).toBe(rowAt(1)));
    fireEvent.keyDown(rowAt(1), { key: 'ArrowUp', altKey: true });
    unchanged();
    await waitFor(() => expect(document.activeElement).toBe(rowAt(0)));
  });

  it('UP and DOWN move a whole selection in the preview', () => {
    renderSheet();
    fireEvent.click(rowAt(0));
    fireEvent.click(rowAt(1), { shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: '▼ DOWN' }));
    expect(nameAt(1)).toBe('Clean');
    expect(nameAt(2)).toBe('Crunch');
    fireEvent.click(screen.getByRole('button', { name: '▲ UP' }));
    unchanged();
  });

  it('the NOW marker follows the patch the pedal is on', () => {
    renderSheet({ currentSlot: 0 });
    expect(rowAt(0).querySelector('.pp-now')).not.toBeNull();
    dragTo(0, above(3));
    expect(rowAt(0).querySelector('.pp-now')).toBeNull();
    expect(rowAt(2).querySelector('.pp-now')).not.toBeNull();
    expect(screen.getByText('now: 1C')).toBeTruthy();
  });

  it('holds back the buttons that act on slots by position until applied', () => {
    renderSheet({ clipboardLabel: '01-A' });
    fireEvent.click(rowAt(0));
    dragTo(0, above(3));
    fireEvent.click(rowAt(2));
    const held = ['ACTIVATE', 'OPEN', 'EXPORT', 'RENAME', 'COPY', 'SWAP', 'ERASE',
      'EXPORT BANK', 'EXPORT ALL', 'RESTORE ZIP', 'REFRESH'];
    for (const name of held) {
      const button = screen.getByRole('button', { name });
      expect(button, name).toBeDisabled();
      expect(button.title, name).toMatch(/Apply or reset the new order first/);
    }
    expect(screen.getByRole('button', { name: /^PASTE/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^IMPORT→/ })).toBeDisabled();
    fireEvent.doubleClick(rowAt(2));
  });

  it('double-click does not activate while a new order is pending', () => {
    const { props } = renderSheet();
    dragTo(0, above(3));
    fireEvent.doubleClick(rowAt(2));
    expect(props.onActivate).not.toHaveBeenCalled();
  });

  describe('APPLY', () => {
    const applied = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'APPLY' }));
      return screen.findByRole('alertdialog');
    };

    it('lists the moves and sends the order with the backup choice', async () => {
      const { props } = renderSheet();
      dragTo(0, above(2));
      const prompt = await applied();
      expect(prompt).toHaveTextContent('Move 2 patches to their new slots?');
      expect(prompt).toHaveTextContent(/two seconds per patch/);
      const items = within(prompt).getAllByRole('listitem').map((item) => item.textContent);
      expect(items).toEqual(['1A← Crunchnow: Clean', '1B← Cleannow: Crunch']);
      fireEvent.click(within(prompt).getByText('WRITE 2 PATCHES'));
      await waitFor(() => expect(props.onMoveSlots).toHaveBeenCalledOnce());
      const [order, backup] = props.onMoveSlots.mock.calls[0];
      expect(order.slice(0, 4)).toEqual([1, 0, 2, 3]);
      expect(order).toHaveLength(256);
      expect(backup).toBe(true);
      await waitFor(() => expect(screen.queryByText('APPLY')).toBeNull());
      unchanged();
    });

    it('passes on an unticked backup', async () => {
      const { props } = renderSheet();
      dragTo(0, above(2));
      const prompt = await applied();
      fireEvent.click(within(prompt).getByLabelText(/Download a backup/));
      fireEvent.click(within(prompt).getByText('WRITE 2 PATCHES'));
      await waitFor(() => expect(props.onMoveSlots).toHaveBeenCalled());
      expect(props.onMoveSlots.mock.calls[0][1]).toBe(false);
    });

    it('keeps the preview when nothing was written', async () => {
      const { props } = renderSheet({ onMoveSlots: vi.fn().mockResolvedValue(false) });
      dragTo(0, above(2));
      fireEvent.click(within(await applied()).getByText('WRITE 2 PATCHES'));
      await waitFor(() => expect(props.onMoveSlots).toHaveBeenCalled());
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(nameAt(0)).toBe('Crunch');
      expect(screen.getByRole('button', { name: 'APPLY' })).toBeTruthy();
    });

    it('cannot be closed while the move is being written', async () => {
      let finish = (_done: boolean) => { };
      const { props } = renderSheet({
        onMoveSlots: vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve; })),
      });
      dragTo(0, above(2));
      fireEvent.click(within(await applied()).getByText('WRITE 2 PATCHES'));
      expect(screen.getByLabelText('Close patch manager')).toBeDisabled();
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(props.onClose).not.toHaveBeenCalled();
      expect(screen.queryByRole('alertdialog')).toBeNull();
      finish(true);
      await waitFor(() => expect(screen.queryByText('APPLY')).toBeNull());
    });
  });

  describe('closing with a pending order', () => {
    it('asks first, and keeps arranging on request', () => {
      const { props } = renderSheet();
      dragTo(0, above(2));
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(props.onClose).not.toHaveBeenCalled();
      const bar = screen.getByRole('alertdialog', { name: 'Discard the new order?' });
      const keep = within(bar).getByText('Keep arranging');
      expect(document.activeElement).toBe(keep);
      fireEvent.click(keep);
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(nameAt(0)).toBe('Crunch');
    });

    it('the header close button asks too, and Discard resets and closes', () => {
      const { props } = renderSheet();
      dragTo(0, above(2));
      fireEvent.click(screen.getByLabelText('Close patch manager'));
      expect(props.onClose).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText('Discard'));
      expect(props.onClose).toHaveBeenCalledOnce();
      unchanged();
      expect(screen.queryByText('APPLY')).toBeNull();
    });

    it('closes straight away when the order is unchanged', () => {
      const { props } = renderSheet();
      fireEvent.click(screen.getByLabelText('Close patch manager'));
      expect(props.onClose).toHaveBeenCalledOnce();
    });

    it('does not hand Dialog a new onClose, which would steal the focus', () => {
      const { props, rerender } = renderSheet();
      const search = screen.getByPlaceholderText(/Search patches/);
      search.focus();
      rerender(<PatchManagerSheet {...props} onClose={vi.fn()} />);
      expect(document.activeElement).toBe(search);
      dragTo(0, above(2));
      search.focus();
      rerender(<PatchManagerSheet {...props} onClose={vi.fn()} />);
      expect(document.activeElement).toBe(search);
    });

    it('forgets the preview when the sheet is closed from outside', () => {
      const { props, rerender } = renderSheet();
      dragTo(0, above(2));
      rerender(<PatchManagerSheet {...props} open={false} />);
      rerender(<PatchManagerSheet {...props} open />);
      unchanged();
      expect(screen.queryByText('APPLY')).toBeNull();
    });
  });
});
