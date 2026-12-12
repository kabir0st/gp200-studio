import { describe, it, expect, vi } from 'vitest';
vi.setConfig({ testTimeout: 90000 })
import { buildSnapTone, parseSnapTone, validateGp200SnapTone, SNAPTONE, type SnapToneParams } from '@/core/snaptone/container';
import { highpassBiquad, minPhaseFromLogMag } from '@/core/snaptone/dsp';
import { PRE_EQ_KNOTS_HZ, fitSnapToneToTarget } from '@/core/snaptone/fit';
import { CURVE_FORMS, DEFAULT_HYPOTHESIS, DISCARDED_GUESS_HYPOTHESIS, FORM_ASYM_TANH, FORM_EXPSAT, FORM_EXPSAT_SYM, MEASURED_HYPOTHESIS, fixedPostFir, runHypothesis, runHypothesisAligned, type SnapToneHypothesis } from '@/core/snaptone/hypothesis';
import { PEDAL_FIXED_DELAY, pedalFixedGainDb, pedalFixedMagnitude } from '@/core/snaptone/pedalFixed';
import { evaluateQuality, renderValidation } from '@/core/snaptone/quality';
import type { FitTarget } from '@/core/snaptone/target';

const H = DEFAULT_HYPOTHESIS;
/** The measured hypothesis without the fixed pedal response F (for tests that need an exactly invertible chain). */
const H0: SnapToneHypothesis = { ...H, fixedPost: false };
const IDENT = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };

/** A known SnapTone: 40 Hz post-curve high-pass, gentle presence bump in arr1, a short resonant arr2, exponential saturator (drive 3.5). */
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
  return { biquadA: IDENT, biquadB: highpassBiquad(40, Math.SQRT1_2, fs), curve: FORM_EXPSAT_SYM.toBlobNumbers([3.5]), arr1, arr2 };
}

/** The fake "NAM": the known SnapTone's output with the hypothesis polarity (so the fit has to undo it) and F's latency taken out. */
function fakeTarget(known: SnapToneParams, h: SnapToneHypothesis = H): FitTarget {
  return { sampleRate: h.sampleRate, render: (x) => Float32Array.from(runHypothesisAligned(known, h, x), (v) => h.polarity * v) };
}

