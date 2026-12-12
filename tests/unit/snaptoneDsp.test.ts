import { describe, it, expect, vi } from 'vitest';
vi.setConfig({ testTimeout: 90000 })
import { resample } from '@/core/snaptone/resample';
import { fitExcitation, validationSignal, FIT_LEVELS_DB } from '@/core/snaptone/excitation';
import { FFT, fftConvolve, minPhaseFromLogMag, highpassBiquad, mulberry32 } from '@/core/snaptone/dsp';
import { firDirect, biquadResponse } from '@/core/snaptone/model';

const sine = (f: number, fs: number, n: number, amp = 0.5): Float64Array => Float64Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / fs));
const rms = (x: ArrayLike<number>, a: number, b: number): number => {
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  return Math.sqrt(s / (b - a));
};

describe('resample', () => {
  it('keeps length ratio and passes a tone at 48k -> 44.1k -> 48k', () => {
    const x = sine(1000, 48000, 48000);
    const down = resample(x, 48000, 44100);
    expect(down.length).toBe(44100);
    const back = resample(down, 44100, 48000);
    expect(back.length).toBe(48000);
    let worst = 0;
    for (let i = 2000; i < 46000; i++) worst = Math.max(worst, Math.abs(back[i] - x[i]));
    expect(worst).toBeLessThan(2e-3);
  });
  it('is the identity at equal rates and has unit DC gain', () => {
    const x = Float64Array.from({ length: 100 }, () => 0.25);
    expect(Array.from(resample(x, 48000, 48000))).toEqual(Array.from(x));
    const y = resample(x, 48000, 44100);
    expect(Math.abs(y[50] - 0.25)).toBeLessThan(1e-9);
  });
  it('removes what the lower rate cannot hold (anti-aliasing)', () => {
    const x = sine(15000, 48000, 24000); // above half of 22.05k
    const y = resample(x, 48000, 22050);
    expect(rms(y, 200, y.length - 200)).toBeLessThan(rms(x, 0, x.length) * 0.003); // > 50 dB down
  });
  it('handles a ratio that needs no table (odd rates) and upsampling', () => {
    const x = sine(500, 44100, 44100);
    const y = resample(x, 44100, 96001);
    const ref = sine(500, 96001, y.length);
    let worst = 0;
    for (let i = 3000; i < y.length - 3000; i++) worst = Math.max(worst, Math.abs(y[i] - ref[i]));
    expect(worst).toBeLessThan(2e-3);
  });
});

describe('excitation', () => {
  it('is deterministic for a seed and sample rate, and differs between seeds', () => {
    const a = fitExcitation(48000), b = fitExcitation(48000), c = fitExcitation(48000, { seed: 5 });
    expect(a.samples.length).toBe(b.samples.length);
    expect(Buffer.from(a.samples.buffer).equals(Buffer.from(b.samples.buffer))).toBe(true);
    expect(Buffer.from(a.samples.buffer).equals(Buffer.from(c.samples.buffer))).toBe(false);
    expect(a.segments).toEqual(b.segments);
  });
  it('is about 12 s, finite, covers -60..-3 dBFS and every piece peaks at its stated level', () => {
    const e = fitExcitation(48000);
    expect(e.samples.length / 48000).toBeGreaterThan(8);
    expect(e.samples.length / 48000).toBeLessThan(20);
    const levels = new Set(e.segments.filter((s) => s.kind !== 'silence').map((s) => s.peakDb));
    for (const l of FIT_LEVELS_DB) expect(levels.has(l)).toBe(true);
    for (const s of e.segments) {
      if (s.kind === 'silence') continue;
      let peak = 0;
      for (let i = s.start; i < s.end; i++) peak = Math.max(peak, Math.abs(e.samples[i]));
      expect(20 * Math.log10(peak)).toBeCloseTo(s.peakDb, 1);
    }
    for (const v of e.samples) expect(Number.isFinite(v)).toBe(true);
  });
  it('works at other rates and the validation signal is different material', () => {
    const f = fitExcitation(44100);
    expect(f.sampleRate).toBe(44100);
    const v = validationSignal(48000, -20);
    expect(v.segments.some((s) => s.kind === 'tone')).toBe(true);
    expect(v.segments.some((s) => s.kind === 'chord')).toBe(true);
    const f48 = fitExcitation(48000);
    const n = Math.min(v.samples.length, f48.samples.length);
    let same = 0;
    for (let i = 0; i < n; i++) if (v.samples[i] === f48.samples[i]) same++;
    expect(same / n).toBeLessThan(0.5); // silence aside, nothing shared
    expect(Buffer.from(validationSignal(48000, -20).samples.buffer).equals(Buffer.from(v.samples.buffer))).toBe(true);
  });
});

