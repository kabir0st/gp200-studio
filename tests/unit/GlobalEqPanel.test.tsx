import { describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { GlobalEqPanel } from '@/components/GlobalEqPanel';
import { eqScaleOf } from '@/components/globalEqScale';
import {
  EQ_HIGH_CUT_OFF,
  EQ_LOW_CUT_OFF,
  EQ_SECTIONS,
  GLOBAL_EQ_FLOAT_COUNT,
  GLOBAL_EQ_LEVEL,
} from '@/core/globalEq';
import type { EqSection, GlobalEqState } from '@/core/globalEq';
import type { GlobalEqStatus, UseGlobalEqReturn } from '@/hooks/useGlobalEq';

const sec = (id: EqSection['id']): EqSection => EQ_SECTIONS.find((s) => s.id === id) as EqSection;

function makeState(patch: Record<number, number> = {}, masterOn: boolean | null = true): GlobalEqState {
  const values = new Array<number>(GLOBAL_EQ_FLOAT_COUNT).fill(0);
  const lowCut = sec('lowCut');
  const highCut = sec('highCut');
  values[lowCut.on] = 1;
  values[lowCut.freq] = 80;
  values[highCut.on] = 1;
  values[highCut.freq] = 8000;
  for (const id of ['band1', 'band2', 'band3', 'band4'] as const) {
    const s = sec(id);
    values[s.on] = 1;
    values[s.freq!] = 1000;
    values[s.q!] = 1;
    values[s.gain!] = 0;
  }
  values[sec('band2').freq] = 1500;
  values[sec('band2').gain as number] = 3.5;
  values[sec('band2').q as number] = 2.5;
  values[GLOBAL_EQ_LEVEL] = 60;
  for (const [k, v] of Object.entries(patch)) values[Number(k)] = v;
  return { values, masterOn };
}

function makeEq(over: Partial<UseGlobalEqReturn> = {}): UseGlobalEqReturn {
  return {
    state: makeState(),
    before: null,
    status: 'idle' as GlobalEqStatus,
    message: '',
    pending: false,
    read: vi.fn(() => Promise.resolve()),
    setValue: vi.fn(),
    setMaster: vi.fn(),
    restore: vi.fn(() => Promise.resolve()),
    canRestore: false,
    ...over,
  };
}

const slider = (name: string) => screen.getByLabelText(name) as HTMLInputElement;

describe('GlobalEqPanel', () => {
  it('says plainly that it is not connected and shows nothing editable', () => {
    const eq = makeEq({ state: null });
    render(<GlobalEqPanel connected={false} eq={eq} />);
    expect(screen.getByText(/not connected/i)).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(eq.read).not.toHaveBeenCalled();
  });

  it('states that it is the whole pedal, not a patch, and warns about the ears', () => {
    render(<GlobalEqPanel connected eq={makeEq()} />);
    expect(screen.getByText(/Global EQ · whole pedal/)).toBeTruthy();
    expect(screen.getByText(/Applies to every patch\. Not saved in a patch\./)).toBeTruthy();
    expect(screen.getByText(/does not affect the USB audio output/)).toBeTruthy();
    expect(screen.getByText(/protect your hearing/i)).toBeTruthy();
  });

  it('reads once when connected with nothing loaded, and shows Reading…', () => {
    const eq = makeEq({ state: null, status: 'reading' });
    const { rerender } = render(<GlobalEqPanel connected eq={eq} />);
    rerender(<GlobalEqPanel connected eq={eq} />);
    expect(eq.read).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Reading…')).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
  });

  it('offers a Read button when the read has not happened or failed', () => {
    const eq = makeEq({ state: null, status: 'error', message: 'The pedal did not answer.' });
    render(<GlobalEqPanel connected eq={eq} />);
    expect(screen.getByText('The pedal did not answer.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /read from the pedal/i }));
    expect(eq.read).toHaveBeenCalledTimes(2); // once on show, once by the button
  });

  it('shows the six sections with their names and values in the pedal units', () => {
    render(<GlobalEqPanel connected eq={makeEq()} />);
    for (const name of ['Low Cut', 'Band 1', 'Band 2', 'Band 3', 'Band 4', 'High Cut']) {
      expect(screen.getByRole('region', { name })).toBeTruthy();
    }
    const band2 = within(screen.getByRole('region', { name: 'Band 2' }));
    expect(band2.getByText('1.5 kHz')).toBeTruthy();
    expect(band2.getByText('+3.5 dB')).toBeTruthy();
    expect(band2.getByText('2.50')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Low Cut' })).getByText('80 Hz')).toBeTruthy();
    expect(screen.getByTestId(`value-${GLOBAL_EQ_LEVEL}`).textContent).toBe('60');
  });

  it('sends the right index and value when a slider moves', () => {
    const eq = makeEq();
    render(<GlobalEqPanel connected eq={eq} />);
    const band2 = sec('band2');

    fireEvent.change(slider('Band 2 gain'), { target: { value: '-6.5' } });
    expect(eq.setValue).toHaveBeenLastCalledWith(band2.gain, -6.5);

    const freq = eqScaleOf(band2.freq)!;
    fireEvent.change(slider('Band 2 frequency'), { target: { value: '150' } });
    expect(eq.setValue).toHaveBeenLastCalledWith(band2.freq, freq.toValue(150));
    // the slider is logarithmic: half way is about 632 Hz, not 10 kHz
    expect(freq.toValue(150)).toBeGreaterThan(550);
    expect(freq.toValue(150)).toBeLessThan(700);

    fireEvent.change(slider('Level'), { target: { value: '42' } });
    expect(eq.setValue).toHaveBeenLastCalledWith(GLOBAL_EQ_LEVEL, 42);
  });

  it('steps with the lower and higher buttons and takes an exact value from the box', () => {
    const eq = makeEq();
    render(<GlobalEqPanel connected eq={eq} />);
    const band2 = sec('band2');
    fireEvent.click(screen.getByRole('button', { name: 'Band 2 gain, higher' }));
    expect(eq.setValue).toHaveBeenLastCalledWith(band2.gain, 4);
    fireEvent.click(screen.getByRole('button', { name: 'Band 2 gain, lower' }));
    expect(eq.setValue).toHaveBeenLastCalledWith(band2.gain, 3);

    const box = screen.getByLabelText(/Band 2 gain, exact value/);
    fireEvent.change(box, { target: { value: '-4.2' } });
    expect(eq.setValue).not.toHaveBeenCalledWith(band2.gain, -4.2); // held back until Enter
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(eq.setValue).toHaveBeenLastCalledWith(band2.gain, -4.2);

    const qBox = screen.getByLabelText(/Band 2 Q, exact value/);
    fireEvent.change(qBox, { target: { value: '99' } });
    fireEvent.blur(qBox);
    expect(eq.setValue).toHaveBeenLastCalledWith(band2.q, 10);
  });

  it('gives every slider native keyboard support (range inputs with a spoken value)', () => {
    render(<GlobalEqPanel connected eq={makeEq()} />);
    const gain = slider('Band 2 gain');
    expect(gain.type).toBe('range');
    expect(gain.tabIndex).toBeGreaterThanOrEqual(0);
    expect(gain.getAttribute('aria-valuetext')).toBe('+3.5 dB');
    expect(gain.min).toBe('-20');
    expect(gain.max).toBe('20');
  });

  it('reaches Off at the end of the cut sliders and says Off', () => {
    const lowCut = sec('lowCut');
    const highCut = sec('highCut');
    const eq = makeEq({
      state: makeState({ [lowCut.freq]: EQ_LOW_CUT_OFF, [highCut.freq]: EQ_HIGH_CUT_OFF }),
    });
    render(<GlobalEqPanel connected eq={eq} />);
    expect(within(screen.getByRole('region', { name: 'Low Cut' })).getByText('Off', { selector: 'b' })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'High Cut' })).getByText('Off', { selector: 'b' })).toBeTruthy();
    // Low cut: Off is the bottom of the slider. High cut: the top.
    expect(slider('Low Cut frequency').value).toBe('0');
    expect(slider('High Cut frequency').value).toBe(slider('High Cut frequency').max);

    // one step in from Off is the lowest real frequency
    fireEvent.change(slider('Low Cut frequency'), { target: { value: '1' } });
    expect(eq.setValue).toHaveBeenLastCalledWith(lowCut.freq, 20);

    // and dragging a cut that is on all the way to its end gives Off
    const on = makeEq();
    cleanup();
    render(<GlobalEqPanel connected eq={on} />);
    fireEvent.change(slider('Low Cut frequency'), { target: { value: '0' } });
    expect(on.setValue).toHaveBeenLastCalledWith(lowCut.freq, EQ_LOW_CUT_OFF);
    fireEvent.change(slider('High Cut frequency'), { target: { value: slider('High Cut frequency').max } });
    expect(on.setValue).toHaveBeenLastCalledWith(highCut.freq, EQ_HIGH_CUT_OFF);
  });

  it('switches sections and the master on and off', () => {
    const eq = makeEq({ state: makeState({ [sec('band3').on]: 0 }) });
    render(<GlobalEqPanel connected eq={eq} />);
    const band3 = sec('band3');
    const band1 = sec('band1');

    const sw3 = screen.getByRole('switch', { name: 'Band 3 on/off' });
    expect(sw3.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw3);
    expect(eq.setValue).toHaveBeenLastCalledWith(band3.on, 1);
    fireEvent.click(screen.getByRole('switch', { name: 'Band 1 on/off' }));
    expect(eq.setValue).toHaveBeenLastCalledWith(band1.on, 0);

    // an off section is dimmed but its controls still work
    const dim = screen.getByRole('region', { name: 'Band 3' }).querySelector('[data-dimmed="true"]');
    expect(dim).toBeTruthy();
    fireEvent.change(slider('Band 3 gain'), { target: { value: '2' } });
    expect(eq.setValue).toHaveBeenLastCalledWith(band3.gain, 2);

    fireEvent.click(screen.getByRole('switch', { name: 'Global EQ on/off' }));
    expect(eq.setMaster).toHaveBeenCalledWith(false);
  });

  it('keeps Put back disabled until there is something to put back, then restores', () => {
    const off = makeEq();
    const { unmount } = render(<GlobalEqPanel connected eq={off} />);
    const btn = screen.getByRole('button', { name: /put back the values from before/i }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(screen.getByText(/before this app changed anything this time/)).toBeTruthy();
    unmount();

    const on = makeEq({ canRestore: true });
    render(<GlobalEqPanel connected eq={on} />);
    fireEvent.click(screen.getByRole('button', { name: /put back the values from before/i }));
    expect(on.restore).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Read again' }));
    expect(on.read).toHaveBeenCalledTimes(1);
  });

  it('shows the status messages, and Confirmed only when confirmed', () => {
    const { rerender } = render(<GlobalEqPanel connected eq={makeEq({ status: 'writing', message: 'Sending Band 2 gain.' })} />);
    expect(screen.getByText('Sending Band 2 gain.')).toBeTruthy();
    expect(screen.queryByText('Confirmed on the pedal')).toBeNull();

    rerender(<GlobalEqPanel connected eq={makeEq({ status: 'confirmed', message: 'Read back from the pedal.' })} />);
    expect(screen.getByText('Confirmed on the pedal')).toBeTruthy();
    expect(screen.getByText('Read back from the pedal.')).toBeTruthy();

    rerender(<GlobalEqPanel connected eq={makeEq({ status: 'differs', message: 'The pedal kept 3 dB, not 4 dB.' })} />);
    expect(screen.getByText('The pedal kept 3 dB, not 4 dB.')).toBeTruthy();
    expect(screen.queryByText('Confirmed on the pedal')).toBeNull();

    rerender(<GlobalEqPanel connected eq={makeEq({ status: 'error', message: 'The pedal did not answer.' })} />);
    expect(screen.getByText('The pedal did not answer.')).toBeTruthy();
    expect(screen.queryByText('Confirmed on the pedal')).toBeNull();
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0);
  });
});
