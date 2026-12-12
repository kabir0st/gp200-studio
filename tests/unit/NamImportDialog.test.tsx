import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NamImportDialog } from '@/components/NamImportDialog';
import type { ToneSlot } from '@/core/toneSlots';
import type { SnapToneUploadOptions, SnapToneUploadResult } from '@/core/snaptoneDevice';

vi.setConfig({ testTimeout: 30000 });

const mocks = vi.hoisted(() => ({
  describeNamFile: vi.fn(),
  importNam: vi.fn(),
  decodeUserAudio: vi.fn(),
  player: {
    setSignals: vi.fn(), play: vi.fn(), stop: vi.fn(), setLoudnessMatch: vi.fn(),
    setVolume: vi.fn(), dispose: vi.fn(), playing: false,
  },
}));

vi.mock('@/core/namImport/pipeline', () => ({ describeNamFile: mocks.describeNamFile }));
vi.mock('@/core/namImport/client', () => ({ importNam: mocks.importNam }));
vi.mock('@/core/namImport/guitarSample', () => ({ decodeUserAudio: mocks.decodeUserAudio }));
vi.mock('@/core/namImport/player', () => ({ createAbPlayer: () => mocks.player }));

const blob = new Uint8Array([1, 2, 3]);
const importResult = {
  description: {},
  blob,
  previews: { rate: 48000, dry: new Float32Array(4), nam: new Float32Array(4), pedal: new Float32Array(4) },
  warnings: ['The loud setting is very different.'],
  quality: {
    levels: [
      { name: 'clean', peakDb: -30, esrDb: -20, levelDb: 0.5, verdict: 'close' },
      { name: 'crunch', peakDb: -15, esrDb: -10, levelDb: -1, verdict: 'roughly like' },
      { name: 'loud', peakDb: -3, esrDb: -2, levelDb: 3, verdict: 'very different' },
    ],
    sentence: 'In our model the fitted SnapTone is only roughly like the NAM.',
  },
};

const good = { name: 'Plexi', architecture: 'A2 WaveNet, standard size', summary: 'x', sampleRate: 48000, usable: true, reasonIfNot: null, notes: ['It is an approximation.'] };
const bad = { name: 'Lstm thing', architecture: 'LSTM', summary: 'x', sampleRate: 48000, usable: false, reasonIfNot: 'LSTM models are not supported.', notes: [] };

function slotList(filled: Record<number, string> = { 1: 'Old Tone' }): ToneSlot[] {
  return Array.from({ length: 10 }, (_, slot) => ({
    slot, name: filled[slot] ?? 'SnapTone', filled: slot in filled,
  }));
}

const ok: SnapToneUploadResult = { status: 'done', message: 'Sent to slot 1 as "Plexi".', nameNow: 'Plexi', nameBefore: null };
type UploadFn = (slot: number, name: string, blob: Uint8Array, o: SnapToneUploadOptions) => Promise<SnapToneUploadResult>;

