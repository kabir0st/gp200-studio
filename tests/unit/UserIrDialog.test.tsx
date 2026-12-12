import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { UserIrDialog } from '@/components/UserIrDialog';
import type { UserIrSlotInfo, UserIrUploadOptions, UserIrUploadResult } from '@/core/userIrDevice';
import { makeWav } from '../support/wavBuilder';
import { convolve, generatePluck, renderIrPreview, PREVIEW_PEAK, PLUCK_PEAK } from '@/lib/irPreview';

afterEach(() => cleanup());

function decay(n: number, amp = 0.8): number[] {
  return Array.from({ length: n }, (_, i) => (i === 0 ? amp : amp * Math.exp(-i / 60) * Math.sin(i / 3)));
}

function wavFile(name: string, spec: Parameters<typeof makeWav>[0]): File {
  return new File([makeWav(spec) as BlobPart], name, { type: 'audio/wav' });
}

function slotList(occupied: Record<number, string> = { 1: 'Marshall 4x12' }): UserIrSlotInfo[] {
  return Array.from({ length: 20 }, (_, slot) => {
    const name = occupied[slot];
    return { slot, name: name ?? 'User IR', flag: name ? 0 : 1, empty: !name };
  });
}

const ok: UserIrUploadResult = { status: 'done', message: 'Loaded and checked.', nameNow: 'Cab', nameBefore: null };

type UploadFn = (slot: number, name: string, samples: Int32Array, options: UserIrUploadOptions) => Promise<UserIrUploadResult>;

async function mount(opts: {
  connected?: boolean;
  slots?: UserIrSlotInfo[];
  readSlots?: () => Promise<UserIrSlotInfo[]>;
  upload?: UploadFn;
  onClose?: () => void;
} = {}) {
  const readSlots = vi.fn(opts.readSlots ?? (() => Promise.resolve(opts.slots ?? slotList())));
  const upload = vi.fn<UploadFn>(opts.upload ?? (() => Promise.resolve(ok)));
  const onClose = opts.onClose ?? vi.fn();
  const utils = render(
    <UserIrDialog open onClose={onClose} connected={opts.connected ?? true} readSlots={readSlots} upload={upload} />,
  );
  await waitFor(() => expect(screen.queryByText(/Reading the pedal/)).toBeNull());
  return { readSlots, upload, onClose, ...utils };
}

const fileInput = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;

async function pick(file: File) {
  await act(async () => {
    fireEvent.change(fileInput(), { target: { files: [file] } });
  });
  await waitFor(() => expect(screen.queryByText('Reading...')).toBeNull());
}

const goodFile = () => wavFile('Fender_Twin-Cab.wav', { samples: decay(1024) });
const uploadButton = () => screen.getByRole('button', { name: /^(Load into|Replace)/ }) as HTMLButtonElement;

