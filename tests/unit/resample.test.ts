import { describe, it, expect } from 'vitest';
import { resample, resampledLength } from '@/core/resample';

function sine(freq: number, rate: number, seconds: number, amp = 0.8): Float32Array {
  const n = Math.round(rate * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / rate);
  return out;
}

/** Amplitude and phase-free check: correlate against the ideal tone. */
function amplitudeAt(sig: Float32Array, freq: number, rate: number, from: number, to: number): number {
  let c = 0;
  let s = 0;
  for (let i = from; i < to; i++) {
    c += sig[i] * Math.cos((2 * Math.PI * freq * i) / rate);
    s += sig[i] * Math.sin((2 * Math.PI * freq * i) / rate);
  }
  return (2 * Math.hypot(c, s)) / (to - from);
}

describe('resample', () => {
  it('copies when the rates match', () => {
    const a = Float32Array.from([1, 2, 3]);
    const b = resample(a, 44100, 44100);
    expect(Array.from(b)).toEqual([1, 2, 3]);
    expect(b).not.toBe(a);
  });

  it('computes the output length', () => {
    expect(resampledLength(48000, 48000, 44100)).toBe(44100);
    expect(resample(new Float32Array(4800), 48000, 44100)).toHaveLength(4410);
    expect(resample(new Float32Array(4800), 48000, 44100, 100)).toHaveLength(100);
    expect(resample(new Float32Array(10), 48000, 44100, 5000)).toHaveLength(9);
  });

  it.each([48000, 96000, 22050])('keeps a 1 kHz sine at %i Hz', (rate) => {
    const out = resample(sine(1000, rate, 0.2), rate, 44100);
    const mid0 = 2000;
    const mid1 = out.length - 2000;
    expect(amplitudeAt(out, 1000, 44100, mid0, mid1)).toBeGreaterThan(0.8 * 0.99);
    expect(amplitudeAt(out, 1000, 44100, mid0, mid1)).toBeLessThan(0.8 * 1.01);
    // Frequency is right: sample-by-sample match to the ideal tone.
    let worst = 0;
    for (let i = mid0; i < mid1; i++) {
      worst = Math.max(worst, Math.abs(out[i] - 0.8 * Math.sin((2 * Math.PI * 1000 * i) / 44100)));
    }
    expect(worst).toBeLessThan(0.01);
  });

  it('filters out a 30 kHz tone when going from 96 kHz to 44.1 kHz', () => {
    const out = resample(sine(30000, 96000, 0.1, 1), 96000, 44100);
    let peak = 0;
    for (let i = 1500; i < out.length - 1500; i++) peak = Math.max(peak, Math.abs(out[i]));
    expect(peak).toBeLessThan(0.01);
  });

  it('does not boost the start of the signal', () => {
    const input = new Float32Array(2000);
    input[0] = 1;
    const out = resample(input, 48000, 44100, 50);
    expect(Math.abs(out[0])).toBeLessThan(1.01);
    expect(Math.abs(out[0])).toBeGreaterThan(0.85);
  });
});
