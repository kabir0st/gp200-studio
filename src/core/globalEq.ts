// Global EQ of the GP-200: the layout of its 31 values, their ranges and how to read them.
//
// Where the facts come from (none of it comes from a code comment of this repo):
//  - Names, ranges and units: Valeton GP-200 manual, firmware V1.8.0, "Global EQ" (page 19):
//    master ON/OFF, Level 0..100, Low Cut (OFF, 20 Hz..20 kHz), High Cut (20 Hz..20 kHz, OFF),
//    Band 1-4 with Frequency 20 Hz..20 kHz, Q 0.1..10.0 and Gain -20..+20 dB; six sections that can
//    each be switched on and off.
//  - Which float is which: the state dump's record 0x1004 holds 31 float32 LE, and the order is the
//    one VLTN-Tone-Studio (GPL-3.0, protocol.mjs
//    GLOBAL_EQ_INDEX) found in the official editor. It lists two more sections than the manual (a
//    low shelf at floats 3-6 and a high shelf at 23-26) that the pedal's menu does not show. This
//    app leaves those floats alone.
//  - The master switch is not one of the 31 floats: it is the u16 at payload offset 0x3A of the
//    0x1007 record (VLTN GLOBALS.globalEq, id 0x1E).
// All of it is read from the pedal's own dump, and the hardware test checks it (see the feature report).

import { SysExCodec, type DeviceStateDump } from './SysExCodec';

export const GLOBAL_EQ_FLOAT_COUNT = 31;
/** Float index of the master Level. */
export const GLOBAL_EQ_LEVEL = 30;
/** 0x1008 global setting id of the master ON/OFF, and its place in the 0x1007 record. */
export const GLOBAL_EQ_MASTER_ID = 0x1e;
export const GLOBAL_EQ_MASTER_OFFSET = 0x3a;
export const GENERAL_RECORD_TYPE = 0x1007;
export const GLOBAL_EQ_RECORD_TYPE = 0x1004;

export type EqSectionKind = 'low-cut' | 'peak' | 'high-cut';

export interface EqSection {
  id: 'lowCut' | 'band1' | 'band2' | 'band3' | 'band4' | 'highCut';
  /** The name on the pedal's screen. */
  label: string;
  kind: EqSectionKind;
  /** Float indexes. The cuts have no Q or gain. */
  on: number;
  freq: number;
  q?: number;
  gain?: number;
}

/** The six sections of the pedal's Global EQ menu, low to high. */
export const EQ_SECTIONS: readonly EqSection[] = Object.freeze([
  { id: 'lowCut', label: 'Low Cut', kind: 'low-cut', on: 0, freq: 1 },
  { id: 'band1', label: 'Band 1', kind: 'peak', on: 7, freq: 8, q: 9, gain: 10 },
  { id: 'band2', label: 'Band 2', kind: 'peak', on: 11, freq: 12, q: 13, gain: 14 },
  { id: 'band3', label: 'Band 3', kind: 'peak', on: 15, freq: 16, q: 17, gain: 18 },
  { id: 'band4', label: 'Band 4', kind: 'peak', on: 19, freq: 20, q: 21, gain: 22 },
  { id: 'highCut', label: 'High Cut', kind: 'high-cut', on: 27, freq: 28 },
]);

export const EQ_FREQ_MIN = 20;
export const EQ_FREQ_MAX = 20000;
/** A cut's frequency one step past the end of its range is how the pedal stores "OFF". */
export const EQ_LOW_CUT_OFF = 19;
export const EQ_HIGH_CUT_OFF = 20001;
export const EQ_Q_MIN = 0.1;
export const EQ_Q_MAX = 10;
export const EQ_GAIN_MIN = -20;
export const EQ_GAIN_MAX = 20;
export const EQ_LEVEL_MIN = 0;
export const EQ_LEVEL_MAX = 100;