beforeEach(() => {
  mocks.importNam.mockReset();
  mocks.describeNamFile.mockReset();
  vi.stubGlobal('AudioContext', class { sampleRate = 48000; close() { return Promise.resolve(); } });
  mocks.describeNamFile.mockReturnValue(good);
  mocks.importNam.mockResolvedValue(importResult);
  mocks.player.playing = false;
  Object.values(mocks.player).forEach((f) => typeof f === 'function' && (f as ReturnType<typeof vi.fn>).mockClear());
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function mount(opts: { connected?: boolean; slots?: ToneSlot[]; upload?: UploadFn } = {}) {
  const readSlots = vi.fn(() => Promise.resolve(opts.slots ?? slotList()));
  const upload = vi.fn<UploadFn>(opts.upload ?? (() => Promise.resolve(ok)));
  render(<NamImportDialog open onClose={vi.fn()} connected={opts.connected ?? true} readSlots={readSlots} upload={upload} />);
  if (opts.connected !== false) await waitFor(() => expect(screen.queryByText(/Reading the pedal/)).toBeNull());
  return { readSlots, upload };
}

async function pick(name = 'Plexi_Lead.nam') {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="NAM file"]')!;
  const file = new File(['{}'], name, { type: 'application/json' });
  await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
  await waitFor(() => expect(screen.queryByRole('progressbar', { name: 'Preparing progress' })).toBeNull());
}

const sendButton = () => screen.getByRole('button', { name: 'Send to pedal' }) as HTMLButtonElement;

describe('NamImportDialog', () => {
  it('describes the file, prepares it and shows the listening part with the honest text', async () => {
    await mount();
    await pick();
    const what = screen.getByRole('region', { name: 'What this file is' });
    expect(within(what).getByText('Plexi')).toBeTruthy();
    expect(within(what).getByText('A2 WaveNet, standard size')).toBeTruthy();
    expect(within(what).getByText('Yes')).toBeTruthy();
    expect(mocks.importNam).toHaveBeenCalledTimes(1);
    const listen = screen.getByRole('region', { name: 'Listen' });
    expect(listen.textContent).toMatch(/does not run NAM files/);
    expect(listen.textContent).toMatch(/approximation/);
    expect(within(listen).getByText(/only roughly like the NAM/)).toBeTruthy();
    expect(within(listen).getByRole('table')).toBeTruthy();
    expect(within(listen).getByText('The loud setting is very different.')).toBeTruthy();
    expect(screen.getByDisplayValue('Plexi Lead')).toBeTruthy();
  });

  it('blocks a file that cannot be used, with the reason', async () => {
    mocks.describeNamFile.mockReturnValue(bad);
    await mount();
    await pick('lstm.nam');
    expect(screen.getByText(/No: LSTM models are not supported/)).toBeTruthy();
    expect(mocks.importNam).not.toHaveBeenCalled();
    expect(sendButton().disabled).toBe(true);
    expect(screen.getByText(/cannot be used/)).toBeTruthy();
  });

  it('labels the listening buttons and plays through the player', async () => {
    await mount();
    await pick();
    for (const label of ['Original NAM', 'What the pedal will get', 'Dry guitar']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }
    expect(screen.getByRole('checkbox', { name: /Match the loudness/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Use my own audio file' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'What the pedal will get' }));
    expect(mocks.player.play).toHaveBeenCalledWith('pedal');
    expect((screen.getByRole('button', { name: 'What the pedal will get' })).getAttribute('aria-pressed')).toBe('true');
  });

  it('lists 10 slots with bank, name and state, preferring an empty one', async () => {
    await mount({ slots: slotList({ 0: 'Taken' }) });
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(10);
    expect(radios[0].getAttribute('aria-label')).toBe('Slot 1, AMP bank, Taken, in use');
    expect(radios[5].getAttribute('aria-label')).toBe('Slot 6, DST bank, SnapTone, empty');
    expect(radios[1].getAttribute('aria-checked')).toBe('true');
  });

  it('asks for confirmation only for a slot in use, naming it', async () => {
    const { upload } = await mount();
    await pick();
    // default selection is the first empty slot (slot 1 holds "Old Tone", slot 0 is empty)
    expect(screen.queryByRole('checkbox', { name: /gone for good/ })).toBeNull();
    expect(sendButton().disabled).toBe(false);
    fireEvent.click(screen.getByRole('radio', { name: /^Slot 2,/ }));
    const note = screen.getByRole('note');
    expect(note.textContent).toMatch(/Slot 2 \(AMP bank\) holds a SnapTone called "Old Tone"/);
    expect(note.textContent).toMatch(/lost and cannot be restored/);
    expect(sendButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /"Old Tone" in slot 2 is gone for good/ }));
    expect(sendButton().disabled).toBe(false);
    expect(upload).not.toHaveBeenCalled();
  });

  it('sends the right slot, name and blob, shows the result and refreshes the slots', async () => {
    const { upload, readSlots } = await mount();
    await pick();
    fireEvent.click(screen.getByRole('radio', { name: /^Slot 7,/ }));
    fireEvent.change(screen.getByLabelText(/Name:/), { target: { value: 'My Plexi' } });
    await act(async () => { fireEvent.click(sendButton()); });
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(upload.mock.calls[0][0]).toBe(6);
    expect(upload.mock.calls[0][1]).toBe('My Plexi');
    expect(upload.mock.calls[0][2]).toBe(blob);
    await waitFor(() => expect(screen.getByText('Sent to slot 1 as "Plexi".')).toBeTruthy());
    expect(readSlots.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('shows a failed result in an alert', async () => {
    await mount({ upload: () => Promise.resolve({ status: 'failed', message: 'The pedal did not confirm.', nameNow: null, nameBefore: null }) });
    await pick();
    await act(async () => { fireEvent.click(sendButton()); });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Not sent/);
    expect(alert.textContent).toMatch(/did not confirm/);
  });

  it('works up to listening without a pedal, and says why sending is off', async () => {
    const { readSlots } = await mount({ connected: false });
    await pick();
    expect(screen.getByRole('region', { name: 'Listen' })).toBeTruthy();
    expect(readSlots).not.toHaveBeenCalled();
    expect(sendButton().disabled).toBe(true);
    expect(screen.getByText(/pedal is not connected. Connect it/)).toBeTruthy();
  });

  it('has named close and send controls', async () => {
    await mount();
    expect(screen.getAllByRole('button', { name: 'Close' }).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Choose NAM file' })).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: 'SnapTone slot' })).toBeTruthy();
  });
});