describe('UserIrDialog: file', () => {
  it('summarises a good file: rate, length, resampling', async () => {
    await mount();
    await pick(wavFile('cab.wav', { rate: 48000, samples: decay(1200) }));
    const summary = screen.getByRole('region', { name: 'What will be written' });
    expect(within(summary).getByText('cab.wav')).toBeTruthy();
    expect(within(summary).getByText(/48000 Hz, 16-bit, 1 channel, 25\.0 ms/)).toBeTruthy();
    expect(within(summary).getByText('1024 samples at 44100 Hz (23.2 ms)')).toBeTruthy();
    expect(within(summary).getByText(/Resampled from 48000 Hz to 44100 Hz/)).toBeTruthy();
    expect(screen.getAllByRole('img').length).toBe(2);
  });

  it('shows a plain error for a bad file and keeps the previous good one', async () => {
    await mount();
    await pick(goodFile());
    expect(screen.getByDisplayValue('Fender Twin Cab')).toBeTruthy();
    await pick(new File([new Uint8Array(40)], 'broken.wav'));
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toMatch(/Pick another file/);
    expect(screen.getByDisplayValue('Fender Twin Cab')).toBeTruthy();
  });

  it('asks for a channel only when the file has two or more', async () => {
    await mount();
    await pick(goodFile());
    expect(screen.queryByLabelText(/Channel/)).toBeNull();
    const stereo = decay(600).flatMap((v) => [v, v / 2]);
    await pick(wavFile('stereo.wav', { channels: 2, samples: stereo }));
    const select = screen.getByLabelText(/Channel/) as HTMLSelectElement;
    expect(select.value).toBe('left');
    fireEvent.change(select, { target: { value: 'mix' } });
    expect(screen.getByText(/Mixed all 2 channels together/)).toBeTruthy();
  });

  it('says what is cut off for a long file, and the fade option changes it', async () => {
    await mount();
    await pick(wavFile('long.wav', { samples: decay(3000) }));
    expect(screen.getByText(/Only the first 23\.2 ms fit/)).toBeTruthy();
    expect(screen.getByText(/short fade-out avoids a click/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Soft fade-out when the end is cut off'));
    expect(screen.queryByText(/short fade-out avoids a click/)).toBeNull();
  });

  it('sanitises the name, counts characters and limits it to 15', async () => {
    await mount();
    await pick(wavFile('Mésa Boogie Rectifier 4x12 Ünit.wav', { samples: decay(1024) }));
    const input = screen.getByLabelText(/Name/) as HTMLInputElement;
    expect(input.value).toMatch(/^[\x20-\x7E]+$/);
    expect(input.value.length).toBeLessThanOrEqual(15);
    fireEvent.change(input, { target: { value: 'Abc ÄÖ defghijklmnopqrstu' } });
    expect(input.value).toBe('Abc  defghijklm');
    expect(screen.getByText(/\d+\/15 characters/)).toBeTruthy();
  });

  it('disables loading and says why for a silent file', async () => {
    await mount();
    await pick(wavFile('quiet.wav', { samples: new Array(1024).fill(0) }));
    expect(screen.getByText(/The file is silent/)).toBeTruthy();
    expect(uploadButton().disabled).toBe(true);
    expect(screen.getByText(/silent, so there is nothing to load/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hear it' })).toBeNull();
  });
});

describe('UserIrDialog: make it louder', () => {
  const quietFile = () => wavFile('quiet.wav', { samples: decay(1024, 0.1) });
  const louder = () => screen.getByRole('checkbox', { name: /Make it louder/ }) as HTMLInputElement;

  it('points out a quiet IR, changes nothing until chosen, then shows and applies the dB', async () => {
    const { upload } = await mount();
    await pick(quietFile());
    expect(louder().checked).toBe(false);
    const note = screen.getByText(/This IR is quiet/).closest('p')!;
    expect(note.textContent).toMatch(/add \d+\.\d dB/);
    const summary = screen.getByRole('region', { name: 'What will be written' });
    expect(within(summary).queryByText(/Made louder/)).toBeNull();
    await act(async () => { fireEvent.click(louder()); });
    expect(louder().checked).toBe(true);
    expect(within(summary).getByText(/Made louder by \d+\.\d dB so the highest peak just fits/)).toBeTruthy();
    expect(screen.queryByText(/This IR is quiet/)).toBeNull();
    await act(async () => { fireEvent.click(uploadButton()); });
    await waitFor(() => expect(upload).toHaveBeenCalled());
    const samples = upload.mock.calls[0][2];
    expect(Math.max(...Array.from(samples, Math.abs))).toBe(0x7FFFFF);
  });

  it('sends the quiet IR unchanged when the option is left off', async () => {
    const { upload } = await mount();
    await pick(quietFile());
    await act(async () => { fireEvent.click(uploadButton()); });
    await waitFor(() => expect(upload).toHaveBeenCalled());
    const peak = Math.max(...Array.from(upload.mock.calls[0][2], Math.abs));
    expect(peak).toBeLessThan(0x800000 * 0.11);
  });

  it('shows no quiet note for a loud IR and disables the option when there is no room', async () => {
    await mount();
    await pick(wavFile('loud.wav', { samples: decay(1024, 1.0) }));
    expect(screen.queryByText(/This IR is quiet/)).toBeNull();
    expect(louder().disabled).toBe(true);
  });

  it('turns the option off again when another file is picked', async () => {
    await mount();
    await pick(quietFile());
    await act(async () => { fireEvent.click(louder()); });
    await pick(wavFile('other.wav', { samples: decay(1024, 0.1) }));
    expect(louder().checked).toBe(false);
  });
});

describe('UserIrDialog: slots', () => {
  it('lists 20 slots, marks empty ones and preselects the first empty', async () => {
    await mount({ slots: slotList({ 0: 'Slot A', 1: 'Marshall 4x12' }) });
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(20);
    expect(radios[1].getAttribute('aria-label')).toBe('Slot 2, Marshall 4x12');
    expect(radios[2].getAttribute('aria-label')).toBe('Slot 3, User IR, empty');
    expect(radios[2].getAttribute('aria-checked')).toBe('true');
    expect(radios.filter((r) => r.getAttribute('aria-checked') === 'true')).toHaveLength(1);
    expect(screen.getByText('Slot 3 is free.')).toBeTruthy();
  });

  it('preselects nothing when every slot is used', async () => {
    const all = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [i, `Cab ${i}`]));
    await mount({ slots: slotList(all) });
    expect(screen.getAllByRole('radio').every((r) => r.getAttribute('aria-checked') === 'false')).toBe(true);
    await pick(goodFile());
    expect(uploadButton().disabled).toBe(true);
    expect(screen.getByText('Choose a slot to load into.')).toBeTruthy();
  });

  it('moves the selection with the arrow keys', async () => {
    await mount();
    const radios = screen.getAllByRole('radio');
    fireEvent.keyDown(radios[0], { key: 'ArrowDown' });
    expect(screen.getAllByRole('radio')[1].getAttribute('aria-checked')).toBe('true');
  });

  it('shows a retry when the pedal does not answer, and recovers', async () => {
    const readSlots = vi.fn()
      .mockRejectedValueOnce(new Error('no answer'))
      .mockResolvedValue(slotList());
    await mount({ readSlots });
    expect(screen.getByRole('alert').textContent).toMatch(/did not answer/);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(20));
  });

  it('warns about replacing and gates the button behind a checkbox', async () => {
    await mount();
    await pick(goodFile());
    fireEvent.click(screen.getByRole('radio', { name: /Slot 2,/ }));
    const note = screen.getByRole('note');
    expect(note.textContent).toContain('Slot 2 "Marshall 4x12" will be replaced');
    expect(note.textContent).toContain('cannot be recovered');
    const btn = uploadButton();
    expect(btn.textContent).toBe('Replace "Marshall 4x12" in slot 2');
    expect(btn.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('I understand the old IR in slot 2 is gone for good'));
    expect(uploadButton().disabled).toBe(false);
    // moving to another slot asks again
    fireEvent.click(screen.getByRole('radio', { name: /Slot 3,/ }));
    expect(uploadButton().textContent).toBe('Load into slot 3');
    expect(uploadButton().disabled).toBe(false);
  });

  it('disables loading with a message when the pedal is not connected', async () => {
    await mount({ connected: false });
    await pick(goodFile());
    expect(uploadButton().disabled).toBe(true);
    expect(screen.getByText(/pedal is not connected/)).toBeTruthy();
  });
});

describe('UserIrDialog: upload', () => {
  it('uploads with the chosen slot, name and samples, then shows success and refreshes the slots', async () => {
    const { upload, readSlots } = await mount();
    await pick(goodFile());
    fireEvent.click(uploadButton());
    await screen.findByText('Loaded and checked.');
    expect(upload).toHaveBeenCalledTimes(1);
    const [slot, name, samples] = upload.mock.calls[0];
    expect(slot).toBe(0);
    expect(name).toBe('Fender Twin Cab');
    expect(samples).toBeInstanceOf(Int32Array);
    expect(samples.length).toBe(1024);
    expect(screen.getByRole('status').textContent).toMatch(/Loaded/);
    await waitFor(() => expect(readSlots).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Load another' }));
    expect(screen.getByRole('button', { name: 'Choose WAV file' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: /Slot 1,/ })).toBeTruthy();
  });

  it('shows progress, blocks closing and calls abort on Cancel', async () => {
    let release: (r: UserIrUploadResult) => void = () => undefined;
    let signal: AbortSignal | undefined;
    const upload: UploadFn = (_s, _n, _x, o) => {
      signal = o.signal;
      o.onProgress?.(3, 10);
      return new Promise((resolve) => { release = resolve; });
    };
    const onClose = vi.fn();
    await mount({ upload, onClose });
    await pick(goodFile());
    fireEvent.click(uploadButton());
    const bar = await screen.findByRole('progressbar');
    expect(bar.getAttribute('aria-valuenow')).toBe('30');
    // closing is blocked: X disabled, Esc ignored, backdrop ignored
    expect((screen.getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: /Slot 1,/ }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      release({ status: 'cancelled', message: 'Stopped before the end.', nameNow: null, nameBefore: null });
    });
    expect((await screen.findByRole('alert')).textContent).toContain('Stopped before the end.');
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]);
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps Cancel enabled until the last frame has been sent', async () => {
    let progress: UserIrUploadOptions['onProgress'];
    const upload: UploadFn = (_s, _n, _x, o) => { progress = o.onProgress; return new Promise(() => undefined); };
    await mount({ upload });
    await pick(goodFile());
    fireEvent.click(uploadButton());
    await screen.findByRole('progressbar');
    act(() => progress?.(9, 10));
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(false);
    act(() => progress?.(10, 10));
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([
    ['failed', 'alert', 'The pedal said no.', /Not loaded/],
    ['cancelled', 'alert', 'Cancelled by you.', /Cancelled/],
    ['done-unchecked', 'status', 'Loaded, but the name did not read back.', /not double-checked/],
  ] as const)('shows the %s result in a %s box', async (status, role, message, heading) => {
    await mount({ upload: () => Promise.resolve({ status, message, nameNow: null, nameBefore: null }) });
    await pick(goodFile());
    fireEvent.click(uploadButton());
    const box = await screen.findByRole(role);
    expect(box.textContent).toContain(message);
    expect(box.textContent).toMatch(heading);
  });

  it('treats a thrown upload as a failure the player can read', async () => {
    await mount({ upload: () => Promise.reject(new Error('boom')) });
    await pick(goodFile());
    fireEvent.click(uploadButton());
    expect((await screen.findByRole('alert')).textContent).toMatch(/unexpected problem/);
  });
});

describe('UserIrDialog: hear it', () => {
  it('has no Hear it button when the browser has no audio', async () => {
    await mount();
    await pick(goodFile());
    expect(screen.queryByRole('button', { name: 'Hear it' })).toBeNull();
  });

  it('shows Hear it when AudioContext exists', async () => {
    vi.stubGlobal('AudioContext', class {});
    try {
      await mount();
      await pick(goodFile());
      expect(screen.getByRole('button', { name: 'Hear it' })).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('irPreview helpers', () => {
  it('makes a finite, bounded, repeatable pluck of about two seconds', () => {
    const a = generatePluck();
    expect(a.length).toBe(88200);
    let peak = 0;
    for (const v of a) {
      expect(Number.isFinite(v)).toBe(true);
      peak = Math.max(peak, Math.abs(v));
    }
    expect(peak).toBeCloseTo(PLUCK_PEAK, 5);
    expect(generatePluck()).toEqual(a);
  });

  it('convolves correctly', () => {
    const out = convolve(new Float32Array([1, 0.5]), new Float32Array([1, 1, 1]));
    expect(Array.from(out)).toEqual([1, 1.5, 1.5, 0.5]);
  });

  it('renders a bounded preview even for a full-scale IR, and stays silent for a silent one', () => {
    const loud = new Int32Array(1024).fill(0x7FFFFF);
    const out = renderIrPreview(loud);
    let peak = 0;
    for (const v of out) {
      expect(Number.isFinite(v)).toBe(true);
      peak = Math.max(peak, Math.abs(v));
    }
    expect(peak).toBeLessThanOrEqual(PREVIEW_PEAK + 1e-6);
    expect(renderIrPreview(new Int32Array(1024)).every((v) => v === 0)).toBe(true);
  });
});
