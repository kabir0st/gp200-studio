/**
 * "Take a .nam file's text and go": describe it, convert it to a GP-200 SnapTone blob, and render
 * listening previews. Pure logic, no DOM, so it runs in the page, in a Web Worker or in node.
 *
 * Honesty note: the pedal cannot run NAM files. It runs a simpler SnapTone model. The blob made here
 * is a FIT of such a model to the NAM, under a hypothesis about how the pedal runs it (see
 * src/core/snaptone/hypothesis.ts, labelled a guess). The previews play that same blob in our model
 * of the pedal, so they show what we are about to send, not what the pedal will certainly sound like.
 */
import { NamFileError, parseNam, type NamModel } from '../nam/index.ts';
import { buildSnapTone, parseSnapTone, validateGp200SnapTone, type SnapToneParams } from '../snaptone/container.ts';
import { fitSnapTone, type FitReport } from '../snaptone/fit.ts';
import { DEFAULT_HYPOTHESIS, runHypothesis, type SnapToneHypothesis } from '../snaptone/hypothesis.ts';
import { evaluateQuality, renderValidation, type LevelQuality } from '../snaptone/quality.ts';
import { resample } from '../snaptone/resample.ts';
import { namTarget, renderThrough } from '../snaptone/target.ts';
import { makeGuitarSample } from './guitarSample.ts';

export const APPROXIMATION_NOTE =
  'The pedal cannot run NAM files. It runs a simpler SnapTone model, so what you get is an approximation of this NAM.';

export interface NamDescription {
  name: string;
  /** Plain words, e.g. "A2 WaveNet, standard size" */
  architecture: string;
  /** One line for a list or header */
  summary: string;
  sampleRate: number;
  usable: boolean;
  reasonIfNot: string | null;
  notes: string[];
}

const UNUSABLE_NOTE = 'This file cannot be converted.';

/** Read a .nam file's text and say, in plain words, what it is and whether it can be converted. */
export function describeNamFile(text: string): NamDescription {
  let model: NamModel;
  try {
    model = parseNam(text);
  } catch (e) {
    const msg = e instanceof NamFileError ? e.message : "This isn't a NAM file.";
    return { name: 'Unreadable file', architecture: 'unknown', summary: msg, sampleRate: 48000, usable: false, reasonIfNot: msg, notes: [UNUSABLE_NOTE] };
  }
  const i = model.info;
  const name = i.name ?? 'Unnamed NAM model';
  const arch = i.family === 'A2' ? `A2 WaveNet, ${i.sizeName ?? 'custom'} size` : i.family === 'A1' ? `WaveNet, ${i.sizeName ?? 'custom'} size` : (i.architecture ?? 'unknown model type');
  const notes: string[] = [];
  if (i.usable) {
    notes.push(APPROXIMATION_NOTE);
    if (i.sampleRate !== 48000) notes.push(`This model works at ${i.sampleRate} Hz; the sound is converted to and from that rate while fitting.`);
    if (!i.sampleRateInFile) notes.push('The file does not say its sample rate, so 48 kHz was assumed.');
  } else {
    notes.push(UNUSABLE_NOTE);
  }
  return {
    name,
    architecture: arch,
    summary: i.usable ? `${name}: ${arch}, ${i.sampleRate} Hz` : `${name}: ${i.reason}`,
    sampleRate: i.sampleRate,
    usable: i.usable,
    reasonIfNot: i.usable ? null : i.reason,
    notes,
  };
}

export interface ConvertOptions {
  hypothesis?: SnapToneHypothesis;
  linearOnly?: boolean;
  maxEvals?: number;
}

export interface ConvertResult {
  /** The 0x1288-byte GP-200 SnapTone blob, checked with validateGp200SnapTone */
  blob: Uint8Array;
  params: SnapToneParams;
  fitReport: FitReport;
  warnings: string[];
  /** The parsed model, for the preview step */
  model: NamModel;
}

export class NamImportError extends Error {}

function usableModel(text: string): NamModel {
  const model = parseNam(text); // throws NamFileError with a message fit to show
  if (!model.info.usable) throw new NamImportError(model.info.reason);
  return model;
}

