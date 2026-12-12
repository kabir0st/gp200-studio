import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { LoudnessDialog } from '@/components/LoudnessDialog';
import { makeRig } from '../support/loudnessRig';

afterEach(() => cleanup());

const AMPS = { 0: 0.2, 1: 0.1, 2: 0.05 };

function mount(opts: { slots?: number[]; connected?: boolean; rigOverrides?: Parameters<typeof makeRig>[0]['blockRecord'] } = {}) {
  const slots = opts.slots ?? [0, 1, 2];
  const rig = makeRig({ slots, amps: AMPS, blockRecord: opts.rigOverrides });
  const onClose = vi.fn();
  const names = new Array<string | null>(256).fill(null);
  slots.forEach((s) => { names[s] = `Patch ${s}`; });
  const utils = render(
    <LoudnessDialog
      open
      onClose={onClose}
      connected={opts.connected ?? true}
      slots={slots}
      names={names}
      currentSlot={5}
      activate={rig.activate}
      readPatch={rig.readPatch}
      writeSlots={rig.writeSlots}
      capture={rig.capture}
      bulkProgress={null}
      onCancelBulk={vi.fn()}
      timing={{ settleMs: 0, countInMs: 0 }}
      wait={() => Promise.resolve()}
    />,
  );
  return { rig, onClose, ...utils };
}

async function toPlan(m: ReturnType<typeof mount>) {
  fireEvent.click(screen.getByRole('button', { name: 'CONNECT AUDIO' }));
  await screen.findByText(/Listening to: GP-200/);
  fireEvent.change(screen.getByLabelText(/Listen to each patch for/), { target: { value: '6' } });
  fireEvent.click(screen.getByRole('button', { name: 'START' }));
  await screen.findByRole('radiogroup', { name: 'Target loudness' }, { timeout: 5000 });
  return m;
}

describe('LoudnessDialog', () => {
  it('shows the setup step with the patch names and the warnings', () => {
    mount();
    const dialog = screen.getByRole('dialog', { name: 'Match loudness' });
    expect(within(dialog).getByText('Patch 0')).toBeTruthy();
    expect(within(dialog).getByText('Patch 2')).toBeTruthy();
    expect(within(dialog).getByText(/Play the same thing on every patch, for the whole recording/)).toBeTruthy();
    expect(within(dialog).getByText(/Do not touch the pedal's volume/)).toBeTruthy();
    expect(within(dialog).getByText(/numbers are relative/)).toBeTruthy();
    expect(within(dialog).getByText(/LUFS is a loudness number/)).toBeTruthy();
    expect(within(dialog).getByRole('option', { name: '12 seconds' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'START' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('refuses a single patch', () => {
    mount({ slots: [3] });
    expect(screen.getByRole('alert').textContent).toMatch(/at least 2/);
    expect((screen.getByRole('button', { name: 'START' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows why the audio could not be connected', async () => {
    const m = mount();
    m.rig.capture.start = vi.fn().mockRejectedValue(new Error('The GP-200 audio input was not found.'));
    fireEvent.click(screen.getByRole('button', { name: 'CONNECT AUDIO' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/not found/);
  });

  it('shows the device and a meter once connected, then enables START', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'CONNECT AUDIO' }));
    await screen.findByText(/Listening to: GP-200 Analog Surround 2.1/);
    expect(screen.getByRole('meter', { name: 'Input level' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'START' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows the plan, and the target chooser changes the table', async () => {
    const m = await toPlan(mount());
    expect(screen.getByText(/2 patches will change/)).toBeTruthy();
    const row = (name: string) => screen.getByRole('row', { name: new RegExp(name) });
    expect(row('Patch 0').textContent).toMatch(/40 → 20/);
    expect(row('Patch 2').textContent).toMatch(/40 → 80/);
    expect(m.rig.writeSlots).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('radio', { name: /One patch/ }));
    fireEvent.change(screen.getByLabelText('Reference patch'), { target: { value: '2' } });
    expect(row('Patch 0').textContent).toMatch(/40 → 10/);
    expect(row('Patch 2').textContent).toMatch(/No change/);
  });

  it('gates APPLY on a usable target and shows the range warning', async () => {
    await toPlan(mount());
    const apply = screen.getByRole('button', { name: 'APPLY' }) as HTMLButtonElement;
    expect(apply.disabled).toBe(false);
    fireEvent.click(screen.getByRole('radio', { name: /A number/ }));
    fireEvent.change(screen.getByLabelText('Target in LUFS'), { target: { value: '5' } });
    expect(screen.getByText(/between -60 and -10 LUFS/)).toBeTruthy();
    expect(apply.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Target in LUFS'), { target: { value: '-30' } });
    expect(apply.disabled).toBe(false);
  });

  it('ticks the backup box by default and applies, then checks the result', async () => {
    const m = await toPlan(mount());
    const backup = screen.getByRole('checkbox', { name: /DOWNLOAD A BACKUP FIRST/ }) as HTMLInputElement;
    expect(backup.checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'APPLY' }));
    await screen.findByText(/2 patches written/);
    expect(m.rig.writeSlots.mock.calls[0]![1]).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'CHECK THE RESULT' }));
    const table = await screen.findByRole('table', { name: 'Loudness after the change' }, { timeout: 5000 });
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(table.textContent).toMatch(/Off by/);
  });

  it('applies without a backup when the box is cleared', async () => {
    const m = await toPlan(mount());
    fireEvent.click(screen.getByRole('checkbox', { name: /DOWNLOAD A BACKUP FIRST/ }));
    fireEvent.click(screen.getByRole('button', { name: 'APPLY' }));
    await waitFor(() => expect(m.rig.writeSlots).toHaveBeenCalled());
    expect(m.rig.writeSlots.mock.calls[0]![1]).toBe(false);
  });

  it('shows the count and CANCEL while measuring, and CANCEL goes back to setup', async () => {
    const m = mount({ rigOverrides: (slot) => slot === 1 });
    fireEvent.click(screen.getByRole('button', { name: 'CONNECT AUDIO' }));
    await screen.findByText(/Listening to/);
    fireEvent.click(screen.getByRole('button', { name: 'START' }));
    await screen.findByText(/Patch 2 of 3/);
    expect(screen.getByText(/Play now/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'SKIP' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'REDO' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'CANCEL' }));
    await screen.findByRole('button', { name: 'START' });
    expect(m.rig.writeSlots).not.toHaveBeenCalled();
  });
});
