/** The pedal's SnapTone slots (feature 9 owns this file; take its version on merge). */
export const SNAPTONE_SLOTS = 10;

/** SnapTone slots 0-4 sit in the AMP bank, 5-9 in the DST bank. */
export function snapToneBank(slot: number): 'AMP' | 'DST' {
  return slot < 5 ? 'AMP' : 'DST';
}

export interface ToneSlot {
  slot: number;
  name: string;
  /** false: the pedal says nothing was ever loaded. Only a hint. */
  filled: boolean;
}
