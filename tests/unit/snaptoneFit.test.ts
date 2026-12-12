import { describe, it, expect, vi } from 'vitest';
vi.setConfig({ testTimeout: 90000 })
import { buildSnapTone, parseSnapTone, validateGp200SnapTone, SNAPTONE, type SnapToneParams } from '@/core/snaptone/container';
import { highpassBiquad, minPhaseFromLogMag } from '@/core/snaptone/dsp';
import { fitSnapToneToTarget } from '@/core/snaptone/fit';
import { CURVE_FORMS, DEFAULT_HYPOTHESIS, FORM_ASYM_TANH, FORM_SOFTCLIP_POSNEG, runHypothesis, type SnapToneHypothesis } from '@/core/snaptone/hypothesis';
import { evaluateQuality, renderValidation } from '@/core/snaptone/quality';
import type { FitTarget } from '@/core/snaptone/target';

const H = DEFAULT_HYPOTHESIS;
const IDENT = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };

/** A known SnapTone: 40 Hz high-pass, gentle presence bump in arr1, a short resonant arr2, soft-clip curve (drives 4 and 3). */
function knownTone(): SnapToneParams {
  const fs = H.sampleRate, n = 2048;
  const logMag = new Float64Array(n / 2 + 1);
  for (let k = 0; k <= n / 2; k++) {
    const f = (k * fs) / n;
    logMag[k] = 0.6 * Math.exp(-0.5 * (Math.log2(Math.max(f, 20) / 2500) / 0.9) ** 2);
  }
  const arr1 = Float32Array.from(minPhaseFromLogMag(logMag, n, 128, 24));
  const arr2 = new Float32Array(300);
  for (let i = 0; i < arr2.length; i++) arr2[i] = (i === 4 ? 0.4 : 0) + 0.2 * Math.exp(-i / 40) * Math.cos((2 * Math.PI * 1800 * i) / fs);
  return { biquadA: IDENT, biquadB: highpassBiquad(40, Math.SQRT1_2, fs), curve: FORM_SOFTCLIP_POSNEG.toBlobNumbers([4, 3]), arr1, arr2 };
}

/** The fake "NAM": the known SnapTone's output with the hypothesis polarity (so the fit has to undo it). */
function fakeTarget(known: SnapToneParams, h: SnapToneHypothesis = H): FitTarget {
  return { sampleRate: h.sampleRate, render: (x) => Float32Array.from(runHypothesis(known, h, x), (v) => h.polarity * v) };
}

describe('fitSnapTone synthetic round trip', () => {
  const known = knownTone();
  const target = fakeTarget(known);
  const result = fitSnapToneToTarget(target, H, {});

  it('finds the high-pass and a curve of the right strength', () => {
    const hp = result.report.highpass;
    expect(hp).not.toBeNull();
    expect(hp!.fc).toBeGreaterThan(40 / 1.6);
    expect(hp!.fc).toBeLessThan(40 * 1.6);
    // drives are searched jointly with the broad-EQ split, so only the order of magnitude is claimed
    for (const d of result.report.theta) { expect(d).toBeGreaterThan(4 / 3); expect(d).toBeLessThan(4 * 3); }
  });

  it('reproduces the known output on held-out material (stated accuracy: ESR <= -18 dB at -40..-20 dBFS, <= -9 dB at -3 dBFS)', () => {
    const q = evaluateQuality(renderValidation(target, H), result.params, H);
    for (const l of q.levels) {
      expect(Math.abs(l.all.levelDiffDb)).toBeLessThan(1);
      expect(l.all.weightedSpectralDiffDb).toBeLessThan(2);
      expect(l.all.esrDb).toBeLessThan(l.peakDb <= -20 ? -18 : -9);
    }
  });

  it('is much better than the same fit with the curve left out when the system saturates', () => {
    const lin = fitSnapToneToTarget(target, H, { linearOnly: true });
    lin.report.theta.forEach((v, i) => expect(v).toBeCloseTo(CURVE_FORMS[0].transparent[i], 9));
    const val = renderValidation(target, H, [-3]);
    const a = evaluateQuality(val, result.params, H).levels[0];
    const b = evaluateQuality(val, lin.params, H).levels[0];
    expect(a.all.esrDb).toBeLessThan(b.all.esrDb - 3);
  });

  it('writes a valid GP-200 blob that parses back', () => {
    const blob = buildSnapTone(result.params);
    expect(validateGp200SnapTone(blob)).toBeNull();
    const back = parseSnapTone(blob);
    expect(back.arr1.length).toBe(SNAPTONE.ARR1_TAPS);
    expect(back.arr2.length).toBeLessThanOrEqual(SNAPTONE.ARR2_MAX);
    expect(Array.from(back.arr2)).toEqual(Array.from(result.params.arr2));
    for (const v of [...back.arr1, ...back.arr2, ...back.curve]) expect(Number.isFinite(v)).toBe(true);
    expect(result.report.warnings.filter((w) => w.includes('non-finite'))).toEqual([]);
  });
});

