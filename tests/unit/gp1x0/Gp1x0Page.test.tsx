import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyPatchEdits,
  blankPrst,
  detectPrstModel,
  imagesMatch,
  modelsForBlock,
  parsePrst,
  verifyChecksum,
  type Gp1x0Timing,
} from '@/gp1x0';
import { listZip } from '@/core/zipStore';
import { downloadBlob } from '@/lib/download';
import { Gp1x0Page } from '@/components/gp1x0/Gp1x0Page';
import { createFakeGp1x0Midi, type FakeGp1x0Midi } from '../../support/fakeGp1x0Midi';

vi.mock('@/lib/download', () => ({ downloadBlob: vi.fn() }));

const TIMING: Partial<Gp1x0Timing> = { frameGapMs: 0, helloTimeoutMs: 200, ackTimeoutMs: 100, replyTimeoutMs: 500, uploadTimeoutMs: 1000, resends: 1 };
const download = vi.mocked(downloadBlob);

let fake: FakeGp1x0Midi | null = null;
beforeEach(() => download.mockReset());
afterEach(() => {
  cleanup();
  fake?.uninstall();
  fake = null;
});

const COMP = modelsForBlock('PRE').find((m) => m.name === 'COMP')!;

/** Make slots 0 (the one the pedal is on) and 5 hold a real catalogue effect in PRE. */
function seedCatalog(f: FakeGp1x0Midi): void {
  for (const slot of [0, 5]) {
    f.mock.presets[slot] = applyPatchEdits(
      f.mock.presets[slot]!,
      { blocks: { 0: { enabled: true, fxid: COMP.code >>> 0, params: { 0: 20 } } } },
      f.mock.model,
    );
  }
  f.mock.editBuffer = f.mock.presets[0]!.slice();
}

async function start(portNames: string[], seed = true) {
  fake = createFakeGp1x0Midi({ portNames });
  if (seed) seedCatalog(fake);
  const utils = render(<Gp1x0Page timing={TIMING} />);
  return { fake, ...utils };
}
async function connect(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: 'Connect the pedal' }));
  await screen.findByRole('button', { name: 'Disconnect' });
  await screen.findByRole('button', { name: /Read patch 200 Sim 200/ });
  await waitFor(() => expect(screen.getByRole('button', { name: /Load the pedal's current patch/ })).toBeEnabled());
}
const readRow = async (n: number, name: string): Promise<void> => {
  fireEvent.click(screen.getByRole('button', { name: `Read patch ${String(n).padStart(3, '0')} ${name}` }));
  await screen.findByText(`Patch ${String(n).padStart(3, '0')}, read from the pedal`);
};
const settle = (ms = 120): Promise<void> => act(() => new Promise((r) => setTimeout(r, ms)));
const prstFile = (bytes: Uint8Array, name = 'x.prst') => new File([new Uint8Array(bytes)], name);
const openFile = async (files: File[]): Promise<void> => {
  const input = screen.getByLabelText('Open .prst files') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files } });
    await settle(30);
  });
};
const lastDownload = () => {
  const call = download.mock.calls.at(-1)!;
  return { bytes: call[0] as Uint8Array, name: call[1] as string };
};

