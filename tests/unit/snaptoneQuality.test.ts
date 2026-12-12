import { describe, it, expect, vi } from 'vitest';
vi.setConfig({ testTimeout: 90000 })
import { classify, compareRanges, thdDb, verdictLine, THRESHOLDS, BAND_CENTERS_HZ, type LevelQuality, type Metrics } from '@/core/snaptone/quality';
import { mulberry32 } from '@/core/snaptone/dsp';

const FS = 48000;
const noise = (n: number, seed = 1): Float64Array => { const r = mulberry32(seed); return Float64Array.from({ length: n }, () => r() - 0.5); };
const all = (n: number): [number, number][] => [[0, n]];
const lowpass = (x: Float64Array, a: number): Float64Array => { const y = new Float64Array(x.length); let s = 0; for (let i = 0; i < x.length; i++) y[i] = s = s + a * (x[i] - s); return y; };

describe('compareRanges', () => {
  const ref = noise(FS);
  it('identical signals: ESR floor, no level or spectral difference', () => {
    const m = compareRanges(ref, ref, all(ref.length), FS);
    expect(m.esrDb).toBeLessThan(-100);
    expect(m.levelDiffDb).toBeCloseTo(0, 6);
    expect(m.weightedSpectralDiffDb).toBeLessThan(1e-6);
    expect(m.bandDiffDb.length).toBe(BAND_CENTERS_HZ.length);
  });
  it('a pure gain shows as level difference and plain ESR, but not after the best gain', () => {
    const got = ref.map((v) => 0.5 * v);
    const m = compareRanges(ref, got, all(ref.length), FS);
    expect(m.levelDiffDb).toBeCloseTo(-6.02, 1);
    expect(m.esrDb).toBeCloseTo(-6.02, 1);
    expect(m.esrBestGainDb).toBeLessThan(-100);
    expect(m.bestGainDb).toBeCloseTo(6.02, 1);
    expect(m.weightedSpectralDiffDb).toBeLessThan(1e-6); // level offset is removed from the spectral summary
  });
  it('a low-pass is a spectral difference, larger in the top bands', () => {
    const m = compareRanges(ref, lowpass(ref, 0.2), all(ref.length), FS);
    expect(m.weightedSpectralDiffDb).toBeGreaterThan(3);
    expect(m.bandDiffDb[9]).toBeLessThan(m.bandDiffDb[2] - 6);
  });
  it('an inverted signal is a large error (polarity is part of the target)', () => {
    const m = compareRanges(ref, ref.map((v) => -v), all(ref.length), FS);
    expect(m.esrDb).toBeGreaterThan(5);
  });
});

describe('thdDb', () => {
  const tone = (clip: number): Float64Array => Float64Array.from({ length: FS }, (_, i) => Math.max(-clip, Math.min(clip, Math.sin((2 * Math.PI * 196 * i) / FS))));
  it('is very low for a pure tone and rises with clipping', () => {
    const pure = thdDb(tone(10), 0, FS, FS), soft = thdDb(tone(0.7), 0, FS, FS), hard = thdDb(tone(0.2), 0, FS, FS);
    expect(pure).toBeLessThan(-80);
    expect(soft).toBeGreaterThan(pure + 40);
    expect(hard).toBeGreaterThan(soft);
    expect(hard).toBeGreaterThan(-12);
  });
});

const m = (over: Partial<Metrics>): Metrics => ({ esrDb: -20, esrBestGainDb: -20, bestGainDb: 0, levelDiffDb: 0, bandDiffDb: [], weightedSpectralDiffDb: 1, ...over });
const lq = (peakDb: number, verdict: LevelQuality['verdict'], over: Partial<Metrics> = {}, thd = [-20, -20]): LevelQuality => ({ peakDb, all: m(over), byKind: {}, thdNamDb: thd[0], thdModelDb: thd[1], verdict });

describe('verdict', () => {
  it('classifies at the documented thresholds', () => {
    const c = THRESHOLDS.close, n = THRESHOLDS.noticeable;
    expect(classify(m({}), 0)).toBe('close');
    expect(classify(m({ esrBestGainDb: c.esrBestGainDb + 0.1 }), 0)).toBe('noticeably different');
    expect(classify(m({ levelDiffDb: -(c.levelDiffDb + 0.1) }), 0)).toBe('noticeably different');
    expect(classify(m({ weightedSpectralDiffDb: c.spectralDiffDb + 0.1 }), 0)).toBe('noticeably different');
    expect(classify(m({}), c.thdDiffDb + 0.1)).toBe('noticeably different');
    expect(classify(m({ esrBestGainDb: n.esrBestGainDb + 0.1 }), 0)).toBe('very different');
    expect(classify(m({ levelDiffDb: n.levelDiffDb + 0.1 }), 0)).toBe('very different');
    expect(classify(m({ weightedSpectralDiffDb: n.spectralDiffDb + 0.1 }), 0)).toBe('very different');
    expect(classify(m({}), -(n.thdDiffDb + 0.1))).toBe('very different');
  });
  it('a real mismatch gets worse verdicts: lowpassed noise vs noise', () => {
    const ref = noise(FS * 2, 5), got = lowpass(ref, 0.15);
    const mm = compareRanges(ref, got, all(ref.length), FS);
    expect(classify(mm, 0)).not.toBe('close');
  });
  it('writes one plain-English line', () => {
    expect(verdictLine([])).toMatch(/No levels/);
    expect(verdictLine([lq(-20, 'close'), lq(-3, 'close')])).toBe('Close to the NAM at all 2 levels checked.');
    expect(verdictLine([lq(-20, 'very different'), lq(-3, 'very different')])).toMatch(/^Very different/);
    const line = verdictLine([lq(-20, 'close'), lq(-3, 'noticeably different', { levelDiffDb: -3, esrBestGainDb: -8 }, [-20, -8])]);
    expect(line).toMatch(/^Close at -20 dBFS; noticeably different at -3 dBFS \(worst: -3 dBFS: level -3\.0 dB, distortion \+12\.0 dB, waveform error -8\.0 dB\)\.$/);
  });
});
