import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { GlobalEqPanel } from '@/components/GlobalEqPanel';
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

const slider = (name: string) => screen.getByRole('slider', { name });
const group = (name: string) => screen.getByRole('group', { name });
const pick = (name: string) => fireEvent.click(within(group(name)).getByRole('button'));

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

  it('shows the six sections with their values in the pedal units, and a point for each on the graph', () => {
    render(<GlobalEqPanel connected eq={makeEq()} />);
    for (const name of ['Low Cut', 'Band 1', 'Band 2', 'Band 3', 'Band 4', 'High Cut']) {
      expect(group(name)).toBeTruthy();
      expect(slider(`${name} point`)).toBeTruthy();
    }
    const band2 = within(group('Band 2'));
    expect(band2.getByText('1.5 kHz')).toBeTruthy();
    expect(band2.getByText('+3.5 dB')).toBeTruthy();
    expect(within(group('Low Cut')).getByText('80 Hz')).toBeTruthy();
    expect(slider('Band 2 point').getAttribute('aria-valuetext')).toBe('1.5 kHz, +3.5 dB, Q 2.50');
    expect(slider('Level').getAttribute('aria-valuetext')).toBe('60');
  });

  it('brings up the dials of the section that is picked', () => {
    render(<GlobalEqPanel connected eq={makeEq()} />);
    expect(slider('Band 1 gain')).toBeTruthy();
    pick('Band 2');
    expect(slider('Band 2 gain').getAttribute('aria-valuetext')).toBe('+3.5 dB');
    expect(slider('Band 2 Q').getAttribute('aria-valuetext')).toBe('2.50');
    expect(screen.queryByRole('slider', { name: 'Band 1 gain' })).toBeNull();
    // a cut has a frequency and nothing else
    pick('High Cut');
    expect(slider('High Cut frequency')).toBeTruthy();
    expect(within(group('High Cut values')).getAllByRole('slider')).toHaveLength(1);
  });

  it('turns a dial by dragging it up and with the keys', () => {
    const eq = makeEq();
    render(<GlobalEqPanel connected eq={eq} />);
    pick('Band 2');
    const band2 = sec('band2');
    const gain = slider('Band 2 gain');
    fireEvent.pointerDown(gain, { pointerId: 1, button: 0, clientY: 100 });
    fireEvent.pointerMove(gain, { pointerId: 1, clientY: 82 }); // a tenth of the travel: 4 dB
    expect(eq.setValue).toHaveBeenLastCalledWith(band2.gain, 7.5);
    fireEvent.pointerUp(gain, { pointerId: 1 });
    vi.mocked(eq.setValue).mockClear();
    fireEvent.pointerMove(gain, { pointerId: 1, clientY: 10 });
    expect(eq.setValue).not.toHaveBeenCalled();

    fireEvent.keyDown(gain, { key: 'ArrowUp' });
    expect(eq.setValue).toHaveBeenLastCalledWith(band2.gain, 4);
    fireEvent.keyDown(gain, { key: 'ArrowDown', shiftKey: true });
    expect(eq.setValue).toHaveBeenLastCalledWith(band2.gain, 3.4);
    fireEvent.doubleClick(gain);
    expect(eq.setValue).toHaveBeenLastCalledWith(band2.gain, 0);
  });

  it('takes a typed value on Enter or on leaving the box, and drops it on Escape', () => {
    const eq = makeEq();
    render(<GlobalEqPanel connected eq={eq} />);
    pick('Band 2');
    const band2 = sec('band2');
    const box = screen.getByLabelText(/Band 2 gain, type a value/) as HTMLInputElement;
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '-4.2' } });
    expect(eq.setValue).not.toHaveBeenCalled(); // held back until Enter
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(eq.setValue).toHaveBeenLastCalledWith(band2.gain, -4.2);

    const qBox = screen.getByLabelText(/Band 2 Q, type a value/);
    fireEvent.focus(qBox);
    fireEvent.change(qBox, { target: { value: '99' } });
    fireEvent.blur(qBox);
    expect(eq.setValue).toHaveBeenLastCalledWith(band2.q, 10);

    vi.mocked(eq.setValue).mockClear();
    const freq = screen.getByLabelText(/Band 2 frequency, type a value/) as HTMLInputElement;
    const outside = vi.fn();
    document.addEventListener('keydown', outside);
    fireEvent.focus(freq);
    fireEvent.change(freq, { target: { value: '77' } });
    fireEvent.keyDown(freq, { key: 'Escape' });
    document.removeEventListener('keydown', outside);
    expect(outside).not.toHaveBeenCalled(); // or the dialog around it would close
    fireEvent.focus(freq);
    fireEvent.blur(freq); // looking is not changing
    expect(eq.setValue).not.toHaveBeenCalled();
    expect(freq.value).toBe('1.5 kHz');
  });

  it('says Off for a cut that is off, and can be told to be', () => {
    const lowCut = sec('lowCut');
    const highCut = sec('highCut');
    const eq = makeEq({ state: makeState({ [lowCut.freq]: EQ_LOW_CUT_OFF, [highCut.freq]: EQ_HIGH_CUT_OFF }) });
    render(<GlobalEqPanel connected eq={eq} />);
    expect(within(group('Low Cut')).getByText('Off')).toBeTruthy();
    expect(within(group('High Cut')).getByText('Off')).toBeTruthy();
    expect(slider('Low Cut point').getAttribute('aria-valuetext')).toBe('Off');
    pick('Low Cut');
    // one step in from Off is the lowest real frequency
    fireEvent.keyDown(slider('Low Cut frequency'), { key: 'ArrowUp' });
    expect(eq.setValue).toHaveBeenLastCalledWith(lowCut.freq, 20);
    pick('High Cut');
    const box = screen.getByLabelText(/High Cut frequency, type a value/);
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '5k' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(eq.setValue).toHaveBeenLastCalledWith(highCut.freq, 5000);
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'OFF' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(eq.setValue).toHaveBeenLastCalledWith(highCut.freq, EQ_HIGH_CUT_OFF);
  });

  it('switches sections and the master on and off', () => {
    const eq = makeEq({ state: makeState({ [sec('band3').on]: 0 }) });
    render(<GlobalEqPanel connected eq={eq} />);
    const sw3 = screen.getByRole('switch', { name: 'Band 3 on/off' });
    expect(sw3.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw3);
    expect(eq.setValue).toHaveBeenLastCalledWith(sec('band3').on, 1);
    fireEvent.click(screen.getByRole('switch', { name: 'Band 1 on/off' }));
    expect(eq.setValue).toHaveBeenLastCalledWith(sec('band1').on, 0);

    // a section that is off can still be set up
    expect(slider('Band 3 point').getAttribute('aria-valuetext')).toContain('switched off');
    pick('Band 3');
    fireEvent.keyDown(slider('Band 3 gain'), { key: 'ArrowUp' });
    expect(eq.setValue).toHaveBeenLastCalledWith(sec('band3').gain, 0.5);

    fireEvent.click(screen.getByRole('switch', { name: 'Global EQ on/off' }));
    expect(eq.setMaster).toHaveBeenCalledWith(false);
  });

  it('says when the whole EQ is off, and mentions a shelf that only the maker\u2019s editor shows', () => {
    const { rerender } = render(<GlobalEqPanel connected eq={makeEq({ state: makeState({}, false) })} />);
    expect(screen.getByText('EQ is off')).toBeTruthy();
    expect(screen.queryByText(/low shelf/)).toBeNull();
    rerender(<GlobalEqPanel connected eq={makeEq({ state: makeState({ 3: 1 }) })} />);
    expect(screen.getByText('EQ is on')).toBeTruthy();
    expect(screen.getByText(/low shelf switched on/)).toBeTruthy();
  });

  it('keeps Put back disabled until there is something to put back, then restores', () => {
    const off = makeEq();
    const { unmount } = render(<GlobalEqPanel connected eq={off} />);
    const btn = screen.getByRole('button', { name: /put back the values from before/i }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toMatch(/before this app changed anything this time/);
    expect(screen.queryByTestId('eq-ghost')).toBeNull();
    unmount();

    const on = makeEq({ canRestore: true, before: makeState() });
    render(<GlobalEqPanel connected eq={on} />);
    expect(screen.getByTestId('eq-ghost')).toBeTruthy(); // the curve from before, to compare with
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
