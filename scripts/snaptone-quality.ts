// Fit SnapTones to NAM models and print how close they are, per input level.
// Our own fitter (src/core/snaptone/fit.ts); the numbers describe OUR HYPOTHESISED SnapTone model
// (src/core/snaptone/hypothesis.ts, MEASURED_HYPOTHESIS: order, curve, polarity, 44.1 kHz and the fixed
// pedal response F were measured on the real pedal; the level calibration and everything above ~6 kHz are not).
//   node scripts/snaptone-quality.ts <model.nam> [more.nam ...]      (--detail adds per-material rows)
//   options: --form=expsat|expsat-sym  --biquadB=dc-block|fitted|identity  --discarded (the old Valeton-derived guess hypothesis)
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseNam } from '../src/core/nam/index.ts';
import { fitSnapTone } from '../src/core/snaptone/fit.ts';
import { CURVE_FORMS, DEFAULT_HYPOTHESIS, DISCARDED_GUESS_HYPOTHESIS, type SnapToneHypothesis } from '../src/core/snaptone/hypothesis.ts';
import { evaluateQuality, renderValidation, BAND_CENTERS_HZ, type LevelQuality, type Metrics } from '../src/core/snaptone/quality.ts';
import { namTarget } from '../src/core/snaptone/target.ts';

const args = process.argv.slice(2);
const detail = args.includes('--detail');
const files = args.filter((a) => !a.startsWith('--'));
const opt = (name: string): string | undefined => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
let h: SnapToneHypothesis = args.includes('--discarded') ? DISCARDED_GUESS_HYPOTHESIS : DEFAULT_HYPOTHESIS;
const formName = opt('form');
if (formName) {
  const cf = CURVE_FORMS.find((c) => c.name === formName);
  if (!cf) throw new Error(`unknown --form=${formName}`);
  h = { ...h, curveForm: cf };
}
const bMode = opt('biquadB') as 'dc-block' | 'fitted' | 'identity' | undefined;
if (files.length === 0) {
  console.error('usage: node scripts/snaptone-quality.ts <model.nam> [more.nam ...] [--detail]');
  process.exit(2);
}

const f1 = (v: number): string => (Number.isFinite(v) ? v.toFixed(1) : 'n/a').padStart(7);
const row = (label: string, m: Metrics, thdNam: number, thdMod: number, verdict: string): string =>
  `${label.padEnd(10)}${f1(m.esrDb)}${f1(m.esrBestGainDb)}${f1(m.levelDiffDb)}${f1(m.weightedSpectralDiffDb)}${f1(thdNam)}${f1(thdMod)}  ${verdict}`;
const header = `${'level'.padEnd(10)}${'ESR dB'.padStart(7)}${'ESRbg'.padStart(7)}${'lvl dB'.padStart(7)}${'spec dB'.padStart(7)}${'THDnam'.padStart(7)}${'THDmod'.padStart(7)}  verdict`;

function print(title: string, levels: LevelQuality[], line: string): void {
  console.log(`\n  ${title}`);
  console.log(`  ${header}`);
  for (const l of levels) {
    console.log(`  ${row(`${l.peakDb} dBFS`, l.all, l.thdNamDb, l.thdModelDb, l.verdict)}`);
    if (detail) {
      for (const [k, m] of Object.entries(l.byKind)) console.log(`    ${row(`  ${k}`, m, NaN, NaN, '')}`);
      console.log(`    bands dB (${BAND_CENTERS_HZ.map((c) => (c >= 1000 ? `${c / 1000}k` : c)).join(' ')}): ${l.all.bandDiffDb.map((d) => d.toFixed(1)).join(' ')}`);
    }
  }
  console.log(`  => ${line}`);
}

for (const file of files) {
  const model = parseNam(readFileSync(file, 'utf8'));
  console.log(`\n=== ${basename(file)} (${model.info.reason}; ${model.info.sampleRate} Hz)`);
  if (!model.info.usable) { console.log('  not usable: skipped'); continue; }
  const target = namTarget(model);
  const tv = performance.now();
  const val = renderValidation(target, h);
  const validateMs = performance.now() - tv;
  for (const linearOnly of [false, true]) {
    const r = fitSnapTone(model, h, { linearOnly, biquadB: bMode });
    const q = evaluateQuality(val, r.params, h);
    const rep = r.report;
    print(
      `${linearOnly ? 'LINEAR ONLY (curve transparent)' : 'FITTED (curve + linear)'}   fit ${(rep.timingMs.total / 1000).toFixed(1)} s (render ${(rep.timingMs.render / 1000).toFixed(1)} s, fit ${(rep.timingMs.fit / 1000).toFixed(1)} s), train ESR ${rep.trainEsrDb.toFixed(1)} dB`,
      q.levels,
      q.verdictLine,
    );
    console.log(`  curve=${rep.curve.map((v) => +v.toPrecision(4)).join(', ')} alpha=${rep.alpha.toFixed(2)} highpass=${rep.highpass ? `${rep.highpass.fc.toFixed(0)} Hz Q${rep.highpass.q}` : 'none'} peak out ${rep.maxOutput.toFixed(2)} (NAM ${rep.maxTarget.toFixed(2)}) arr2 beyond-1024-taps ${rep.arr2TruncationDb.toFixed(0)} dB`);
    if (rep.warnings.length) console.log(`  warnings: ${rep.warnings.join('; ')}`);
  }
  console.log(`  (validation material rendered through the NAM in ${(validateMs / 1000).toFixed(1)} s)`);
}
console.log('\nESR dB: error-to-signal, no gain correction; ESRbg: after best single gain; lvl: model RMS vs NAM; spec: weighted octave-band difference after level offset; THD: harmonics 2-10 over fundamental of a 196 Hz tone.');
console.log('These describe OUR MODEL of the pedal (measured structure; level calibration and >6 kHz unverified), not the pedal itself.');