describe('fitSnapTone behaviour', () => {
  it('inverts a pure delayed, inverted gain (the linear part) to high accuracy', () => {
    const t: FitTarget = { sampleRate: 48000, render: (x) => { const y = new Float32Array(x.length); for (let i = 3; i < x.length; i++) y[i] = -0.5 * x[i - 3]; return y; } };
    const r = fitSnapToneToTarget(t, H, { linearOnly: true });
    expect(r.report.trainEsrDb).toBeLessThan(-40);
    expect(r.params.arr2[3]).toBeCloseTo(0.5, 1); // polarity -1: the chain must output the inverted signal
  });

  it('removes the model offset and reports it', () => {
    const t: FitTarget = { sampleRate: 48000, render: (x) => Float32Array.from(x, (v) => 0.3 * v + 0.05) };
    const r = fitSnapToneToTarget(t, { ...H, polarity: 1 }, { linearOnly: true });
    expect(r.report.dcOffset).toBeCloseTo(0.05, 4);
    expect(r.report.trainEsrDb).toBeLessThan(-30);
  });

  it('honours polarity, outputScale and inputScale of the hypothesis', () => {
    const t: FitTarget = { sampleRate: 48000, render: (x) => Float32Array.from(x, (v) => 0.4 * v) };
    const h2: SnapToneHypothesis = { ...H, polarity: 1, outputScale: 2, inputScale: 3 };
    const r = fitSnapToneToTarget(t, h2, { linearOnly: true });
    const x = Float32Array.from({ length: 2000 }, (_, i) => 0.1 * Math.sin(i * 0.05));
    const y = runHypothesis(r.params, h2, x);
    let e = 0, s = 0;
    for (let i = 100; i < x.length; i++) { e += (y[i] - 0.4 * x[i]) ** 2; s += (0.4 * x[i]) ** 2; }
    expect(10 * Math.log10(e / s)).toBeLessThan(-30);
  });

  it('refuses an order where arr2 comes before the curve, and runs other legal orders', () => {
    const known = knownTone();
    const target = fakeTarget(known);
    expect(() => fitSnapToneToTarget(target, { ...H, order: ['ir2', 'curve', 'ir1'] })).toThrow(/after the curve/);
    const h2: SnapToneHypothesis = { ...H, order: ['biquadB', 'curve', 'ir1', 'ir2'] };
    const r = fitSnapToneToTarget(fakeTarget(known, h2), h2, { maxEvals: 30 });
    expect(r.report.warnings.filter((w) => w.includes('non-finite'))).toEqual([]);
    expect(Number.isFinite(r.report.trainEsrDb)).toBe(true);
  });

  it('works with another curve form and reports progress', () => {
    const calls: number[] = [];
    const h2: SnapToneHypothesis = { ...H, curveForm: FORM_ASYM_TANH };
    const known: SnapToneParams = { ...knownTone(), curve: FORM_ASYM_TANH.toBlobNumbers([0.3, 3, 3]) };
    const r = fitSnapToneToTarget(fakeTarget(known, h2), h2, { maxEvals: 40 }, (f) => calls.push(f));
    expect(r.report.theta.length).toBe(3);
    expect(calls[0]).toBe(0);
    expect(calls[calls.length - 1]).toBe(1);
    expect(calls.every((v) => v >= 0 && v <= 1)).toBe(true);
  });

  it('resamples when the model runs at another rate', () => {
    const known = knownTone();
    const fast = fakeTarget(known);
    const slow: FitTarget = { sampleRate: 44100, render: fast.render }; // a stand-in model, only the rate differs
    const r = fitSnapToneToTarget(slow, H, { linearOnly: true, durationScale: 0.5 });
    expect(Number.isFinite(r.report.trainEsrDb)).toBe(true);
  });

  it('keeps within the speed budget for ~12 s of excitation (loose: 20 s)', () => {
    const t0 = performance.now();
    fitSnapToneToTarget(fakeTarget(knownTone()), H, {});
    expect(performance.now() - t0).toBeLessThan(20000);
  });
});

describe('curve forms', () => {
  it('map shape parameters to blob numbers and back', () => {
    for (const f of CURVE_FORMS) {
      const theta = f.params.map((p) => (p.log ? Math.sqrt(p.min * p.max) : p.init));
      const blob = f.toBlobNumbers(theta);
      const back = f.fromBlobNumbers?.(blob);
      if (back) back.forEach((v, i) => expect(v).toBeCloseTo(theta[i], 4));
    }
  });
  it('transparent parameters give a straight line (up to a gain) for guitar-level input', () => {
    for (const f of CURVE_FORMS) {
      const blob = f.toBlobNumbers(f.transparent);
      const slope = f.apply(0.1, blob) / 0.1;
      for (const x of [-0.8, -0.1, 0.1, 0.8]) expect(Math.abs(f.apply(x, blob) / slope - x)).toBeLessThan(0.01);
    }
  });
});