export interface EqValueSpec {
  min: number;
  max: number;
  step: number;
  unit: '' | 'Hz' | 'dB';
  kind: 'on' | 'freq' | 'q' | 'gain' | 'level';
}

/** What every float the app edits is: its range and step. null for floats the app does not edit. */
export function eqSpecOf(index: number): EqValueSpec | null {
  if (index === GLOBAL_EQ_LEVEL) return { min: EQ_LEVEL_MIN, max: EQ_LEVEL_MAX, step: 1, unit: '', kind: 'level' };
  for (const section of EQ_SECTIONS) {
    if (index === section.on) return { min: 0, max: 1, step: 1, unit: '', kind: 'on' };
    if (index === section.freq) {
      // The cuts reach one step past their range: that is OFF.
      const min = section.kind === 'low-cut' ? EQ_LOW_CUT_OFF : EQ_FREQ_MIN;
      const max = section.kind === 'high-cut' ? EQ_HIGH_CUT_OFF : EQ_FREQ_MAX;
      return { min, max, step: 1, unit: 'Hz', kind: 'freq' };
    }
    if (index === section.q) return { min: EQ_Q_MIN, max: EQ_Q_MAX, step: 0.01, unit: '', kind: 'q' };
    if (index === section.gain) return { min: EQ_GAIN_MIN, max: EQ_GAIN_MAX, step: 0.1, unit: 'dB', kind: 'gain' };
  }
  return null;
}

/** Every float index the app is allowed to write. */
export const EDITABLE_EQ_INDEXES: readonly number[] = Object.freeze([
  ...EQ_SECTIONS.flatMap((s) => [s.on, s.freq, s.q, s.gain].filter((i): i is number => i !== undefined)),
  GLOBAL_EQ_LEVEL,
]);

/** The value the pedal can hold for `value`: inside the range, on the step. Throws for a float not edited. */
export function clampEqValue(index: number, value: number): number {
  const spec = eqSpecOf(index);
  if (!spec) throw new RangeError(`Global EQ value ${index} is not one the app edits`);
  if (!Number.isFinite(value)) throw new RangeError(`Global EQ value ${index}: ${value} is not a number`);
  const limited = Math.min(spec.max, Math.max(spec.min, value));
  return Number((Math.round(limited / spec.step) * spec.step).toFixed(2));
}

/** The pedal's Global EQ as the dump holds it. */
export interface GlobalEqState {
  /** All 31 floats, as read (the ones the app does not edit are kept as they are). */
  values: number[];
  /** The master ON/OFF, null when the dump had no general record. */
  masterOn: boolean | null;
}

/** The Global EQ of a state dump, or null if the dump has no usable 31-float block. */
export function parseGlobalEq(dump: DeviceStateDump | null | undefined): GlobalEqState | null {
  const floats = dump?.globalEqFloats;
  if (!floats || floats.length !== GLOBAL_EQ_FLOAT_COUNT) return null;
  if (!floats.every((f) => Number.isFinite(f))) return null;
  let masterOn: boolean | null = null;
  const general = dump?.records?.find((r) => r.type === GENERAL_RECORD_TYPE);
  if (general && general.data.length >= GLOBAL_EQ_MASTER_OFFSET + 2) {
    const raw = general.data[GLOBAL_EQ_MASTER_OFFSET] | (general.data[GLOBAL_EQ_MASTER_OFFSET + 1] << 8);
    if (raw === 0 || raw === 1) masterOn = raw === 1;
  }
  return { values: [...floats], masterOn };
}

export interface EqChange {
  /** Float index, or 'master' for the ON/OFF. */
  index: number | 'master';
  from: number;
  to: number;
}

/** A float32 holds this value only roughly; two values are the same when they round to the same float or differ by less than a hundredth of a step. */
export function sameEqValue(index: number, a: number, b: number): boolean {
  if (Math.fround(a) === Math.fround(b)) return true;
  const step = eqSpecOf(index)?.step ?? 0.01;
  return Math.abs(a - b) < step / 100 + 1e-6;
}