describe('fitSnapTone synthetic round trip', () => {
  const known = knownTone();
  const target = fakeTarget(known);
  const result = fitSnapToneToTarget(target, H, {});

  it('puts a low DC-blocking high-pass after the curve (biquadB), a detected one in front (biquadA), and a curve of the right strength', () => {
    expect(result.report.highpass).toEqual({ fc: 20, q: Math.SQRT1_2 });
    // biquadA's corner is searched jointly with the drives (the pre-curve EQ decides what the curve sees), within 20..1500 Hz
    const a = result.report.highpassA;
    expect(a).not.toBeNull();
    expect(a!.fc).toBeGreaterThanOrEqual(20 - 1e-6);
    expect(a!.fc).toBeLessThanOrEqual(1500 + 1e-6);
    expect(result.report.preEq).not.toBeNull();
    expect(result.report.preEq!.knotsDb).toHaveLength(PRE_EQ_KNOTS_HZ.length);
    // drives are searched jointly with the pre-curve EQ and the broad-EQ split, so only the order of magnitude is claimed
    for (const d of result.report.theta) { expect(d).toBeGreaterThan(4 / 3); expect(d).toBeLessThan(4 * 3); }
  });

  it('with the joint pre-curve search off, biquadA is the detected high-pass (about 40 Hz here) and the fit is never better than with it on', () => {
    const old = fitSnapToneToTarget(target, H, { preEqEvals: 0 });
    expect(old.report.preEq).toBeNull();
    const a = old.report.highpassA;
    expect(a).not.toBeNull();
    expect(a!.fc).toBeGreaterThan(40 / 1.6);
    expect(a!.fc).toBeLessThan(40 * 1.6);
    expect(result.report.trainEsrDb).toBeLessThanOrEqual(old.report.trainEsrDb + 0.5);
  });

  it('reproduces the known output on held-out material (stated accuracy: ESR <= -15 dB at -40..-20 dBFS, <= -9 dB at -3 dBFS)', () => {
    const q = evaluateQuality(renderValidation(target, H), result.params, H);
    for (const l of q.levels) {
      expect(Math.abs(l.all.levelDiffDb)).toBeLessThan(1);
      expect(l.all.weightedSpectralDiffDb).toBeLessThan(2);
      expect(l.all.esrDb).toBeLessThan(l.peakDb <= -20 ? -15 : -9);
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
  it('inverts a pure delayed, inverted gain (the linear part) to high accuracy, with polarity -1', () => {
    const t: FitTarget = { sampleRate: 44100, render: (x) => { const y = new Float32Array(x.length); for (let i = 3; i < x.length; i++) y[i] = -0.5 * x[i - 3]; return y; } };
    const r = fitSnapToneToTarget(t, { ...H0, polarity: -1 }, { linearOnly: true, biquadB: 'identity', biquadA: 'identity' });
    expect(r.report.trainEsrDb).toBeLessThan(-40);
    expect(r.params.arr2[3]).toBeCloseTo(0.5, 1); // polarity -1: the chain must output the inverted signal
    const r1 = fitSnapToneToTarget(t, H0, { linearOnly: true, biquadB: 'identity', biquadA: 'identity' });
    expect(r1.params.arr2[3]).toBeCloseTo(-0.5, 1); // the measured polarity is +1: the chain follows the sign of the target
  });

  it('undoes the pedal fixed response F below 7 kHz (the whole pedal chain, F included, matches a flat target)', () => {
    const t: FitTarget = { sampleRate: 44100, render: (x) => Float32Array.from(x, (v) => 0.5 * v) };
    const r = fitSnapToneToTarget(t, H, { linearOnly: true, biquadB: 'identity', biquadA: 'identity' });
    const gainDb = (hz: number): number => {
      const x = Float32Array.from({ length: 44100 }, (_, i) => 0.05 * Math.sin((2 * Math.PI * hz * i) / 44100));
      const y = runHypothesisAligned(r.params, H, x);
      let e = 0, s = 0;
      for (let i = 4000; i < 40000; i++) { e += y[i] * y[i]; s += x[i] * x[i]; }
      return 10 * Math.log10(e / s);
    };
    const target = 20 * Math.log10(0.5);
    for (const hz of [200, 1000, 3000, 5000, 6000]) expect(Math.abs(gainDb(hz) - target)).toBeLessThan(0.8);
    // above 7 kHz nothing is compensated: F's roll-off remains (measured -3 dB or more at 8 kHz)
    expect(gainDb(9000)).toBeLessThan(target - 1.5);
  });

  it('removes the model offset and reports it', () => {
    const t: FitTarget = { sampleRate: 44100, render: (x) => Float32Array.from(x, (v) => 0.3 * v + 0.05) };
    const r = fitSnapToneToTarget(t, H0, { linearOnly: true, biquadB: 'identity', biquadA: 'identity' });
    expect(r.report.dcOffset).toBeCloseTo(0.05, 4);
    expect(r.report.trainEsrDb).toBeLessThan(-30);
  });

  it('honours polarity, outputScale and inputScale of the hypothesis', () => {
    const t: FitTarget = { sampleRate: 44100, render: (x) => Float32Array.from(x, (v) => 0.4 * v) };
    const h2: SnapToneHypothesis = { ...H0, polarity: 1, outputScale: 2, inputScale: 3 };
    const r = fitSnapToneToTarget(t, h2, { linearOnly: true, biquadB: 'identity', biquadA: 'identity' });
    const x = Float32Array.from({ length: 2000 }, (_, i) => 0.1 * Math.sin(i * 0.05));
    const y = runHypothesisAligned(r.params, h2, x);
    let e = 0, s = 0;
    for (let i = 100; i < x.length; i++) { e += (y[i] - 0.4 * x[i]) ** 2; s += (0.4 * x[i]) ** 2; }
    expect(10 * Math.log10(e / s)).toBeLessThan(-30);
  });

  it('refuses an order where arr2 comes before the curve, and runs other legal orders', () => {
    const known = knownTone();
    const target = fakeTarget(known);
    expect(() => fitSnapToneToTarget(target, { ...H, order: ['ir2', 'curve', 'ir1'] })).toThrow(/after the curve/);
    const h2: SnapToneHypothesis = { ...H, order: ['biquadB', 'ir1', 'curve', 'ir2'] }; // the discarded Valeton-style order still runs
    const r = fitSnapToneToTarget(fakeTarget(known, h2), h2, { maxEvals: 30 });
    expect(r.report.warnings.filter((w) => w.includes('non-finite'))).toEqual([]);
    expect(Number.isFinite(r.report.trainEsrDb)).toBe(true);
  });

  it('works with another curve form and reports progress', () => {
    const calls: number[] = [];
    const h2: SnapToneHypothesis = { ...H, curveForm: FORM_ASYM_TANH }; // a discarded guess form still plugs in
    const known: SnapToneParams = { ...knownTone(), curve: FORM_ASYM_TANH.toBlobNumbers([0.3, 3, 3]) };
    const r = fitSnapToneToTarget(fakeTarget(known, h2), h2, { maxEvals: 40 }, (f) => calls.push(f));
    expect(r.report.theta.length).toBe(3);
    expect(calls[0]).toBe(0);
    expect(calls[calls.length - 1]).toBe(1);
    expect(calls.every((v) => v >= 0 && v <= 1)).toBe(true);
  });

  it('resamples between the model rate (48 kHz) and the blob rate (44.1 kHz) and gets the gain right', () => {
    const model48: FitTarget = { sampleRate: 48000, render: (x) => Float32Array.from(x, (v) => 0.5 * v) };
    expect(H.sampleRate).toBe(44100);
    const r = fitSnapToneToTarget(model48, H0, { linearOnly: true, durationScale: 0.5, biquadB: 'identity', biquadA: 'identity' });
    expect(r.report.trainEsrDb).toBeLessThan(-25);
    expect(r.params.arr2.reduce((a, b) => a + b, 0)).toBeCloseTo(0.5, 1); // the DC gain survives the double resampling
  });

  it('can fit the old guess hypothesis (48 kHz, tanh, polarity -1) too, for comparison', () => {
    const d = DISCARDED_GUESS_HYPOTHESIS;
    expect(d.fixedPost).toBe(false);
    const t: FitTarget = { sampleRate: 48000, render: (x) => Float32Array.from(x, (v) => -0.3 * v) };
    const r = fitSnapToneToTarget(t, d, { linearOnly: true, durationScale: 0.5, biquadB: 'identity', biquadA: 'identity' });
    expect(r.report.trainEsrDb).toBeLessThan(-25);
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

describe('measured hypothesis and F', () => {
  it('is the default: order biquadA, arr1, curve, biquadB, arr2, exponential saturator, +1, 44.1 kHz, F', () => {
    expect(DEFAULT_HYPOTHESIS).toBe(MEASURED_HYPOTHESIS);
    expect(MEASURED_HYPOTHESIS.order).toEqual(['biquadA', 'ir1', 'curve', 'biquadB', 'ir2']);
    expect(MEASURED_HYPOTHESIS.curveForm.name).toBe('expsat');
    expect(MEASURED_HYPOTHESIS.polarity).toBe(1);
    expect(MEASURED_HYPOTHESIS.sampleRate).toBe(44100);
    expect(MEASURED_HYPOTHESIS.fixedPost).toBe(true);
    expect(MEASURED_HYPOTHESIS.inputScale).toBe(1);
    expect(MEASURED_HYPOTHESIS.outputScale).toBe(1);
  });

  it('F is a linear-phase FIR with 8 samples of delay and the measured treble roll-off', () => {
    const f = fixedPostFir(H)!;
    expect(f.length).toBe(2 * PEDAL_FIXED_DELAY + 1);
    for (let i = 0; i < f.length; i++) expect(f[i]).toBeCloseTo(f[f.length - 1 - i], 12);
    const db = (hz: number): number => 20 * Math.log10(pedalFixedMagnitude(f, hz, 44100));
    for (const hz of [100, 1000, 3000, 6500]) expect(Math.abs(db(hz) - pedalFixedGainDb(hz))).toBeLessThan(0.45);
    expect(Math.abs(db(10000) - (-4.2))).toBeLessThan(0.8);
    expect(db(18000)).toBeLessThan(-12);
    // an impulse comes out 8 samples later
    const out = runHypothesis({ biquadA: IDENT, biquadB: IDENT, curve: [1, 1, 1, 1], arr1: Float32Array.from({ length: 128 }, (_, i) => (i === 0 ? 1 : 0)), arr2: Float32Array.from({ length: 64 }, (_, i) => (i === 0 ? 1 : 0)) }, { ...H, curveForm: CURVE_FORMS.find((c) => c.name === 'none')! }, Float64Array.from({ length: 64 }, (_, i) => (i === 0 ? 1 : 0)));
    let peak = 0;
    for (let i = 1; i < out.length; i++) if (out[i] > out[peak]) peak = i;
    expect(peak).toBe(8);
  });

  it('the exponential saturator form has slope 1 at zero and saturates at 1/(K c2)', () => {
    const blob = FORM_EXPSAT.toBlobNumbers([20, 10]);
    expect(FORM_EXPSAT.apply(1e-4, blob) / 1e-4).toBeCloseTo(1, 2);
    expect(FORM_EXPSAT.apply(-1e-4, blob) / -1e-4).toBeCloseTo(1, 2);
    expect(FORM_EXPSAT.apply(10, blob)).toBeCloseTo(1 / (2.19 * 20), 4);
    expect(FORM_EXPSAT.apply(-10, blob)).toBeCloseTo(-1 / (2.19 * 10), 4);
  });
});