/** Fit a SnapTone to the NAM in `text` and build the blob. `onProgress` gets (0..1, what is happening). */
export function convertNam(text: string, opts: ConvertOptions = {}, onProgress?: (fraction: number, stage: string) => void): ConvertResult {
  const model = usableModel(text);
  const h = opts.hypothesis ?? DEFAULT_HYPOTHESIS;
  const { params, report } = fitSnapTone(model, h, { linearOnly: opts.linearOnly, maxEvals: opts.maxEvals }, onProgress);
  const blob = buildSnapTone(params);
  const bad = validateGp200SnapTone(blob);
  if (bad) throw new NamImportError(`The fitted SnapTone did not pass its own check: ${bad}`);
  return { blob, params, fitReport: report, warnings: [...report.warnings], model };
}

export interface PreviewSignals {
  /** The dry input, as given */
  dry: Float32Array;
  /** The NAM's own output on it */
  nam: Float32Array;
  /** Our SnapTone model run with the parsed blob bytes that would be uploaded */
  pedal: Float32Array;
}

const SETTLE_SECONDS = 0.3;

/**
 * Run the dry sound through the NAM and through the SnapTone model (the blob parsed back from its
 * bytes, not the fit's internal copy). All three come out at `dryRate`, same length. The NAM's
 * constant offset (its answer to silence) is removed and the pedal chain's polarity flipped back, the
 * same way the fit treats them, so only the sound differs between nam and pedal.
 */
export function previewSignals(text: string, dry: Float32Array, dryRate: number, blob: Uint8Array, hypothesis: SnapToneHypothesis = DEFAULT_HYPOTHESIS): PreviewSignals {
  const model = usableModel(text);
  const bad = validateGp200SnapTone(blob);
  if (bad) throw new NamImportError(bad);
  const pad = Math.round(SETTLE_SECONDS * dryRate);
  const padded = new Float32Array(pad + dry.length);
  padded.set(dry, pad);
  const namRaw = renderThrough(namTarget(model), padded, dryRate);
  let dc = 0;
  const from = Math.round(pad * 0.67);
  for (let i = from; i < pad; i++) dc += namRaw[i];
  dc /= Math.max(1, pad - from);
  const nam = new Float32Array(dry.length);
  for (let i = 0; i < nam.length; i++) nam[i] = namRaw[pad + i] - dc;

  const params = parseSnapTone(blob);
  const hr = hypothesis.sampleRate;
  const input = dryRate === hr ? dry : resample(dry, dryRate, hr);
  const chain = runHypothesis(params, hypothesis, input);
  const back = dryRate === hr ? chain : resample(chain, hr, dryRate);
  const pedal = new Float32Array(dry.length);
  for (let i = 0; i < pedal.length && i < back.length; i++) pedal[i] = hypothesis.polarity * back[i];
  return { dry, nam, pedal };
}

// ------------------------------------------------------------------ the quality summary

export interface LevelSummary {
  name: 'clean' | 'crunch' | 'loud';
  peakDb: number;
  /** Error-to-signal ratio of our model against the NAM, dB, no gain correction (lower is better) */
  esrDb: number;
  /** Our model's level against the NAM's, dB (0 is equal) */
  levelDb: number;
  verdict: LevelQuality['verdict'];
}

export interface QualitySummary {
  levels: LevelSummary[];
  /** Plain English, honest including when it is bad */
  sentence: string;
}

/** The three input levels checked: a clean one, a crunchy one, a loud one (peak dBFS of the test material). */
export const QUALITY_LEVELS: ReadonlyArray<{ name: LevelSummary['name']; peakDb: number }> = [
  { name: 'clean', peakDb: -30 },
  { name: 'crunch', peakDb: -15 },
  { name: 'loud', peakDb: -3 },
];

const f1 = (v: number): string => (Number.isFinite(v) ? v.toFixed(1) : 'n/a');
const sgn = (v: number): string => (v >= 0 ? `+${f1(v)}` : f1(v));

