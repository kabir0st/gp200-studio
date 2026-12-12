import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '@/App';
import { AudioEngineProvider } from '@/components/AudioEngineProvider';
import { PRSTEncoder } from '@/core/PRSTEncoder';
import { createDefaultPreset } from '@/core/defaultPreset';
import { downloadBlob } from '@/lib/download';
import { FakePedal } from '../support/fakePedal';

vi.mock('@/lib/download', () => ({ downloadBlob: vi.fn() }));
const downloads = vi.mocked(downloadBlob);

// The App's own write flows, driven through its buttons against a simulated
// pedal. useMidiDevice.test.ts covers the pedal side of each in more detail.

// Each of these plays out up to a minute of pedal time over the full App.
vi.setConfig({ testTimeout: 60000 });

let pedal: FakePedal;

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  pedal = new FakePedal();
  Object.defineProperty(navigator, 'requestMIDIAccess', {
    configurable: true,
    value: async () => pedal.access(),
  });
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  downloads.mockReset();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'requestMIDIAccess');
});

/** Let time go by. In small steps, because React only renders between them. */
async function pass(ms: number) {
  for (let i = 0; i < ms; i += 20) await act(() => vi.advanceTimersByTimeAsync(20));
}

async function waitUntil(done: () => boolean, limitMs = 60000) {
  for (let i = 0; i < limitMs && !done(); i += 100) await pass(100);
  expect(done()).toBe(true);
}

const button = (name: RegExp) => screen.getByRole('button', { name });
// Found by selector, not role: these are polled, and computing roles over the
// whole board is slow.
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const sheet = () => within(dialog()!);
const sheetButton = (name: RegExp) => sheet().getByRole('button', { name });
/** The patch the editor is showing. */
const shown = () => button(/^Patch \d+$|^Pushed$|^Renamed$|^Imported$/).textContent;

async function openEditor() {
  render(<AudioEngineProvider><App /></AudioEngineProvider>);
  fireEvent.click(button(/CONNECT YOUR GP-200/));
  await waitUntil(() => window.location.pathname === '/editor');
}

async function openPatches() {
  fireEvent.click(button(/^PATCHES$/));
  await waitUntil(() => dialog() !== null);
  await waitUntil(() => !/Loading names/.test(dialog()!.textContent ?? ''));
}

async function pickFile(inputIndex: number, name: string) {
  const bytes = new Uint8Array(new PRSTEncoder().encode(
    { ...createDefaultPreset(), patchName: name, patchVolume: 81 },
  ));
  const inputs = document.querySelectorAll('input[type="file"]');
  fireEvent.change(inputs[inputIndex], { target: { files: [new File([bytes], 'a.prst')] } });
  await waitUntil(() => document.querySelector('[role="alertdialog"]') !== null);
  fireEvent.click(button(/^Overwrite$/));
}

describe('App: writing to the pedal (#9)', () => {
  it('FILE import is saved to the patch the pedal is on', async () => {
    await openEditor();
    await openPatches();
    await pickFile(0, 'Imported');
    await waitUntil(() => pedal.saves.length > 0);
    await pass(1000);
    expect(pedal.saves).toEqual([{ slot: 0, name: 'Imported', accepted: true }]);
    expect(pedal.stored(0).patchVolume).toBe(81);
  });

  it('FILE import is not saved when the player changes patch before it finishes', async () => {
    await openEditor();
    await openPatches();
    await pickFile(0, 'Imported');
    await pass(3000);
    expect(pedal.saves).toEqual([]);
    pedal.stomp(5);
    await pass(30000);
    expect(pedal.saves).toEqual([]);
    expect([pedal.nameOf(0), pedal.nameOf(5)]).toEqual(['Patch 0', 'Patch 5']);
    expect(shown()).toBe('Patch 5');
    expect(screen.getByText(/Import not saved/)).toBeTruthy();
  });

  it('a swap exchanges both patches, and the editor follows the pedal', async () => {
    await openEditor();
    await openPatches();
    fireEvent.click(sheet().getByText('Patch 2'));
    fireEvent.click(sheet().getByText('Patch 3'), { ctrlKey: true });
    fireEvent.click(sheetButton(/^SWAP/));
    await waitUntil(() => pedal.nameOf(2) === 'Patch 3' && pedal.nameOf(3) === 'Patch 2');
    await pass(2000);
    expect(pedal.saves).toEqual([]);
    expect(shown()).toBe(pedal.nameOf(pedal.current));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a swap that fails halfway keeps the displaced patch on the clipboard', async () => {
    await openEditor();
    await openPatches();
    fireEvent.click(sheet().getByText('Patch 2'));
    fireEvent.click(sheet().getByText('Patch 3'), { ctrlKey: true });
    fireEvent.click(sheetButton(/^SWAP/));
    await waitUntil(() => pedal.nameOf(2) === 'Patch 3');
    pedal.dropUploads = 99;
    await waitUntil(() => dialog()!.querySelector('[role="alert"]') !== null);
    expect(sheet().getByRole('alert').textContent).toMatch(/“Patch 2” from 1C is on the clipboard/);
    // Nothing on the pedal has it now; pasting brings it back.
    expect(pedal.nameOf(3)).toBe('Patch 3');
    pedal.dropUploads = 0;
    fireEvent.click(sheet().getAllByText('Patch 3')[1]);
    fireEvent.click(sheetButton(/^PASTE/));
    await waitUntil(() => pedal.nameOf(3) === 'Patch 2');
  });

  it('opening the current patch after closing shows where the pedal is now', async () => {
    await openEditor();
    pedal.stomp(5);
    await waitUntil(() => shown() === 'Patch 5');
    fireEvent.click(button(/^CLOSE$/));
    await pass(500);
    fireEvent.click(button(/OPEN .*CURRENT|OPEN .*PATCH|EDIT/i));
    await waitUntil(() => window.location.pathname === '/editor');
    await pass(500);
    expect(shown()).toBe('Patch 5');
  });
});

