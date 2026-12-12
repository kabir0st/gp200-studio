// Dump what a SnapTone .clo / blob contains: header numbers, array summaries and
// measured magnitude responses. Facts only, no interpretation.
//   node scripts/snaptone-analyze.ts <file.clo> [more.clo ...]
// (node 22+ strips the types; no dependency needed)
import { readFileSync } from 'node:fs';
import { parseSnapTone, validateSnapTone, crc16Modbus } from '../src/core/snaptone/container.ts';
import { biquadResponse, firMagnitude } from '../src/core/snaptone/model.ts';

const freqs = Array.from({ length: 20 }, (_, i) => 20 * Math.pow(1000, i / 19));
const db = (m: number) => (20 * Math.log10(Math.max(m, 1e-12))).toFixed(1).padStart(7);
const energy = (a: Float32Array) => a.reduce((s, v) => s + v * v, 0);
const peakOf = (a: Float32Array) => a.reduce((p, v) => Math.max(p, Math.abs(v)), 0);

function table(title: string, fn: (hz: number, fs: number) => number) {
  console.log(`  ${title} (dB)`);
  for (const fs of [48000, 44100]) {
    console.log(`    fs=${fs}: ` + freqs.map((f) => (f < fs / 2 ? db(fn(f, fs)) : '    n/a')).join(''));
  }
}

for (const path of process.argv.slice(2)) {
  const b = new Uint8Array(readFileSync(path));
  const dv = new DataView(b.buffer, b.byteOffset, b.length);
  console.log(`\n=== ${path}  (${b.length} bytes) valid=${validateSnapTone(b) ?? 'ok'}`);
  console.log(`  size=${dv.getUint32(4, true)} crcStored=0x${((b[8] << 8) | b[9]).toString(16)} crcCalc=0x${crc16Modbus(b.subarray(12, dv.getUint32(4, true))).toString(16)} type=${b[0x12]} ver=${b[0x13]} dataLen=${dv.getUint32(0x14, true)}`);
  console.log(`  arr1 {off ${dv.getUint32(0x78, true)}, n ${dv.getUint32(0x7c, true)}}  arr2 {off ${dv.getUint32(0x80, true)}, n ${dv.getUint32(0x84, true)}}`);
  const p = parseSnapTone(b);
  console.log('  biquadA', JSON.stringify(p.biquadA));
  console.log('  biquadB', JSON.stringify(p.biquadB));
  console.log('  curve', p.curve.join(', '), ' products c0*c2=', (p.curve[0] * p.curve[2]).toFixed(4), 'c1*c3=', (p.curve[1] * p.curve[3]).toFixed(4));
  for (const [name, a] of [['arr1', p.arr1], ['arr2', p.arr2]] as const) {
    const pk = a.reduce((m, v, i) => (Math.abs(v) > Math.abs(a[m]) ? i : m), 0);
    console.log(`  ${name}: n=${a.length} energy=${energy(a).toFixed(5)} peak=${peakOf(a).toFixed(5)}@${pk} sum=${a.reduce((s, v) => s + v, 0).toFixed(5)} first8=[${Array.from(a.slice(0, 8)).map((v) => v.toFixed(4)).join(' ')}]`);
  }
  const seg = (a: Float32Array, lo: number, hi: number) => a.slice(lo, hi).reduce((t, v) => t + v * v, 0) / energy(a);
  console.log(`  arr1 energy share taps 0-31 ${seg(p.arr1, 0, 32).toFixed(3)}, 32-127 ${seg(p.arr1, 32, 128).toFixed(3)}`);
  console.log(`  arr2 energy share taps 0-255 ${seg(p.arr2, 0, 256).toFixed(3)}, 256-1023 ${seg(p.arr2, 256, 1024).toFixed(3)}, 1024+ ${seg(p.arr2, 1024, p.arr2.length).toFixed(3)}`);
  for (const [name, q] of [['biquadB', p.biquadB]] as const) {
    let f3 = NaN;
    for (let hz = 1; hz < 2000; hz += 0.5) if (Math.hypot(...biquadResponse(q, hz, 48000)) >= Math.SQRT1_2) { f3 = hz; break; }
    console.log(`  ${name} first -3 dB point at 48 kHz: ${f3} Hz; DC gain ${Math.hypot(...biquadResponse(q, 1e-3, 48000)).toExponential(2)}`);
  }
  console.log('  freqs (Hz): ' + freqs.map((f) => f.toFixed(0).padStart(7)).join(''));
  table('biquadA', (hz, fs) => Math.hypot(...biquadResponse(p.biquadA, hz, fs)));
  table('biquadB', (hz, fs) => Math.hypot(...biquadResponse(p.biquadB, hz, fs)));
  table('arr1', (hz, fs) => firMagnitude(p.arr1, hz, fs));
  table('arr2', (hz, fs) => firMagnitude(p.arr2, hz, fs));
}