describe('Gp1x0Page: offline', () => {
  it('shows the banner, the model and the lists with no pedal', async () => {
    await start(['GP-150']);
    expect(screen.getByText(/GP-150 and GP-180 support is new\. It has not been tried on a real GP-150 or GP-180 yet\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the GP-200 editor' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'tell us how it goes' })).toHaveAttribute('href', 'https://github.com/kabir0st/gp200-studio/issues');
    expect(screen.getByText('Not available for these pedals yet')).toBeInTheDocument();
    expect(screen.getByText(/Protocol and file layout worked out from USB captures/)).toBeInTheDocument();
    expect(screen.getByLabelText('Model')).toBeInTheDocument();
    expect(screen.queryByText('Save to the pedal (experimental)')).not.toBeInTheDocument();
    expect(fake!.sent).toHaveLength(0);
  });

  it('opens a blank patch and downloads it with the checksum of the model in use', async () => {
    await start(['GP-150']);
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'gp180' } });
    fireEvent.click(screen.getByRole('button', { name: 'New blank patch' }));
    expect(screen.getAllByRole('region').length).toBeGreaterThanOrEqual(12);
    fireEvent.change(screen.getByLabelText('Patch name'), { target: { value: 'My Tone / 1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Download .prst' }));
    const { bytes, name } = lastDownload();
    expect(name).toBe('My Tone 1.prst');
    expect(verifyChecksum(bytes, 'gp180')).toBe(true);
    expect(verifyChecksum(bytes, 'gp150')).toBe(false);
    expect(detectPrstModel(bytes)).toMatchObject({ kind: 'gp1x0', model: 'gp180' });
    expect(parsePrst(bytes).name).toBe('My Tone / 1');
  });

  it('edits a name to 13 plain characters', async () => {
    await start(['GP-150']);
    fireEvent.click(screen.getByRole('button', { name: 'New blank patch' }));
    fireEvent.change(screen.getByLabelText('Patch name'), { target: { value: 'ABCDEFGHIJKLMNOPQ' } });
    expect(screen.getByLabelText('Patch name')).toHaveValue('ABCDEFGHIJKLM');
  });

  it('opens a GP-150 file, refuses a GP-200 file, and reports garbage', async () => {
    await start(['GP-150']);
    await openFile([prstFile(blankPrst(0, 'FromFile', 'gp150'))]);
    expect(screen.getByLabelText('Patch name')).toHaveValue('FromFile');
    expect(screen.queryByText(/The two use the same layout/)).not.toBeInTheDocument();

    cleanup();
    fake?.uninstall();
    await start(['GP-150']);
    await openFile([prstFile(new Uint8Array(1224))]);
    expect(screen.getByRole('alert')).toHaveTextContent('This is a GP-200 patch. Open it in the main editor.');
    expect(screen.getByRole('link', { name: 'main editor' })).toHaveAttribute('href', '/');
    expect(screen.queryByLabelText('Patch name')).not.toBeInTheDocument();
    expect(screen.getByText(/No patch is open/)).toBeInTheDocument();

    await openFile([prstFile(new Uint8Array([1, 2, 3]))]);
    expect(screen.getByRole('alert')).toHaveTextContent(/not a GP-150 or GP-180 patch/);
    expect(screen.queryByLabelText('Patch name')).not.toBeInTheDocument();
  });

  it('tells you when a file is for the other model, and still shows it', async () => {
    await start(['GP-150']);
    await openFile([prstFile(blankPrst(0, 'Other', 'gp180'))]);
    expect(screen.getByText(/This file is a GP-180 patch and you are working on a GP-150\. The two use the same layout; only a checksum differs/)).toBeInTheDocument();
    expect(screen.getByLabelText('Patch name')).toHaveValue('Other');
    fireEvent.click(screen.getByRole('button', { name: 'Download .prst' }));
    expect(verifyChecksum(lastDownload().bytes, 'gp150')).toBe(true);
  });

  it('lists many files and lets you pick one', async () => {
    await start(['GP-150']);
    await openFile([prstFile(blankPrst(0, 'One', 'gp150'), 'one.prst'), prstFile(blankPrst(0, 'Two', 'gp150'), 'two.prst'), prstFile(new Uint8Array(1224), 'old.prst')]);
    expect(screen.queryByLabelText('Patch name')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open two.prst' }));
    expect(screen.getByLabelText('Patch name')).toHaveValue('Two');
    expect(screen.getByText(/old\.prst/)).toBeInTheDocument();
  });

  it('changes the effect of a block to another one from the list with its default knobs', async () => {
    await start(['GP-150']);
    fireEvent.click(screen.getByRole('button', { name: 'New blank patch' }));
    const pre = screen.getByRole('region', { name: 'PRE' });
    fireEvent.change(within(pre).getByLabelText('PRE effect'), { target: { value: String(COMP.code >>> 0) } });
    expect(within(screen.getByRole('region', { name: 'PRE' })).getByText('COMP', { selector: '.g1-card-name' })).toBeInTheDocument();
    const sustain = within(screen.getByRole('region', { name: 'PRE' })).getByLabelText('PRE Sustain');
    expect(Number(sustain.getAttribute('value'))).toBe(COMP.knobs[0]!.default);
  });

  it('shows raw knobs for an effect that is not in the list', async () => {
    await start(['GP-150']);
    await openFile([prstFile(applyPatchEdits(blankPrst(0, 'U', 'gp150'), { blocks: { 2: { fxid: 0x12345678, enabled: true } } }, 'gp150'))]);
    const dst = screen.getByRole('region', { name: 'DST' });
    expect(within(dst).getByText('Effect 0x12345678', { selector: '.g1-card-name' })).toBeInTheDocument();
    expect(within(dst).getByLabelText('DST Knob 15')).toBeInTheDocument();
    expect(within(dst).getByText(/do not know what its knobs are/)).toBeInTheDocument();
  });
});

