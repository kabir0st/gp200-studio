/**
 * Reading a .nam file: parse the JSON text, work out which kind of model it is,
 * check that the renderers here can run it, and describe it in plain terms.
 *
 * The family / version handling follows shared/nam.ts of VLTN-Tone-Studio
 * (GPL-3.0); the formats are those of NeuralAmpModelerCore (MIT, Copyright (c)
 * 2023 Steven Atkinson). This project is GPL-3.0-only.
 */
import { A2_CHANNELS_SIZE_NAMES, parseA2, selectA2, selectContainerModel, type A2Model } from './a2.ts';
import {
  NamFileError,
  NamUnsupportedError,
  checkCoreVersion,
  isObject,
  type Json,
} from './common.ts';
import { parseA1, type A1Model } from './wavenet.ts';

/** NAM models without a sample rate in the file were trained at 48 kHz. */
export const DEFAULT_MODEL_RATE = 48000;

export interface NamInfo {
  /** The file's NAM version ("0.5.4", "0.7.0"), or null when it has none */
  version: string | null;
  /** The file's architecture field ("WaveNet", "SlimmableContainer", "LSTM", ...), or null */
  architecture: string | null;
  /** Which renderer runs it, or null when none does */
  family: 'A1' | 'A2' | null;
  /** "standard", "lite", "feather", "nano" (A1), "standard" or "nano" (A2), "custom" otherwise; null if unknown */
  sizeName: string | null;
  /** Rate the model works at; the rate `renderNam` input and output are at */
  sampleRate: number;
  /** False when the file has no sample_rate and 48 kHz was assumed */
  sampleRateInFile: boolean;
  /** Loudness the model's creator measured (dB), if given */
  loudness: number | null;
  /** The input level the model was captured at (dBu), if given */
  inputLevelDbu: number | null;
  /** The output level the model was captured at (dBu), if given */
  outputLevelDbu: number | null;
  /** The name from the file's metadata, if any */
  name: string | null;
  /** Whether `renderNam` can run this model */
  usable: boolean;
  /** Plain English: why not when usable is false, what it is when true */
  reason: string;
}

export type NamModel =
  | { info: NamInfo & { usable: true; family: 'A1' }; family: 'A1'; a1: A1Model }
  | { info: NamInfo & { usable: true; family: 'A2' }; family: 'A2'; a2: A2Model }
  | { info: NamInfo & { usable: false }; family: null };

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** A bare 0.7.x WaveNet with one LeakyReLU layer array is an A2 model (one size exported on its own). */
function isA2Shaped(model: Json): boolean {
  const layers = isObject(model.config) ? model.config.layers : undefined;
  if (!Array.isArray(layers) || layers.length !== 1 || !isObject(layers[0])) return false;
  const act = layers[0].activation;
  return Array.isArray(act) && isObject(act[0]) && act[0].type === 'LeakyReLU';
}

function baseInfo(nam: Json): NamInfo {
  const meta = isObject(nam.metadata) ? nam.metadata : {};
  const rate = num(nam.sample_rate);
  return {
    version: str(nam.version),
    architecture: str(nam.architecture),
    family: null,
    sizeName: null,
    sampleRate: rate !== null && rate > 0 ? rate : DEFAULT_MODEL_RATE,
    sampleRateInFile: rate !== null && rate > 0,
    loudness: num(meta.loudness),
    inputLevelDbu: num(meta.input_level_dbu),
    outputLevelDbu: num(meta.output_level_dbu),
    name: str(meta.name),
    usable: false,
    reason: '',
  };
}

const CANT = "This model type can't be rendered here";

/**
 * Take the text of a .nam file and read it. Throws NamFileError (with a message
 * fit to show) when the text is not JSON or not a JSON object. Any other file
 * comes back as a model; check `info.usable` and `info.reason` before rendering.
 */
export function parseNam(text: string): NamModel {
  let nam: unknown;
  try {
    nam = JSON.parse(text);
  } catch {
    throw new NamFileError("This isn't a NAM file: its contents are not valid JSON. The file may be damaged or cut short.");
  }
  if (!isObject(nam)) throw new NamFileError("This isn't a NAM file: it doesn't hold a model description.");

  const info = baseInfo(nam);
  const refuse = (reason: string): NamModel => ({ info: { ...info, usable: false, reason }, family: null });
  if (info.architecture === null) return refuse("This file doesn't say what kind of model it is, so it can't be rendered here.");
  try {
    // A container renders its last (full-size) submodel; what that is decides the renderer.
    const container = info.architecture === 'SlimmableContainer' ? selectContainerModel(nam) : null;
    const target: Json = container ? container.model : nam;
    if (container && target.architecture !== 'WaveNet') {
      return refuse(`${CANT} (a container of ${str(target.architecture) ?? 'unknown'} models). Only WaveNet models (A1 and A2) are supported.`);
    }
    if ((container || info.architecture === 'WaveNet') && isA2Shaped(target)) {
      const sel = selectA2(nam);
      const sizeName = A2_CHANNELS_SIZE_NAMES[sel.channels];
      if (sel.sampleRate !== null) {
        info.sampleRate = sel.sampleRate;
        info.sampleRateInFile = true;
      }
      const a2 = parseA2(sel);
      info.version = str(nam.version);
      return {
        info: { ...info, family: 'A2', sizeName, usable: true, reason: `An A2 ${sizeName} model; it can be rendered here.` },
        family: 'A2',
        a2,
      };
    }
    if (target.architecture === 'WaveNet') {
      checkCoreVersion(target.version);
      const a1 = parseA1(target);
      const rate = container ? container.sampleRate : num(nam.sample_rate);
      if (rate !== null && rate > 0) {
        info.sampleRate = rate;
        info.sampleRateInFile = true;
      }
      const shape = a1.arrays.map((a) => a.channels).join('/');
      const what = container
        ? `An A2 container; its largest model, a WaveNet ${shape} (${a1.size}), is rendered. It can be rendered here.`
        : `An A1 WaveNet (${a1.size}) model; it can be rendered here.`;
      return {
        info: { ...info, family: 'A1', sizeName: a1.size, usable: true, reason: what },
        family: 'A1',
        a1,
      };
    }
    return refuse(`${CANT} (${info.architecture}). Only WaveNet models (A1 and A2) are supported.`);
  } catch (e) {
    if (e instanceof NamUnsupportedError) return refuse(`${CANT}: ${e.message}`);
    return refuse(`${CANT}: the file could not be read as a model.`);
  }
}
