import { describe, it, expect } from 'vitest';
import type { SnapToneParams } from '@/core/snaptone/container';
import {
  biquadFilter, biquadResponse, curveAsymTanh, curveIdentity, curveSoftClipPosNeg, curveSymTanh,
  fir, firDirect, firFft, firMagnitude, processSnapTone,
} from '@/core/snaptone/model';

function noise(n: number, seed = 1): Float64Array {
  let s = seed;
  return Float64Array.from({ length: n }, () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x80000000 - 1;
  });
}
const maxDiff = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
};
const hp = { b0: 0.9963, b1: -1.9926, b2: 0.9963, a1: -1.9926, a2: 0.9926 };
const ident = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };

function params(): SnapToneParams {
  return {
    biquadA: ident, biquadB: hp, curve: [0.04, 0.05, 61, 50],
    arr1: Float32Array.from(noise(128, 3), (v) => v * 0.2),
    arr2: Float32Array.from(noise(2048, 4), (v, i) => v * Math.exp(-i / 300)),
  };
}

describe('biquadFilter', () => {
  it('identity passes the signal', () => {
    const x = noise(64);
    expect(Array.from(biquadFilter(ident, x))).toEqual(Array.from(x));
  });
  it('df1 and df2 agree', () => {
    const x = noise(2000, 9);
    expect(maxDiff(biquadFilter(hp, x, 'df1'), biquadFilter(hp, x, 'df2'))).toBeLessThan(1e-9);
  });
  it('impulse response of a known filter: y[0]=b0, y[1]=b1-a1*b0', () => {
    const q = { b0: 0.5, b1: 0.25, b2: 0, a1: -0.5, a2: 0 };
    const y = biquadFilter(q, Float64Array.of(1, 0, 0, 0));
    expect(y[0]).toBeCloseTo(0.5, 12);
    expect(y[1]).toBeCloseTo(0.25 + 0.25, 12);
    expect(y[2]).toBeCloseTo(0.25, 12);
  });
  it('a high-pass kills DC and passes the top', () => {
    const [dr, di] = biquadResponse(hp, 1e-3, 48000);
    expect(Math.hypot(dr, di)).toBeLessThan(1e-3);
    expect(Math.hypot(...biquadResponse(hp, 10000, 48000))).toBeCloseTo(1, 3);
    expect(Math.hypot(...biquadResponse(hp, 20, 48000))).toBeLessThan(0.35);
  });
  it('time-domain output matches the frequency response on a sine', () => {
    const fs = 48000, f = 60;
    const x = Float64Array.from({ length: 48000 }, (_, n) => Math.sin((2 * Math.PI * f * n) / fs));
    const y = biquadFilter(hp, x);
    let peak = 0;
    for (let n = 24000; n < 48000; n++) peak = Math.max(peak, Math.abs(y[n]));
    expect(peak).toBeCloseTo(Math.hypot(...biquadResponse(hp, f, fs)), 2);
  });
});

describe('FIR', () => {
  it('direct convolution of a known case', () => {
    expect(Array.from(firDirect([1, 2, 3], [1, 0, 0, 0, 1]))).toEqual([1, 2, 3, 0, 1]);
  });
  it('FFT overlap-add equals direct for 2048 taps on a long signal', () => {
    const h = noise(2048, 5);
    const x = noise(20000, 6);
    expect(maxDiff(firFft(h, x), firDirect(h, x))).toBeLessThan(1e-9);
  });
  it('FFT handles short signals, tiny filters and odd lengths', () => {
    for (const [hl, xl] of [[1, 5], [3, 1], [128, 1000], [100, 7], [2048, 2049]]) {
      const h = noise(hl, 7), x = noise(xl, 8);
      expect(maxDiff(firFft(h, x), firDirect(h, x))).toBeLessThan(1e-9);
    }
    expect(firFft([], [1, 2]).length).toBe(2);
    expect(firFft([1], []).length).toBe(0);
  });
  it('fir() picks a path with the same answer', () => {
    const h = noise(200, 1), x = noise(1000, 2);
    expect(maxDiff(fir(h, x), firDirect(h, x))).toBeLessThan(1e-9);
  });
  it('firMagnitude of a unit impulse is 1 and of a 2-tap average nulls at Nyquist', () => {
    expect(firMagnitude([1], 1000, 48000)).toBeCloseTo(1, 12);
    expect(firMagnitude([0.5, 0.5], 24000, 48000)).toBeLessThan(1e-9);
  });
});