describe('dsp helpers', () => {
  it('FFT round-trips and matches a direct DFT', () => {
    const r = mulberry32(3);
    const n = 64;
    const re = Float64Array.from({ length: n }, () => r() - 0.5), im = new Float64Array(n);
    const re0 = re.slice();
    FFT.of(n).transform(re, im);
    let dr = 0, di = 0;
    for (let t = 0; t < n; t++) { dr += re0[t] * Math.cos((2 * Math.PI * 5 * t) / n); di -= re0[t] * Math.sin((2 * Math.PI * 5 * t) / n); }
    expect(re[5]).toBeCloseTo(dr, 9);
    expect(im[5]).toBeCloseTo(di, 9);
    FFT.of(n).transform(re, im, true);
    for (let i = 0; i < n; i++) expect(re[i]).toBeCloseTo(re0[i], 12);
  });
  it('FFT of every small size (the first two stages are unrolled) matches a direct complex DFT, both directions', () => {
    const r = mulberry32(5);
    for (const n of [2, 4, 8, 16]) {
      const re = Float64Array.from({ length: n }, () => r() - 0.5), im = Float64Array.from({ length: n }, () => r() - 0.5);
      const re0 = re.slice(), im0 = im.slice();
      FFT.of(n).transform(re, im);
      for (let k = 0; k < n; k++) {
        let sr = 0, si = 0;
        for (let t = 0; t < n; t++) {
          const w = (-2 * Math.PI * k * t) / n;
          sr += re0[t] * Math.cos(w) - im0[t] * Math.sin(w);
          si += re0[t] * Math.sin(w) + im0[t] * Math.cos(w);
        }
        expect(re[k]).toBeCloseTo(sr, 10);
        expect(im[k]).toBeCloseTo(si, 10);
      }
      FFT.of(n).transform(re, im, true);
      for (let i = 0; i < n; i++) { expect(re[i]).toBeCloseTo(re0[i], 12); expect(im[i]).toBeCloseTo(im0[i], 12); }
    }
  });
  it('fftConvolve equals direct convolution', () => {
    const r = mulberry32(9);
    const h = Float64Array.from({ length: 300 }, () => r() - 0.5), x = Float64Array.from({ length: 5000 }, () => r() - 0.5);
    const a = fftConvolve(h, x), b = firDirect(h, x);
    let worst = 0;
    for (let i = 0; i < x.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
    expect(worst).toBeLessThan(1e-10);
    // an odd number of blocks and a signal shorter than one block
    for (const len of [1100, 9, 2049]) {
      const xs = x.subarray(0, len), p = fftConvolve(h.subarray(0, 129), xs), q = firDirect(h.subarray(0, 129), xs);
      for (let i = 0; i < len; i++) expect(Math.abs(p[i] - q[i])).toBeLessThan(1e-10);
    }
  });
  it('minPhaseFromLogMag reproduces a smooth magnitude', () => {
    const n = 2048;
    const logMag = new Float64Array(n / 2 + 1);
    for (let k = 0; k <= n / 2; k++) logMag[k] = Math.log(1 + 1.2 * Math.exp(-0.5 * ((k - 100) / 60) ** 2));
    const h = minPhaseFromLogMag(logMag, n, 256, 0);
    const mean = logMag.reduce((s, v) => s + v, 0) / logMag.length;
    const re = new Float64Array(n), im = new Float64Array(n);
    re.set(h);
    FFT.of(n).transform(re, im);
    for (const k of [0, 50, 100, 150, 400]) expect(Math.log(Math.hypot(re[k], im[k])) + mean).toBeCloseTo(logMag[k], 1);
  });
  it('highpassBiquad is -3 dB at its corner for Q = 0.707', () => {
    const [re, im] = biquadResponse(highpassBiquad(80, Math.SQRT1_2, 48000), 80, 48000);
    expect(20 * Math.log10(Math.hypot(re, im))).toBeCloseTo(-3.01, 1);
  });
});
