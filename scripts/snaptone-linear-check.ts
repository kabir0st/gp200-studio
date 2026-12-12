// Experiment: compare the small-signal frequency response of a NAM model (noise in, Welch estimate) with the
// magnitude response of the blob's linear stages (biquadB x arr1 x arr2). Analysis only.
//   node scripts/snaptone-linear-check.ts <model.nam> <blob.clo>
import { readFileSync } from 'node:fs';
import { parseNam, renderNam } from '../src/core/nam/index.ts';
import { parseSnapTone } from '../src/core/snaptone/container.ts';
import { biquadResponse, firMagnitude } from '../src/core/snaptone/model.ts';
const FS = 48000, N = 4096;
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) { const a = -2 * Math.PI / len; for (let i = 0; i < n; i += len) for (let k = 0; k < len / 2; k++) {
    const wr = Math.cos(a * k), wi = Math.sin(a * k), u = i + k, v = u + len / 2;
    const xr = re[v] * wr - im[v] * wi, xi = re[v] * wi + im[v] * wr; re[v] = re[u] - xr; im[v] = im[u] - xi; re[u] += xr; im[u] += xi; } }
}
let s = 12345; const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
const [namPath, cloPath] = process.argv.slice(2);
const model = parseNam(readFileSync(namPath, 'utf8')); const p = parseSnapTone(new Uint8Array(readFileSync(cloPath)));
const bands = Array.from({ length: 14 }, (_, i) => 50 * Math.pow(2, i * 0.5)).filter((f) => f < 16000);
for (const rms of [0.003, 0.03, 0.1]) {
  const x = new Float32Array(FS * 8); for (let i = 0; i < x.length; i++) x[i] = rms * gauss();
  const y = renderNam(model, x);
  const Sxx = new Float64Array(N / 2), Sxy_re = new Float64Array(N / 2), Sxy_im = new Float64Array(N / 2);
  for (let o = 9600; o + N <= x.length; o += N / 2) {
    const a = new Float64Array(N), ai = new Float64Array(N), b = new Float64Array(N), bi = new Float64Array(N);
    for (let i = 0; i < N; i++) { const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N); a[i] = x[o + i] * w; b[i] = y[o + i] * w; }
    fft(a, ai); fft(b, bi);
    for (let k = 0; k < N / 2; k++) { Sxx[k] += a[k] ** 2 + ai[k] ** 2; Sxy_re[k] += b[k] * a[k] + bi[k] * ai[k]; Sxy_im[k] += bi[k] * a[k] - b[k] * ai[k]; }
  }
  const db = (v: number) => 20 * Math.log10(Math.max(v, 1e-12));
  console.log(`\nNAM small-signal vs blob linear chain, noise rms ${rms}. freq: NAM dB | blob dB | diff`);
  const rows: string[] = []; let d0: number[] = [];
  for (const f of bands) { const k = Math.round(f / FS * N); const hn = db(Math.hypot(Sxy_re[k], Sxy_im[k]) / Sxx[k]);
    const [br, bi2] = biquadResponse(p.biquadB, f, FS); const hb = db(Math.hypot(br, bi2) * firMagnitude(p.arr1, f, FS) * firMagnitude(p.arr2, f, FS));
    d0.push(hn - hb); rows.push(`${f.toFixed(0).padStart(6)} ${hn.toFixed(1).padStart(7)} ${hb.toFixed(1).padStart(7)} ${(hn - hb).toFixed(1).padStart(7)}`); }
  console.log(rows.join('\n')); const m = d0.reduce((a, b) => a + b, 0) / d0.length; console.log('mean diff', m.toFixed(1), 'rms dev from mean', Math.sqrt(d0.reduce((a, b) => a + (b - m) ** 2, 0) / d0.length).toFixed(1));
}
