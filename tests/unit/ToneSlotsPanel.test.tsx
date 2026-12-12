import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToneSlotsPanel, type ToneSlotsPanelProps } from '@/components/ToneSlotsPanel';
import type { ToneRenameResult } from '@/core/userIrDevice';

afterEach(cleanup);

const irs = Array.from({ length: 20 }, (_, slot) => ({
  slot, name: slot === 3 ? 'Fender Twin' : 'User IR', flag: slot === 3 ? 0 : 1, empty: slot !== 3,
}));
const snaps = Array.from({ length: 10 }, (_, slot) => ({
  slot, name: slot === 6 ? 'Plexi' : 'SnapTone', filled: slot === 6,
}));

function renderPanel(overrides: Partial<ToneSlotsPanelProps> = {}) {
  const done: ToneRenameResult = {
    status: 'done', message: 'User IR slot 4 is now "Marshall" (checked on the pedal).',
    nameNow: 'Marshall', nameBefore: 'Fender Twin', sumChanged: false,
  };
  const props: ToneSlotsPanelProps = {
    onReadUserIrSlots: vi.fn().mockResolvedValue(irs),
    onReadSnapToneSlots: vi.fn().mockResolvedValue(snaps),
    onRenameToneSlot: vi.fn().mockResolvedValue(done),
    writing: false,
    ...overrides,
  };
  return { props, ...render(<ToneSlotsPanel {...props} />) };
}

describe('ToneSlotsPanel', () => {
  it('shows Reading… then two separate lists with headings and bank sub-labels', async () => {
    renderPanel();
    expect(screen.getAllByText('Reading…').length).toBeGreaterThan(0);
    const irList = await screen.findByLabelText('User IR slots');
    expect(screen.getByText('User IRs (20)')).toBeTruthy();
    expect(screen.getByText('SnapTones (10)')).toBeTruthy();
    expect(within(irList).getAllByRole('listitem')).toHaveLength(20);
    expect(within(screen.getByLabelText('SnapTone AMP slots')).getAllByRole('listitem')).toHaveLength(5);
    expect(within(screen.getByLabelText('SnapTone DST slots')).getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getByText('AMP 1-5')).toBeTruthy();
    expect(screen.getByText('DST 1-5')).toBeTruthy();
    expect(within(irList).queryByText('Plexi')).toBeNull();
    expect(within(screen.getByLabelText('SnapTone DST slots')).getByText('Plexi')).toBeTruthy();
  });

  it('tags empty slots and gives only filled slots a Rename button', async () => {
    renderPanel();
    const irList = await screen.findByLabelText('User IR slots');
    expect(within(irList).getAllByText('empty')).toHaveLength(19);
    expect(within(irList).getAllByRole('button', { name: /^Rename/ })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /^Rename/ })).toHaveLength(2);
  });

  it('renames with Enter, shows the result and the new name', async () => {
    const { props } = renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: /Rename User IR 04/ }));
    const input = screen.getByLabelText('New name for User IR 04') as HTMLInputElement;
    expect(input.maxLength).toBe(15);
    expect(input.value).toBe('Fender Twin');
    fireEvent.change(input, { target: { value: 'Marshall' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(props.onRenameToneSlot).toHaveBeenCalledWith('ir', 3, 'Marshall'));
    expect((await screen.findByRole('status')).textContent).toBe('User IR slot 4 is now "Marshall" (checked on the pedal).');
    expect(within(screen.getByLabelText('User IR slots')).getByText('Marshall')).toBeTruthy();
    expect(screen.queryByLabelText('New name for User IR 04')).toBeNull();
  });

  it('renames a SnapTone through the Save button', async () => {
    const { props } = renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: /Rename SnapTone DST 2/ }));
    fireEvent.change(screen.getByLabelText('New name for SnapTone DST 2'), { target: { value: 'Big Muff' } });
    fireEvent.click(screen.getByRole('button', { name: /Save name for SnapTone DST 2/ }));
    await waitFor(() => expect(props.onRenameToneSlot).toHaveBeenCalledWith('snaptone', 6, 'Big Muff'));
  });

  it('cancels with Escape and with Cancel, sending nothing', async () => {
    const { props } = renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: /Rename User IR 04/ }));
    fireEvent.keyDown(screen.getByLabelText('New name for User IR 04'), { key: 'Escape' });
    expect(screen.queryByLabelText('New name for User IR 04')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Rename User IR 04/ }));
    fireEvent.click(screen.getByRole('button', { name: /Cancel renaming/ }));
    expect(screen.queryByLabelText('New name for User IR 04')).toBeNull();
    expect(props.onRenameToneSlot).not.toHaveBeenCalled();
  });

  it('does not send an empty name', async () => {
    const { props } = renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: /Rename User IR 04/ }));
    fireEvent.change(screen.getByLabelText('New name for User IR 04'), { target: { value: '   ' } });
    fireEvent.keyDown(screen.getByLabelText('New name for User IR 04'), { key: 'Enter' });
    expect(props.onRenameToneSlot).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toMatch(/Type a name/);
  });

  it('keeps the editor open and shows the honest message when the pedal did not take the name', async () => {
    renderPanel({
      onRenameToneSlot: vi.fn().mockResolvedValue({
        status: 'failed', message: 'The pedal did not take the new name: User IR slot 4 still reads "Fender Twin".',
        nameNow: 'Fender Twin', nameBefore: 'Fender Twin', sumChanged: false,
      }),
    });
    fireEvent.click(await screen.findByRole('button', { name: /Rename User IR 04/ }));
    fireEvent.change(screen.getByLabelText('New name for User IR 04'), { target: { value: 'Other' } });
    fireEvent.keyDown(screen.getByLabelText('New name for User IR 04'), { key: 'Enter' });
    expect((await screen.findByRole('status')).textContent).toMatch(/still reads "Fender Twin"/);
    expect(screen.getByLabelText('New name for User IR 04')).toBeTruthy();
  });

  it('shows the unconfirmed wording and the sent name when the pedal gave no answer', async () => {
    renderPanel({
      onRenameToneSlot: vi.fn().mockResolvedValue({
        status: 'done-unchecked', message: 'sent, so it could not be confirmed.',
        nameNow: null, nameBefore: 'Fender Twin', sumChanged: null,
      }),
    });
    fireEvent.click(await screen.findByRole('button', { name: /Rename User IR 04/ }));
    fireEvent.change(screen.getByLabelText('New name for User IR 04'), { target: { value: 'Other' } });
    fireEvent.keyDown(screen.getByLabelText('New name for User IR 04'), { key: 'Enter' });
    expect((await screen.findByRole('status')).textContent).toMatch(/could not be confirmed/);
    expect(within(screen.getByLabelText('User IR slots')).getByText('Other')).toBeTruthy();
  });

  it('shows an error line per list when the pedal does not answer, and Refresh tries again', async () => {
    const read = vi.fn()
      .mockRejectedValueOnce(new Error('The pedal did not answer when asked for its User IR names.'))
      .mockResolvedValue(irs);
    renderPanel({ onReadUserIrSlots: read });
    expect((await screen.findByRole('alert')).textContent).toMatch(/did not answer/);
    fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
    expect(await screen.findByLabelText('User IR slots')).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('disables Rename while a patch is being written', async () => {
    renderPanel({ writing: true });
    await screen.findByLabelText('User IR slots');
    for (const button of screen.getAllByRole('button', { name: /^Rename/ })) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
  });
});
