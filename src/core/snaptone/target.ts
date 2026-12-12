/**
 * The thing a SnapTone is fitted to: any function from an input signal to an output
 * signal at a known sample rate. A NAM model is the real case; tests use a fake one.
 */
import { renderNam, type NamModel } from '../nam/index.ts';
import { resample } from './resample.ts';

export interface FitTarget {
  /** Rate `render` works at (a NAM model's own rate). */
  sampleRate: number;
  /** Render a signal given at `sampleRate`; the result has the same length. */
  render(input: Float32Array, onProgress?: (fraction: number) => void): Float32Array;
}

/** Target backed by a NAM model (throws NamUnsupportedError if the model is not usable). */
export function namTarget(model: NamModel): FitTarget {
  return {
    sampleRate: model.info.sampleRate,
    render: (input, onProgress) => renderNam(model, input, onProgress),
  };
}

/**
 * Run `signal` (at `rate`, the hypothesis rate) through the target, resampling to the
 * target's rate and back when they differ. Result: float64, same length as `signal`.
 */
export function renderThrough(target: FitTarget, signal: Float32Array, rate: number, onProgress?: (fraction: number) => void): Float64Array {
  if (rate === target.sampleRate) {
    const out = target.render(signal, onProgress);
    return Float64Array.from(out);
  }
  const up = resample(signal, rate, target.sampleRate);
  const f32 = Float32Array.from(up);
  const rendered = target.render(f32, onProgress);
  const back = resample(rendered, target.sampleRate, rate);
  const out = new Float64Array(signal.length);
  out.set(back.subarray(0, Math.min(back.length, out.length)));
  return out;
}
