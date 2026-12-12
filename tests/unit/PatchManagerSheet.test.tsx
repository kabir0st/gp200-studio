import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { PatchManagerSheet } from '@/components/PatchManagerSheet';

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
    const { props } = renderSheet({ bulkProgress: { done: 12, total: 256 } });
    expect(screen.getByText('12/256')).toBeTruthy();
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
