import { describe, expect, it } from 'vitest';
import {
  EDITABLE_EQ_INDEXES, EQ_SECTIONS, GLOBAL_EQ_FLOAT_COUNT, GLOBAL_EQ_LEVEL, GLOBAL_EQ_MASTER_OFFSET,
  clampEqValue, diffGlobalEq, eqCutIsOff, eqIsOn, eqSpecOf, eqValueName, formatEqFreq, formatEqGain, formatEqQ,
  parseGlobalEq, sameEqValue, type GlobalEqState,
} from '@/core/globalEq';
import type { DeviceStateDump } from '@/core/SysExCodec';
import { seedGlobalEq } from '../support/fakePedal';

function dumpOf(floats: number[], master: number | null = 1): DeviceStateDump {
  const dump: DeviceStateDump = { slot: 0, globalEqFloats: floats };
  if (master !== null) {
    const data = new Uint8Array(72);
    data[GLOBAL_EQ_MASTER_OFFSET] = master & 0xff;
    data[GLOBAL_EQ_MASTER_OFFSET + 1] = master >> 8;
    dump.records = [{ type: 0x1007, data }];
  }
  return dump;
}

const seeded = (): GlobalEqState => ({ values: seedGlobalEq(), masterOn: true });

describe('layout', () => {
  it('names every float of the 31 at most once, and the editable ones are in range', () => {
    const named = EQ_SECTIONS.flatMap((s) => [s.on, s.freq, s.q, s.gain].filter((i): i is number => i !== undefined));
    named.push(GLOBAL_EQ_LEVEL);
    expect(new Set(named).size).toBe(named.length);
    expect([...named].sort((a, b) => a - b)).toEqual([...EDITABLE_EQ_INDEXES].sort((a, b) => a - b));
    for (const i of named) {
      expect(i).toBeGreaterThanOrEqual(0);
      expect(i).toBeLessThan(GLOBAL_EQ_FLOAT_COUNT);
    }
    expect(EDITABLE_EQ_INDEXES).toHaveLength(21);
    // The 21 edited floats and the 10 left alone cover the 31 exactly once.
    const left = [2, 3, 4, 5, 6, 23, 24, 25, 26, 29];
    expect([...named, ...left].sort((a, b) => a - b)).toEqual(Array.from({ length: 31 }, (_, i) => i));
  });

  it('has no spec for the floats the app leaves alone', () => {
    for (const i of [2, 3, 4, 5, 6, 23, 24, 25, 26, 29]) expect(eqSpecOf(i)).toBeNull();
    for (const i of EDITABLE_EQ_INDEXES) expect(eqSpecOf(i)).not.toBeNull();
  });
});

describe('ranges', () => {
  it('clamps to the range and rounds to the step', () => {
    expect(clampEqValue(10, 25)).toBe(20);
    expect(clampEqValue(10, -25)).toBe(-20);
    expect(clampEqValue(10, 3.14159)).toBe(3.1);
    expect(clampEqValue(9, 0.004)).toBe(0.1);
    expect(clampEqValue(9, 0.714)).toBe(0.71);
    expect(clampEqValue(8, 12345.6)).toBe(12346);
    expect(clampEqValue(8, 5)).toBe(20);
    expect(clampEqValue(GLOBAL_EQ_LEVEL, 100.4)).toBe(100);
    expect(clampEqValue(0, 0.7)).toBe(1);
  });

  it('lets the cuts reach one step past their range, which is OFF', () => {
    expect(clampEqValue(1, 0)).toBe(19);
    expect(clampEqValue(28, 99999)).toBe(20001);
    expect(clampEqValue(8, 99999)).toBe(20000);
  });

  it('refuses floats the app does not edit and non-numbers', () => {
    expect(() => clampEqValue(3, 1)).toThrow(RangeError);
    expect(() => clampEqValue(10, Number.NaN)).toThrow(RangeError);
    expect(() => clampEqValue(10, Infinity)).toThrow(RangeError);
  });
});