describe('App: writing many patches (#10, #11)', () => {
  const prst = (name: string) => new File(
    [new Uint8Array(new PRSTEncoder().encode({ ...createDefaultPreset(), patchName: name }))],
    `${name}.prst`,
  );
  const panel = () => document.querySelector('[role="alertdialog"]');
  const notice = () => dialog()!.querySelector('[role="status"]')?.textContent ?? '';
  const names = (...slots: number[]) => slots.map((slot) => pedal.nameOf(slot));

  /** Pick files for the sheet's last input of this kind, then agree to its list. */
  async function write(accept: '.prst' | '.zip', files: File[]) {
    const inputs = dialog()!.querySelectorAll(`input[accept="${accept}"]`);
    fireEvent.change(inputs[inputs.length - 1], { target: { files } });
    await waitUntil(() => panel() !== null);
    fireEvent.click(sheetButton(/^WRITE /));
    await waitUntil(() => panel() === null);
  }

  it('imports, erases and restores, and goes back to the patch it was on', async () => {
    await openEditor();
    await openPatches();
    fireEvent.click(sheet().getByText('Patch 2'));
    await write('.prst', [prst('One'), prst('Two'), prst('Three')]);
    await waitUntil(() => /3 patches/i.test(notice()));
    // Files go in by name, not in the order they were picked.
    expect(names(1, 2, 3, 4, 5)).toEqual(['Patch 1', 'One', 'Three', 'Two', 'Patch 5']);
    expect([pedal.current, shown()]).toEqual([0, 'Patch 0']);

    const backup = new File([downloads.mock.calls[0][0]], 'backup.zip');
    await write('.zip', [backup]);
    await waitUntil(() => pedal.nameOf(4) === 'Patch 4' && pedal.current === 0);
    await pass(2000);
    expect(names(1, 2, 3, 4, 5)).toEqual(['Patch 1', 'Patch 2', 'Patch 3', 'Patch 4', 'Patch 5']);
    expect([pedal.current, shown()]).toEqual([0, 'Patch 0']);
    expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
  });

  it('shows the new patch when the one in the editor is among those erased', async () => {
    await openEditor();
    await openPatches();
    fireEvent.click(sheet().getAllByText('Patch 0')[0]);
    fireEvent.click(sheet().getByText('Patch 1'), { ctrlKey: true });
    fireEvent.click(sheetButton(/^ERASE/));
    await waitUntil(() => panel() !== null);
    fireEvent.click(sheetButton(/^WRITE 2/));
    await waitUntil(() => /2 patches/i.test(notice()));
    expect(names(0, 1, 2)).toEqual(['INIT', 'INIT', 'Patch 2']);
    expect(pedal.current).toBe(0);
    expect(button(/^INIT$/)).toBeTruthy();
  });

  it('writes nothing and says so when a patch cannot be backed up', async () => {
    await openEditor();
    await openPatches();
    pedal.deadSlots.add(2);
    fireEvent.click(sheet().getByText('Patch 2'));
    fireEvent.click(sheetButton(/^ERASE/));
    await waitUntil(() => panel() !== null);
    fireEvent.click(sheetButton(/^WRITE 1/));
    await waitUntil(() => dialog()!.querySelector('[role="alert"]') !== null);
    expect(sheet().getByRole('alert').textContent).toMatch(/Nothing was written/);
    expect(pedal.nameOf(2)).toBe('Patch 2');
    expect(downloads).not.toHaveBeenCalled();
  });
});