describe.each([
  ['GP-150', 'gp150'],
  ['GP-180', 'gp180'],
] as const)('Gp1x0Page: connected %s', (portName, model) => {
  it('connects, shows names and the model, and reads a slot with catalogue names', async () => {
    const { fake } = await start([portName]);
    await connect();
    expect(screen.getByText(`Working for the`, { exact: false })).toBeInTheDocument();
    expect(screen.getAllByText(portName)[0]).toBeDefined();
    expect(screen.getByRole('button', { name: 'Read patch 001 Sim 001' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Model')).not.toBeInTheDocument();
    const before = fake.sent.length;
    await readRow(6, 'Sim 006');
    expect(fake.sent.length).toBeGreaterThan(before);
    expect(fake.mock.activeSlot).toBe(0); // reading did not switch
    const pre = screen.getByRole('region', { name: 'PRE' });
    expect(within(pre).getByText('COMP', { selector: '.g1-card-name' })).toBeInTheDocument();
    expect(within(pre).getByLabelText('PRE Sustain')).toBeInTheDocument();
    expect(screen.queryByText(/Live edit: not saved/)).not.toBeInTheDocument();
    expect(model === 'gp150' ? 'GP-150' : 'GP-180').toBe(portName);
  });

  it('a knob edit changes the copy, and is sent live only for the pedal\'s current patch', async () => {
    const { fake } = await start([portName]);
    await connect();

    // another patch: copy changes, nothing goes to the pedal
    await readRow(6, 'Sim 006');
    let sent = fake.sent.length;
    fireEvent.change(screen.getByLabelText('PRE Sustain'), { target: { value: '55' } });
    await settle();
    expect(fake.sent.length).toBe(sent);
    expect(screen.getByLabelText('PRE Sustain value')).toHaveValue(55);
    fireEvent.click(screen.getByRole('button', { name: 'Download .prst' }));
    expect(parsePrst(lastDownload().bytes).blocks[0]!.params[0]).toBe(55);
    expect(verifyChecksum(lastDownload().bytes, model)).toBe(true);

    // the current patch: live edit
    await readRow(1, 'Sim 001');
    expect(screen.getAllByText('Live edit: not saved on the pedal (experimental)')).toHaveLength(12);
    sent = fake.sent.length;
    fireEvent.change(screen.getByLabelText('PRE Sustain'), { target: { value: '70' } });
    fireEvent.change(screen.getByLabelText('PRE Sustain'), { target: { value: '71' } });
    fireEvent.change(screen.getByLabelText('PRE Sustain'), { target: { value: '72' } });
    await waitFor(() => expect(fake.sent.length).toBeGreaterThan(sent));
    await settle(150);
    const live = fake.mock.received.filter((m) => m.cmd !== undefined).length;
    expect(live).toBeGreaterThan(0);
    // far fewer messages than slider moves times frames: coalesced
    expect(fake.sent.length - sent).toBeLessThan(12);
    fireEvent.click(screen.getByRole('switch', { name: 'PRE on' }));
    await settle();
    expect(fake.sentToGp200()).toHaveLength(0);
  });

  it('backs up all 200 patches into one zip', async () => {
    await start([portName]);
    await connect();
    fireEvent.click(screen.getByRole('button', { name: 'Back up all patches from the pedal' }));
    await screen.findByText(/Read 200 patches from the pedal/, undefined, { timeout: 5000 });
    const { bytes, name } = lastDownload();
    expect(name).toMatch(new RegExp(`^${model}-backup-\\d{4}-\\d{2}-\\d{2}\\.zip$`));
    const files = listZip(bytes);
    expect(files).toHaveLength(200);
    expect(files[0]!.name).toBe('001 Sim 001.prst');
    expect(files[199]!.name).toBe('200 Sim 200.prst');
    const first = await files[0]!.read();
    expect(first).toHaveLength(1128);
    expect(detectPrstModel(first)).toMatchObject({ kind: 'gp1x0', model });
  });
});

describe('Gp1x0Page: save to the pedal', () => {
  const panel = () => screen.getByText('Save to the pedal (experimental)').closest('details')!;

  it('is closed, off and locked by default', async () => {
    await start(['GP-150']);
    await connect();
    expect(panel()).not.toHaveAttribute('open');
    const sw = screen.getByRole('switch', { name: 'Allow writing to the pedal' });
    expect(sw).not.toBeChecked();
    expect(screen.getByText(/Writing to the pedal has not been tested on a real GP-150 or GP-180\. A patch could be lost\. Before every write this page saves the slot's current patch as a file on your computer, and afterwards it reads the slot back to check\. If anything differs it puts the old patch back\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Write to slot/ })).not.toBeInTheDocument();
    fireEvent.click(sw);
    expect(sw).toBeChecked();
    const button = screen.getByRole('button', { name: /Write to slot/ });
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /I know it is not tested/ }));
    expect(button).toBeDisabled(); // no patch yet
    fireEvent.click(screen.getByRole('button', { name: 'New blank patch' }));
    expect(screen.getByRole('button', { name: 'Write to slot 1' })).toBeEnabled();
  });

  it('saves the old patch first, writes, checks, and leaves other slots alone', async () => {
    const { fake } = await start(['GP-150']);
    await connect();
    const before = fake.mock.presets.map((p) => p.slice());
    await readRow(6, 'Sim 006');
    fireEvent.change(screen.getByLabelText('Patch name'), { target: { value: 'Written' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Allow writing to the pedal' }));
    fireEvent.change(screen.getByLabelText('Slot to write to'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /I know it is not tested/ }));

    let oldIntactAtBackup = false;
    download.mockImplementation(() => {
      oldIntactAtBackup = imagesMatch(fake.mock.presets[9]!, before[9]!);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Write to slot 10' }));
    await screen.findByText(/Done\. The new patch is in slot 10/, undefined, { timeout: 5000 });

    expect(download).toHaveBeenCalledTimes(1);
    expect(download.mock.calls[0]![1]).toBe('GP-150 backup slot 010 Sim 010.prst');
    expect(oldIntactAtBackup).toBe(true);
    expect(parsePrst(fake.mock.presets[9]!).name).toBe('Written');
    for (let i = 0; i < 200; i++) if (i !== 9) expect(imagesMatch(fake.mock.presets[i]!, before[i]!), `slot ${i + 1}`).toBe(true);
    expect(screen.getByText(/Done\. The new patch is in slot 10/)).toHaveAttribute('role', 'status');
    expect(fake.sentToGp200()).toHaveLength(0);
  });

  it('shows that the old patch was put back when the write does not stick', async () => {
    const { fake } = await start(['GP-150']);
    await connect();
    const before = fake.mock.presets[9]!.slice();
    fake.mock.failWrites = true;
    fireEvent.click(screen.getByRole('button', { name: 'New blank patch' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Allow writing to the pedal' }));
    fireEvent.change(screen.getByLabelText('Slot to write to'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /I know it is not tested/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Write to slot 10' }));
    const alert = await screen.findByText(/so I put your old patch back and checked it/, undefined, { timeout: 5000 });
    expect(alert).toHaveAttribute('role', 'alert');
    expect(screen.getByText(/Putting the old patch back/)).toBeInTheDocument();
    expect(imagesMatch(fake.mock.presets[9]!, before)).toBe(true);
  });
});

describe('Gp1x0Page: ports', () => {
  it('sends nothing to a GP-200 and uses the GP-150 next to it', async () => {
    const { fake } = await start(['Valeton GP-200', 'GP-150']);
    await connect();
    await readRow(1, 'Sim 001');
    fireEvent.click(screen.getByRole('switch', { name: 'PRE on' }));
    await settle();
    expect(fake.sentToGp200()).toHaveLength(0);
    expect(fake.sentTo('GP-150').length).toBeGreaterThan(0);
  });

  it('a GP-200 alone: says so and sends nothing', async () => {
    const { fake } = await start(['Valeton GP-200']);
    fireEvent.click(screen.getByRole('button', { name: 'Connect the pedal' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/GP-200/);
    expect(fake.sent).toHaveLength(0);
  });

  it('an unnamed port: asks for the port and the model, with the warning sentence', async () => {
    const { fake } = await start(['USB MIDI Device']);
    fireEvent.click(screen.getByRole('button', { name: 'Connect the pedal' }));
    await screen.findByText('Only choose a port if you are sure it is your GP-150 or GP-180. A GP-200 must use the main editor.');
    expect(fake.sent).toHaveLength(0);
    fireEvent.change(screen.getByLabelText('Which pedal is it?'), { target: { value: 'gp180' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect to this port' }));
    await screen.findByRole('button', { name: 'Disconnect' });
    expect(screen.getByText(/Model: GP-180 \(chosen by you\)/)).toBeInTheDocument();
  });
});