describe('curve guesses', () => {
  const c = [0.04, 0.05, 61, 50];
  it('are zero at the origin (asym tanh bias removed) and bounded', () => {
    for (const f of [curveAsymTanh, curveSoftClipPosNeg, curveSymTanh]) {
      expect(f(0, c)).toBeCloseTo(0, 12);
      expect(Math.abs(f(100, c))).toBeLessThan(2.1);
      expect(Math.abs(f(-100, c))).toBeLessThan(2.1);
    }
  });
  it('are asymmetric where claimed', () => {
    expect(curveSoftClipPosNeg(1, c)).toBeCloseTo(0.04, 6);
    expect(curveSoftClipPosNeg(-1, c)).toBeCloseTo(-0.05, 6);
    expect(curveSymTanh(1, c)).toBeCloseTo(-curveSymTanh(-1, c), 12);
    expect(curveAsymTanh(0.05, c)).not.toBeCloseTo(-curveAsymTanh(-0.05, c), 3);
  });
  it('identity returns the input', () => expect(curveIdentity(0.3, c)).toBe(0.3));
});

describe('processSnapTone', () => {
  const p = params();
  const x = noise(3000, 11);

  it('default order with identity curve equals chaining the stages by hand', () => {
    const want = firDirect(p.arr2, firDirect(p.arr1, biquadFilter(p.biquadB, biquadFilter(p.biquadA, x))));
    expect(maxDiff(processSnapTone(p, x), want)).toBeLessThan(1e-9);
  });
  it('an empty order is a copy', () => {
    expect(Array.from(processSnapTone(p, x, { order: [] }))).toEqual(Array.from(x));
  });
  it('order matters once the curve is nonlinear', () => {
    const a = processSnapTone(p, x, { order: ['ir1', 'curve', 'ir2'], curve: curveSymTanh });
    const b = processSnapTone(p, x, { order: ['curve', 'ir1', 'ir2'], curve: curveSymTanh });
    expect(maxDiff(a, b)).toBeGreaterThan(1e-3);
  });
  it('linear stages commute', () => {
    const a = processSnapTone(p, x, { order: ['biquadB', 'ir1', 'ir2'] });
    const b = processSnapTone(p, x, { order: ['ir2', 'ir1', 'biquadB'] });
    expect(maxDiff(a, b)).toBeLessThan(1e-9);
  });
  it('passes curve params and input gain through', () => {
    const y = processSnapTone(p, Float64Array.of(1), { order: ['curve'], curve: (v, c) => v * c[0], curveParams: [3], inputGain: 2 });
    expect(y[0]).toBe(6);
    const d = processSnapTone(p, Float64Array.of(1), { order: ['curve'], curve: (v, c) => v + c[3] });
    expect(d[0]).toBeCloseTo(1 + 50, 4);
  });
  it('uses the fast FIR path on long signals consistently', () => {
    const long = noise(30000, 12);
    const fast = processSnapTone(p, long, { order: ['ir2'] });
    expect(maxDiff(fast, firDirect(p.arr2, long))).toBeLessThan(1e-9);
  });
  it('rejects an unknown stage and df2 option works', () => {
    expect(() => processSnapTone(p, x, { order: ['nope' as never] })).toThrow(/unknown/);
    const a = processSnapTone(p, x, { order: ['biquadB'], biquadForm: 'df2' });
    expect(maxDiff(a, biquadFilter(hp, x, 'df1'))).toBeLessThan(1e-9);
  });
});
