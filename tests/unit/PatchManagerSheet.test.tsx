import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { PatchManagerSheet } from '@/components/PatchManagerSheet';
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
    onCopySlot: vi.fn().mockResolvedValue(undefined),
    onPasteToSlot: vi.fn().mockResolvedValue(undefined),
    onSwapSlots: vi.fn().mockResolvedValue(undefined),
    clipboardLabel: null as string | null,
    onRenameSlot: vi.fn().mockResolvedValue(undefined),
    onRefreshNames: vi.fn(),
    onImportFile: vi.fn(),
    onExportRequest: vi.fn(),
    userIrNames: [] as string[],
    ...overrides,
  };
  const utils = render(<PatchManagerSheet {...props} />);
  return { props, ...utils };
}

describe('PatchManagerSheet', () => {
  it('renders the patch browser with loaded names', () => {
    renderSheet();
    expect(screen.getByText('Clean')).toBeTruthy();
    expect(screen.getByText('American Idiot')).toBeTruthy();
    expect(screen.getByText('now: 1A')).toBeTruthy();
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

  it('lists User-IR slots behind a collapsible toggle when connected', () => {
    renderSheet({ userIrNames: ['My 4x12', 'User IR', 'User IR'] });
    const toggle = screen.getByText(/USER IRS \(3\)/);
    expect(screen.queryByText('My 4x12')).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText('My 4x12')).toBeTruthy();
    expect(screen.getAllByText('User IR')).toHaveLength(2);
  });

  it('hides the User-IR section offline and when the sweep returned nothing', () => {
    renderSheet({ userIrNames: [] });
    expect(screen.queryByText(/USER IRS/)).toBeNull();
    renderSheet({ connected: false, userIrNames: ['User IR'] });
    expect(screen.queryByText(/USER IRS/)).toBeNull();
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

  it('DOWN swaps the selected patch with the slot below it', () => {
    const { props } = renderSheet();
    fireEvent.click(screen.getByText('Clean'));
    fireEvent.click(screen.getByRole('button', { name: '▼ DOWN' }));
    expect(props.onSwapSlots).toHaveBeenCalledWith(0, 1);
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
    let finish = () => {};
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
