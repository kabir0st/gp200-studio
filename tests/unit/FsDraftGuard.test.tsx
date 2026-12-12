import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { FootswitchTablesPanel } from '@/components/FootswitchTablesPanel';
import { DeckDrawer } from '@/components/board/DeckDrawer';
import { MobileSheet } from '@/components/mobile/MobileSheet';
import { useFsDraftGuard } from '@/components/useFsDraftGuard';
import { DiscardFsPrompt } from '@/components/ui/DiscardFsPrompt';
import type { FsModeIndex, FsTables, FsWriteResult } from '@/core/footswitchTables';

const CODES = new Array<number>(20).fill(0);
const tables: FsTables = {
  tables: {
    0: { mode: 0, payload: new Uint8Array(CODES), codes: [...CODES] },
    1: { mode: 1, payload: new Uint8Array(CODES), codes: [...CODES] },
    2: { mode: 2, payload: new Uint8Array(CODES), codes: [...CODES] },
  },
  activeMode: 0 as FsModeIndex,
};

// Same wiring as PedalBoard (DeckDrawer) and MobileShell (MobileSheet).
function Harness({ mobile, onClosed }: { mobile: boolean; onClosed: () => void }) {
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState('fsmap');
  const guard = useFsDraftGuard(open, tab, () => {
    setOpen(false);
    onClosed();
  }, setTab);
  const Shell = mobile ? MobileSheet : DeckDrawer;
  return (
    <Shell open={open} onClose={guard.requestClose} title="Patch Settings">
      <button onClick={() => guard.requestTab('exp')}>to exp</button>
      <button onClick={() => guard.requestTab('fsmap')}>to fsmap</button>
      <p>tab:{tab}</p>
      {tab === 'fsmap' && (
        <FootswitchTablesPanel
          connected
          read={() => Promise.resolve(tables)}
          write={() => Promise.resolve({} as FsWriteResult)}
          onPendingChange={guard.setPending}
        />
      )}
      {guard.ask && <DiscardFsPrompt onKeep={guard.keepEditing} onDiscard={guard.discard} />}
    </Shell>
  );
}

async function mountWithDraft(mobile: boolean) {
  const onClosed = vi.fn();
  render(<Harness mobile={mobile} onClosed={onClosed} />);
  const sel = (await screen.findByLabelText('FS1 tap action')) as HTMLSelectElement;
  fireEvent.change(sel, { target: { value: '7' } });
  await screen.findByText(/Apply 1 change/);
  return { onClosed };
}

describe.each([
  ['desktop drawer', false],
  ['phone sheet', true],
])('footswitch draft guard, %s', (_name, mobile) => {
  it('closes at once when nothing is pending', async () => {
    const onClosed = vi.fn();
    render(<Harness mobile={mobile} onClosed={onClosed} />);
    await screen.findByLabelText('FS1 tap action');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it('asks on Escape, keeps the draft on Keep editing, focus on the safe choice', async () => {
    const { onClosed } = await mountWithDraft(mobile);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('alertdialog', { name: 'Discard your footswitch changes?' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep editing' }));
    expect(onClosed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect((screen.getByLabelText('FS1 tap action') as HTMLSelectElement).value).toBe('7');
  });

  it('a second Escape answers Keep editing, not Discard', async () => {
    const { onClosed } = await mountWithDraft(mobile);
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onClosed).not.toHaveBeenCalled();
  });

  it('asks on the close button and closes on Discard', async () => {
    const { onClosed } = await mountWithDraft(mobile);
    fireEvent.click(screen.getByRole('button', { name: mobile ? 'Close' : 'Close Patch Settings' }));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(onClosed).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard' }));
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it('asks before leaving for another tab, and goes there on Discard', async () => {
    await mountWithDraft(mobile);
    fireEvent.click(screen.getByText('to exp'));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(screen.getByText('tab:fsmap')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard' }));
    expect(screen.getByText('tab:exp')).toBeTruthy();
  });

  it('does not ask when the same tab is clicked again', async () => {
    await mountWithDraft(mobile);
    fireEvent.click(screen.getByText('to fsmap'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('does not ask about the Patch / Stomp / User tables, which keep the draft', async () => {
    await mountWithDraft(mobile);
    fireEvent.click(screen.getByRole('radio', { name: 'Stomp' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Patch' }));
    expect((screen.getByLabelText('FS1 tap action') as HTMLSelectElement).value).toBe('7');
  });
});