/** What differs between two Global EQ states, over the floats the app edits and the master switch. */
export function diffGlobalEq(from: GlobalEqState, to: GlobalEqState): EqChange[] {
  const changes: EqChange[] = [];
  for (const index of EDITABLE_EQ_INDEXES) {
    if (!sameEqValue(index, from.values[index], to.values[index])) {
      changes.push({ index, from: from.values[index], to: to.values[index] });
    }
  }
  if (from.masterOn !== null && to.masterOn !== null && from.masterOn !== to.masterOn) {
    changes.push({ index: 'master', from: from.masterOn ? 1 : 0, to: to.masterOn ? 1 : 0 });
  }
  return changes;
}

// ── reading values as the pedal shows them ─────────────────────────────────

export function eqIsOn(state: GlobalEqState, section: EqSection): boolean {
  return state.values[section.on] >= 0.5;
}

/** A cut whose frequency is at its OFF end. */
export function eqCutIsOff(state: GlobalEqState, section: EqSection): boolean {
  const hz = state.values[section.freq];
  if (section.kind === 'low-cut') return hz < EQ_FREQ_MIN;
  if (section.kind === 'high-cut') return hz > EQ_FREQ_MAX;
  return false;
}

export function formatEqFreq(hz: number): string {
  if (hz >= 1000) {
    const k = hz / 1000;
    return `${Number.isInteger(k) ? k : k.toFixed(2).replace(/0$/, '')} kHz`;
  }
  return `${Math.round(hz)} Hz`;
}

export function formatEqGain(db: number): string {
  const r = Math.round(db * 10) / 10;
  return `${r > 0 ? '+' : ''}${r.toFixed(1)} dB`;
}

export function formatEqQ(q: number): string {
  return q.toFixed(2);
}

/** Name for a change, for messages: "Band 2 gain", "Level", "Master". */
export function eqValueName(index: number | 'master'): string {
  if (index === 'master') return 'Master on/off';
  if (index === GLOBAL_EQ_LEVEL) return 'Level';
  for (const s of EQ_SECTIONS) {
    if (index === s.on) return `${s.label} on/off`;
    if (index === s.freq) return `${s.label} frequency`;
    if (index === s.q) return `${s.label} Q`;
    if (index === s.gain) return `${s.label} gain`;
  }
  return `value ${index}`;
}

// ── frames ─────────────────────────────────────────────────────────────────

/** TLV type of one Global EQ float write, and of its echo. */
export const GLOBAL_EQ_WRITE_TYPE = 0x1005;

/**
 * A Global EQ float frame, as written by the app, echoed by the pedal, or sent when the player turns a
 * knob on the pedal: 38 bytes, cmd 0x12, [9]=0x0C, TLV type 0x1005. Same size and sub byte as an
 * effect-change frame, so the MIDI dispatcher has to ask this first.
 */
export function parseGlobalEqFrame(data: Uint8Array): { index: number; value: number } | null {
  if (data.length < 38 || data[0] !== 0xf0 || data[8] !== 0x12 || data[9] !== 0x0c || data[10] !== 0) return null;
  const body = SysExCodec.nibbleDecode(data.subarray(13, 37));
  if ((body[0] | (body[1] << 8)) !== GLOBAL_EQ_WRITE_TYPE || (body[2] | (body[3] << 8)) !== 8) return null;
  const index = body[4] | (body[5] << 8);
  if (index >= GLOBAL_EQ_FLOAT_COUNT) return null;
  const value = new DataView(body.buffer, body.byteOffset, body.byteLength).getFloat32(8, true);
  return Number.isFinite(value) ? { index, value } : null;
}

export function isGlobalEqFrame(data: Uint8Array): boolean {
  return parseGlobalEqFrame(data) !== null;
}
