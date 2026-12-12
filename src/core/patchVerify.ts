import type { GP200Preset } from './types';

/** The parts of a patch that matter to a player, each under a name they know. */
function partsOf(preset: GP200Preset): Record<string, unknown> {
  // By block, so that a changed chain order reads as just that.
  const blocks = [...preset.effects].sort((a, b) => a.slotIndex - b.slotIndex);
  return {
    name: preset.patchName.trim(),
    'author and note': [preset.author ?? '', preset.patchNote ?? ''],
    effects: blocks.map((block) => block.effectId),
    'effect on/off': blocks.map((block) => block.enabled),
    'effect settings': blocks.map((block) => block.params),
    'signal chain': preset.effects.map((block) => block.slotIndex),
    'FX loop': [preset.fxLoopSend, preset.fxLoopReturn, preset.fxLoopMode],
    'volume, pan, tempo or style': [
      preset.patchVolume, preset.patchPan, preset.patchTempo, preset.patchStyle,
    ],
    // Not `state`: it is the switch's own position, which the pedal may move.
    footswitches: preset.ctrlAssignments?.map((ctrl) => ctrl.blockMask) ?? null,
    'EXP pedals': preset.expAssignments ?? null,
  };
}

/**
 * What differs between a patch that was written to the pedal and what the slot
 * reads back as. Empty when the write took. Both must come from the same parser
 * (SysExCodec.parsePresetFromDecoded), so that only real differences show.
 */
export function patchDifferences(written: GP200Preset, stored: GP200Preset): string[] {
  const want = partsOf(written);
  const got = partsOf(stored);
  return Object.keys(want).filter((key) => JSON.stringify(want[key]) !== JSON.stringify(got[key]));
}