describe('parseGlobalEq', () => {
  it('reads 31 floats and the master switch', () => {
    const parsed = parseGlobalEq(dumpOf(seedGlobalEq(), 1));
    expect(parsed?.values).toEqual(seedGlobalEq());
    expect(parsed?.masterOn).toBe(true);
    expect(parseGlobalEq(dumpOf(seedGlobalEq(), 0))?.masterOn).toBe(false);
  });

  it('reports an unknown master as null, and rejects a wrong length, NaN or no dump', () => {
    expect(parseGlobalEq(dumpOf(seedGlobalEq(), null))?.masterOn).toBeNull();
    expect(parseGlobalEq(dumpOf(seedGlobalEq(), 7))?.masterOn).toBeNull();
    expect(parseGlobalEq(dumpOf(seedGlobalEq().slice(0, 30)))).toBeNull();
    expect(parseGlobalEq(dumpOf([...seedGlobalEq(), 0]))).toBeNull();
    expect(parseGlobalEq(dumpOf(seedGlobalEq().map((v, i) => (i === 4 ? Number.NaN : v))))).toBeNull();
    expect(parseGlobalEq({ slot: 0 })).toBeNull();
    expect(parseGlobalEq(null)).toBeNull();
  });
});

describe('sameEqValue and diffGlobalEq', () => {
  it('ignores float32 noise but sees a real step', () => {
    expect(sameEqValue(9, 0.71, Math.fround(0.71))).toBe(true);
    expect(sameEqValue(10, 3.1, Math.fround(3.1))).toBe(true);
    expect(sameEqValue(10, 3.1, 3.2)).toBe(false);
    expect(sameEqValue(8, 1000, 1001)).toBe(false);
  });

  it('lists what differs by index, only over the editable floats and the master', () => {
    const a = seeded();
    const b = seeded();
    expect(diffGlobalEq(a, b)).toEqual([]);
    b.values[10] = 4;
    b.values[3] = 99; // not edited by the app
    b.masterOn = false;
    const changes = diffGlobalEq(a, b);
    expect(changes.map((c) => c.index)).toEqual([10, 'master']);
    expect(changes[0]).toEqual({ index: 10, from: 0, to: 4 });
    expect(changes[1]).toEqual({ index: 'master', from: 1, to: 0 });
  });

  it('does not count an unknown master as a difference', () => {
    const a = seeded();
    const b = { ...seeded(), masterOn: null };
    expect(diffGlobalEq(a, b)).toEqual([]);
  });
});

describe('formatting and reading', () => {
  it('formats frequency, gain and Q', () => {
    expect(formatEqFreq(100)).toBe('100 Hz');
    expect(formatEqFreq(1000)).toBe('1 kHz');
    expect(formatEqFreq(2500)).toBe('2.5 kHz');
    expect(formatEqFreq(20000)).toBe('20 kHz');
    expect(formatEqGain(3)).toBe('+3.0 dB');
    expect(formatEqGain(-2.26)).toBe('-2.3 dB');
    expect(formatEqGain(0)).toBe('0.0 dB');
    expect(formatEqQ(0.71)).toBe('0.71');
  });

  it('detects a cut at its OFF end and sections that are on', () => {
    const state = seeded();
    const [low, band1, , , , high] = EQ_SECTIONS;
    expect(eqCutIsOff(state, low)).toBe(true);
    expect(eqCutIsOff(state, high)).toBe(false);
    expect(eqCutIsOff(state, band1)).toBe(false);
    state.values[1] = 80;
    state.values[28] = 20001;
    expect(eqCutIsOff(state, low)).toBe(false);
    expect(eqCutIsOff(state, high)).toBe(true);
    expect(eqIsOn(state, band1)).toBe(true);
    state.values[7] = 0;
    expect(eqIsOn(state, band1)).toBe(false);
  });

  it('names values for messages', () => {
    expect(eqValueName(10)).toBe('Band 1 gain');
    expect(eqValueName(GLOBAL_EQ_LEVEL)).toBe('Level');
    expect(eqValueName('master')).toBe('Master on/off');
    expect(eqValueName(1)).toBe('Low Cut frequency');
    expect(eqValueName(3)).toBe('value 3');
  });
});
