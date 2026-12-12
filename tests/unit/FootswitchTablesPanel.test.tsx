import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FootswitchTablesPanel } from '@/components/FootswitchTablesPanel';
import type { FsModeIndex, FsTables, FsWriteResult } from '@/core/footswitchTables';

const PATCH = [10, 10, 9, 9, 1, 5, 8, 7, 13, 0, 14, 0, 15, 0, 16, 0, 0, 0, 0, 21];
const STOMP = [12, 10, 11, 9, 1, 5, 2, 7, 3, 20, 4, 0, 23, 10, 24, 9, 0, 0, 0, 0];
const USER = new Array<number>(20).fill(0);

function makeTables(
  active: FsModeIndex | null = 1,
  overrides: Partial<Record<FsModeIndex, number[]>> = {},
): FsTables {
  const codes = { 0: PATCH, 1: STOMP, 2: USER, ...overrides };
  const table = (mode: FsModeIndex) => ({
    mode,
    payload: new Uint8Array(codes[mode]),
    codes: [...codes[mode]],
  });
  return { tables: { 0: table(0), 1: table(1), 2: table(2) }, activeMode: active };
}

async function mount(opts: {
  tables?: FsTables;
  write?: (...args: never[]) => Promise<FsWriteResult>;
} = {}) {
  const tables = opts.tables ?? makeTables();
  const read = vi.fn(() => Promise.resolve(tables));
  const write = vi.fn(opts.write ?? (() => Promise.resolve({
    ok: true, tables, notLanded: [], rolledBack: null, message: '',
  } as FsWriteResult)));
  render(<FootswitchTablesPanel connected read={read} write={write} />);
  await screen.findByLabelText('FS1 tap action');
  return { read, write };
}

const select = (name: string) => screen.getByLabelText(name) as HTMLSelectElement;

describe('FootswitchTablesPanel', () => {
  it('asks to connect and shows no controls when not connected', () => {
    const read = vi.fn();
    render(<FootswitchTablesPanel connected={false} read={read} write={vi.fn()} />);
    expect(screen.getByText('Connect your GP-200 to see and edit its footswitches')).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it('loads the tables, starts on the active mode and names the actions', async () => {
    await mount();
    expect(screen.getByText('The pedal is in Stomp mode now')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Stomp' }).getAttribute('aria-checked')).toBe('true');
    expect(select('FS1 tap action').selectedOptions[0].textContent).toBe('Patch -');
    expect(select('FS3 hold action').selectedOptions[0].textContent).toBe('Looper');
    for (const pair of ['FS1 + FS5', 'FS5 + FS6', 'FS6 + FS7', 'FS7 + FS8']) {
      expect(select(`${pair} action`)).toBeTruthy();
    }
    expect(screen.queryByLabelText('FS2 + FS6 action')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Patch' }));
    expect(select('FS1 tap action').selectedOptions[0].textContent).toBe('Bank -');
    expect(select('FS7 + FS8 action').selectedOptions[0].textContent).toBe('Midi');
  });

  it('shows a Retry when the pedal does not answer', async () => {
    const read = vi
      .fn()
      .mockRejectedValueOnce(new Error('The pedal did not answer.'))
      .mockResolvedValueOnce(makeTables());
    render(<FootswitchTablesPanel connected read={read} write={vi.fn()} />);
    expect((await screen.findByRole('alert')).textContent).toContain('The pedal did not answer.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByLabelText('FS1 tap action');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('marks a changed row, enables Apply and sends exactly the diff', async () => {
    const { write } = await mount();
    const apply = () => screen.getByRole('button', { name: /^Apply/ }) as HTMLButtonElement;
    expect(apply().disabled).toBe(true);
    fireEvent.change(select('FS3 hold action'), { target: { value: '7' } });
    expect(apply().textContent).toBe('Apply 1 change');
    expect(apply().disabled).toBe(false);
    const row = screen.getByRole('group', { name: 'FS3' });
    expect(row.getAttribute('data-changed')).toBe('true');
    expect(within(row).getByText('Changed (was Looper)')).toBeTruthy();
    expect(screen.getByText('Unapplied changes are lost if you discard them when closing this.')).toBeTruthy();
    fireEvent.click(apply());
    await screen.findByText('Written to the pedal and read back identical');
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]).toEqual([[{ mode: 1, record: 5, from: 5, to: 7 }], undefined]);
  });

  it('disables the controls while writing', async () => {
    let finish: (r: FsWriteResult) => void = () => {};
    const tables = makeTables();
    await mount({
      tables,
      write: () => new Promise<FsWriteResult>((resolve) => { finish = resolve; }),
    });
    fireEvent.change(select('FS1 tap action'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: /^Apply/ }));
    await screen.findByText('Writing to the pedal... then reading it back');
    expect(select('FS1 tap action').matches(':disabled')).toBe(true);
    finish({ ok: true, tables, notLanded: [], rolledBack: null, message: '' });
    await screen.findByText('Written to the pedal and read back identical');
    expect(select('FS1 tap action').matches(':disabled')).toBe(false);
  });

  it('discard puts the draft back to what the pedal holds', async () => {
    await mount();
    fireEvent.change(select('FS1 tap action'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(select('FS1 tap action').selectedOptions[0].textContent).toBe('Patch -');
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('on failure names what did not land and shows what the pedal really holds', async () => {
    const real = makeTables();
    const { write } = await mount({
      write: () => Promise.resolve({
        ok: false,
        tables: real,
        notLanded: [{ mode: 1, record: 5, from: 5, to: 7 }],
        rolledBack: true,
        message: 'The pedal did not keep the change.',
      }),
    });
    fireEvent.change(select('FS3 hold action'), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: /^Apply/ }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The pedal did not keep the change.');
    expect(alert.textContent).toContain('Stomp FS3 HOLD: wanted Tuner, pedal has Looper');
    expect(alert.textContent).toContain('put back');
    expect(select('FS3 hold action').selectedOptions[0].textContent).toBe('Looper');
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1]).toEqual([[{ mode: 1, record: 5, from: 5, to: 7 }], undefined]);
  });

  it('keeps an unknown code and leaves it out of the edits', async () => {
    const odd = [...STOMP];
    odd[0] = 0x16;
    const { write } = await mount({ tables: makeTables(1, { 1: odd }) });
    expect(select('FS1 tap action').selectedOptions[0].textContent).toBe('Unknown (0x16)');
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(select('FS2 tap action'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: /^Apply/ }));
    await screen.findByText('Written to the pedal and read back identical');
    const edits = write.mock.calls[0][0] as Array<{ record: number }>;
    expect(edits.map((e) => e.record)).toEqual([2]);
  });

  it('holds a mode switch as a pending change until Apply', async () => {
    const { write } = await mount();
    expect(screen.queryByRole('button', { name: 'Use Stomp mode on the pedal' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'User' }));
    fireEvent.click(screen.getByRole('button', { name: 'Use User mode on the pedal' }));
    expect(screen.getByText('Pending: switch the pedal to User mode')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Apply 1 change' })).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 change' }));
    await screen.findByText('Written to the pedal and read back identical');
    expect(write.mock.calls[0]).toEqual([[], 2]);
  });

  it('moves between modes with the arrow keys', async () => {
    await mount();
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Stomp' }), { key: 'ArrowRight' });
    expect(screen.getByRole('radio', { name: 'User' }).getAttribute('aria-checked')).toBe('true');
  });
});
