// Experiment: which stage order / curve form makes a known SnapTone blob behave like the NAM model it was made from?
// Analysis only. Our own test signal (see makeSignal). Usage:
//   node scripts/snaptone-hypothesis.ts <model.nam> <blob.clo>
import { readFileSync } from 'node:fs';
import { parseNam, renderNam } from '../src/core/nam/index.ts';
import { parseSnapTone } from '../src/core/snaptone/container.ts';
import { processSnapTone, curveSoftClipPosNeg, curveAsymTanh, curveSymTanh, curveIdentity, type StageName, type CurveFn } from '../src/core/snaptone/model.ts';

const FS = 48000;
function rng(seed: number) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296) * 2 - 1; }
/** Plucked-string-like test signal of our own: decaying harmonic stacks + a little noise, peak-normalised to `peak`. */
export function makeSignal(seed: number, seconds: number, peak: number): Float32Array {
  const r = rng(seed), n = Math.floor(seconds * FS), x = new Float64Array(n);
  const notes = 12; 
  for (let k = 0; k < notes; k++) {
    const f0 = 82.4 * Math.pow(2, (Math.floor((r() + 1) * 12)) / 12) , start = Math.floor(k * n / notes), amp = 0.4 + 0.6 * Math.abs(r());
    for (let i = start; i < n; i++) {
      const t = (i - start) / FS, env = Math.exp(-t * 3);
      if (env < 1e-3) break;
      let v = 0;
      for (let h = 1; h <= 12; h++) v += Math.sin(2 * Math.PI * f0 * h * t + h) / h * Math.exp(-t * h * 0.5);
      x[i] += amp * env * v + 0.02 * env * r();
    }
  }
  let m = 0; for (const v of x) m = Math.max(m, Math.abs(v));
  const out = new Float32Array(n); for (let i = 0; i < n; i++) out[i] = (x[i] / m) * peak; return out;
}
const SKIP = 9600;
function esr(ref: ArrayLike<number>, y: ArrayLike<number>): number { // best-gain error-to-signal in dB
  let xy = 0, yy = 0, xx = 0; for (let i = SKIP; i < ref.length; i++) { xy += ref[i] * y[i]; yy += y[i] * y[i]; xx += ref[i] * ref[i]; }
  const g = xy / (yy || 1); let e = 0; for (let i = SKIP; i < ref.length; i++) { const d = ref[i] - g * y[i]; e += d * d; }
  return 10 * Math.log10((e || 1e-20) / (xx || 1e-20));
}
function perms<T>(a: T[]): T[][] { return a.length < 2 ? [a] : a.flatMap((v, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [v, ...p])); }

const [namPath, cloPath] = process.argv.slice(2);
const model = parseNam(readFileSync(namPath, 'utf8'));
const p = parseSnapTone(new Uint8Array(readFileSync(cloPath)));
const levels = (process.env.LEVELS ?? "0.03,0.1,0.3,0.9").split(",").map(Number);
const sigs = levels.map((l, i) => makeSignal(100 + i, 2, l));
const refs = sigs.map((s) => renderNam(model, s));
const curves: [string, CurveFn][] = [['posneg', curveSoftClipPosNeg], ['asym', curveAsymTanh], ['sym', curveSymTanh], ['none', curveIdentity]];
const gains = [0.0003,0.001,0.003, 0.01, 0.03, 0.1, 0.2,0.3,0.5, 1, 2,3, 10, 30,100];
const results: { desc: string; worst: number; per: number[] }[] = [];
const lin: StageName[] = ['biquadB', 'ir1', 'ir2'];
const orders: StageName[][] = [0, 1, 2, 3].map((k) => [...lin.slice(0, k), 'curve' as StageName, ...lin.slice(k)]);
for (const order of orders) {
  for (const [cn, cf] of curves) {
    if (cn === 'none' && order.indexOf('curve') > 0) continue;
    if (cn === 'none') { }
    for (const g of cn === 'none' ? [1] : gains) {
      // one global gain per hypothesis (levels share it); per-level error uses its own best output scale only jointly
      const outs = sigs.map((s) => processSnapTone(p, s, { order, curve: cf, inputGain: g }));
      // joint scale across levels
      let xy = 0, yy = 0; refs.forEach((r, k) => { for (let i = SKIP; i < r.length; i++) { xy += r[i] * outs[k][i]; yy += outs[k][i] ** 2; } });
      const gj = xy / (yy || 1);
      const per = refs.map((r, k) => esr(r, outs[k].map((v) => v * gj)));
      results.push({ desc: `${order.join('>')} curve=${cn} inGain=${g}`, worst: Math.max(...per), per });
    }
  }
}
results.sort((a, b) => a.worst - b.worst);
console.log(`NAM ${namPath} family=${model.info.family} vs ${cloPath}; levels ${levels.join(',')}; ESR dB after joint output scale (lower better)`);
for (const r of results.slice(0, 14)) console.log(r.worst.toFixed(1).padStart(7), r.per.map((v) => v.toFixed(1)).join(' '), r.desc);