/** One short sentence for a quality summary. It describes OUR model of the SnapTone, not the pedal. */
export function qualitySentence(levels: readonly LevelSummary[]): string {
  const tail = ' This describes our model of the SnapTone. On a real GP-200 it matched this model for the six NAM files tried, but not every file has been tried.';
  if (levels.length === 0) return `No levels were checked.${tail}`;
  const count = (v: LevelQuality['verdict']): number => levels.filter((l) => l.verdict === v).length;
  const rank = (v: LevelQuality['verdict']): number => (v === 'close' ? 0 : v === 'noticeably different' ? 1 : 2);
  const worst = levels.reduce((a, b) => (rank(b.verdict) > rank(a.verdict) || (rank(b.verdict) === rank(a.verdict) && b.esrDb > a.esrDb) ? b : a));
  const detail = `at the ${worst.name} setting it is ${worst.verdict} (error ${f1(worst.esrDb)} dB, level ${sgn(worst.levelDb)} dB)`;
  const nClose = count('close');
  let head: string;
  if (nClose === levels.length) head = `In our model the fitted SnapTone stays close to the NAM at all ${levels.length} levels checked.`;
  else if (count('very different') === levels.length) head = 'In our model the fitted SnapTone sounds very different from the NAM at every level checked; do not expect a faithful copy.';
  else if (nClose > 0) head = `In our model the fitted SnapTone is close to the NAM at ${nClose} of ${levels.length} levels checked, but ${detail}.`;
  else if (count('very different') > 0) head = `In our model the fitted SnapTone is not close to the NAM at any level checked, and ${detail}.`;
  else head = `In our model the fitted SnapTone is only roughly like the NAM; ${detail}.`;
  return `${head}${tail}`;
}

function summarise(levels: readonly LevelQuality[]): QualitySummary {
  const out: LevelSummary[] = levels.map((l, i) => ({
    name: QUALITY_LEVELS[i].name,
    peakDb: l.peakDb,
    esrDb: l.all.esrDb,
    levelDb: l.all.levelDiffDb,
    verdict: l.verdict,
  }));
  return { levels: out, sentence: qualitySentence(out) };
}

// ------------------------------------------------------------------ the whole job

export type ImportStage = 'reading' | 'rendering the NAM' | 'fitting' | 'checking' | 'preparing the preview';

export interface ImportResult {
  description: NamDescription;
  blob: Uint8Array;
  previews: PreviewSignals & { rate: number };
  warnings: string[];
  quality: QualitySummary;
}

export type ImportProgress = (stage: ImportStage, fraction: number) => void;

/** Fraction of the whole job at which each phase starts and ends. */
const PHASES = { read: [0, 0.02], fit: [0.02, 0.62], check: [0.62, 0.86], preview: [0.86, 1] } as const;

/**
 * The whole job, synchronously: describe, fit, check quality at three levels, render previews of `dry`
 * (the built-in guitar sample at 48 kHz when not given). Throws NamFileError / NamImportError with a message fit to show.
 * `onProgress` may throw to stop the job (that is how cancelling works on the main thread).
 */
export function runImport(text: string, dry: Float32Array | undefined, dryRate: number, onProgress: ImportProgress = () => {}): ImportResult {
  const span = (p: readonly [number, number], f: number): number => p[0] + (p[1] - p[0]) * Math.min(1, Math.max(0, f));
  onProgress('reading', 0);
  const description = describeNamFile(text);
  if (!description.usable) throw new NamImportError(description.reasonIfNot ?? UNUSABLE_NOTE);
  const input = dry ?? makeGuitarSample(dryRate);
  onProgress('reading', PHASES.read[1]);

  const conv = convertNam(text, {}, (f, stage) => onProgress(stage.startsWith('rendering') ? 'rendering the NAM' : 'fitting', span(PHASES.fit, f)));

  onProgress('checking', PHASES.check[0]);
  const h = DEFAULT_HYPOTHESIS;
  const target = namTarget(conv.model);
  const validation = QUALITY_LEVELS.map((lv, i) => {
    const one = renderValidation(target, h, [lv.peakDb]);
    onProgress('checking', span(PHASES.check, (i + 1) / (QUALITY_LEVELS.length + 1)));
    return one[0];
  });
  const quality = summarise(evaluateQuality(validation, conv.params, h).levels);
  onProgress('checking', PHASES.check[1]);

  onProgress('preparing the preview', PHASES.preview[0]);
  const previews = previewSignals(text, input, dryRate, conv.blob, h);
  onProgress('preparing the preview', 1);
  return { description, blob: conv.blob, previews: { ...previews, rate: dryRate }, warnings: conv.warnings, quality };
}
