import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createDefaultPreset } from '@/core/defaultPreset';
import { getEffectName } from '@/core/effectNames';
import { Pedal } from '@/components/board/Pedal';
import { PedalEditorScreen } from '@/components/mobile/PedalEditorScreen';
import type { EffectSlot } from '@/core/types';

afterEach(cleanup);

const preset = createDefaultPreset();
const amp: EffectSlot = preset.effects.find((e) => e.slotIndex === 3)!;
const empty: EffectSlot = { ...amp, effectId: 999999999 };

function pedal(slot: EffectSlot, onFindPatches?: (b: number, m: string) => void) {
  return render(
    <Pedal
      slot={slot} index={0} onToggle={vi.fn()} onOpenPicker={vi.fn()} onParamChange={vi.fn()}
      onDragStart={vi.fn()} onMove={vi.fn()} onInspect={vi.fn()} onPin={vi.fn()} isPinned={false}
      chainLength={11} onFindPatches={onFindPatches}
    />,
  );
}

function editor(slot: EffectSlot, onFindPatches?: (b: number, m: string) => void) {
  return render(
    <PedalEditorScreen
      slot={slot} index={0} chainLength={11} artIndex={null} onBack={vi.fn()} onToggle={vi.fn()}
      onChangeEffect={vi.fn()} onParamChange={vi.fn()} onFindPatches={onFindPatches}
    />,
  );
}

describe('find patches that use this model', () => {
  const name = getEffectName(amp.effectId);

  it('the pedal button reports the block and model name', () => {
    const onFind = vi.fn();
    pedal(amp, onFind);
    fireEvent.click(screen.getByRole('button', { name: `Find patches that use ${name}` }));
    expect(onFind).toHaveBeenCalledWith(3, name);
  });

  it('the pedal has no button without a handler or for a block without a real model', () => {
    pedal(amp);
    expect(screen.queryByRole('button', { name: /Find patches/ })).toBeNull();
    cleanup();
    pedal(empty, vi.fn());
    expect(screen.queryByRole('button', { name: /Find patches/ })).toBeNull();
  });

  it('the phone editor has a labelled button', () => {
    const onFind = vi.fn();
    editor(amp, onFind);
    fireEvent.click(screen.getByRole('button', { name: 'FIND PATCHES WITH THIS' }));
    expect(onFind).toHaveBeenCalledWith(3, name);
  });

  it('the phone editor hides it for a block without a real model', () => {
    editor(empty, vi.fn());
    expect(screen.queryByRole('button', { name: 'FIND PATCHES WITH THIS' })).toBeNull();
  });
});
