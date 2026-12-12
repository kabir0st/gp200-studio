/**
 * NAM A1 WaveNet (standard, lite, feather, nano and other two-array Tanh
 * models) rendered in plain TypeScript: no wasm, runs in a browser, a Web Worker
 * or node.
 *
 * Ported from VLTN-Tone-Studio (GPL-3.0): app/src/renderer/src/snaptone/wavenet.ts
 * (weight reader) and a1kernel.c (the forward pass), and app/src/shared/nam.ts
 * (the 0.5.x / 0.7.x layouts). Those follow NeuralAmpModelerCore (MIT, Copyright (c)
 * 2023 Steven Atkinson): the weights are read in its set_weights_ order, the
 * activation is its "fast tanh", and the model starts in the steady state of an
 * all-zero input (DSP::Reset prewarm). This project is GPL-3.0-only.
 *
 * Arithmetic: the same operations in the same order as the C kernel, but sums are
 * carried in double precision and rounded to float32 when stored, so the output
 * agrees with the C kernel to float32 rounding noise, not bit for bit (the A2
 * renderer is bit-exact).
 */
import {
  BLOCK,
  NamUnsupportedError,
  WeightReader,
  isObject,
  readWeights,
  type Json,
  type NamRenderer,
} from './common.ts';

/** NAM A1 sizes by layer-array channels (NAM trainer presets). */
const A1_SIZES: [string, number, number][] = [
  ['standard', 16, 8],
  ['lite', 12, 6],
  ['feather', 8, 4],
  ['nano', 4, 2],
];

export interface A1Layer {
  dilation: number;
  /** (kernel - 1) * dilation frames of history */
  look: number;
  /** [out][in][3] */
  conv: Float32Array;
  convBias: Float32Array;
  mix: Float32Array;
  /** [out][in] */
  l1: Float32Array;
  l1Bias: Float32Array;
}

export interface A1LayerArray {
  inSize: number;
  channels: number;
  headSize: number;
  /** [C][inSize] */
  rechannel: Float32Array;
  layers: A1Layer[];
  /** [headSize][C] */
  head: Float32Array;
  headBias: Float32Array;
}

export interface A1Model {
  arrays: A1LayerArray[];
  headScale: number;
  /** Frames the model needs before its output stops depending on the start */
  receptiveField: number;
  /** "standard", "lite", "feather", "nano", or "custom" for other channel counts */
  size: string;
}

/** One value that must be the same for every layer of an array (0.7.x lists it per layer). */
function uniform(values: unknown, what: string, layer: number): unknown {
  if (!Array.isArray(values)) return values;
  const distinct = new Set(values.map((v) => JSON.stringify(v)));
  if (distinct.size !== 1) throw new NamUnsupportedError(`Layer array ${layer} uses a different ${what} per layer.`);
  return values[0];
}

const FILM_KEYS = [
  'conv_pre_film',
  'conv_post_film',
  'activation_pre_film',
  'activation_post_film',
  'input_mixin_pre_film',
  'input_mixin_post_film',
  'layer1x1_post_film',
  'head1x1_post_film',
];

interface LayerArraySpec {
  inSize: number;
  channels: number;
  headSize: number;
  headBias: boolean;
  dilations: number[];
}

/** A layer-array config in either the 0.5.x or the 0.7.x layout, checked down to what A1 is. */
function readLayerSpec(i: number, la: unknown): LayerArraySpec {
  if (!isObject(la)) throw new NamUnsupportedError(`Layer array ${i} can't be read.`);
  const bad = (what: string) => new NamUnsupportedError(`Layer array ${i} ${what}, which is not a plain A1 model.`);
  let headSize: unknown;
  let headBias: boolean;
  if (isObject(la.head)) {
    // 0.7.x layout
    for (const k of FILM_KEYS) if (isObject(la[k]) && la[k].active) throw bad('uses FiLM');
    if (isObject(la.head1x1) && la.head1x1.active) throw bad('uses head1x1');
    if (la.slimmable != null) throw bad('is slimmable');
    // layer1x1 is on, ungrouped, when the key is absent (NAM core's default)
    if (isObject(la.layer1x1) && (la.layer1x1.active !== true || (la.layer1x1.groups ?? 1) !== 1)) {
      throw bad('has no plain layer1x1 convolution');
    }
    if (la.packing != null) throw bad('is packed');
    if ((la.bottleneck ?? la.channels) !== la.channels) throw bad('has a bottleneck');
    if ((la.groups_input ?? 1) !== 1 || (la.groups_input_mixin ?? 1) !== 1) throw bad('uses grouped convolutions');
    const gating = Array.isArray(la.gating_mode) ? la.gating_mode : ['none'];
    const secondary = Array.isArray(la.secondary_activation) ? la.secondary_activation : [null];
    if (gating.some((g) => g !== 'none') || secondary.some((s) => s != null)) throw bad('is gated');
    if ((la.head.kernel_size ?? 1) !== 1) throw bad('has a head kernel longer than 1');
    headSize = la.head.out_channels;
    headBias = Boolean(la.head.bias);
  } else {
    // 0.5.x layout
    if (la.gated) throw bad('is gated');
    headSize = la.head_size;
    headBias = Boolean(la.head_bias);
  }
  let activation = uniform(la.activation, 'activation', i);
  if (isObject(activation)) activation = activation.type;
  if (activation !== 'Tanh') {
    throw new NamUnsupportedError(`Layer array ${i} uses the ${String(activation)} activation; A1 models use Tanh.`);
  }
  const kernel = 'kernel_sizes' in la ? uniform(la.kernel_sizes, 'kernel size', i) : la.kernel_size;
  if (kernel !== 3) throw new NamUnsupportedError(`Layer array ${i} has kernel size ${String(kernel)}; A1 models use 3.`);
  const dilations = la.dilations;
  if (!Array.isArray(dilations) || dilations.length === 0 || !dilations.every((d) => Number.isInteger(d) && d >= 1 && d <= 1 << 16)) {
    throw new NamUnsupportedError(`Layer array ${i} has unreadable dilations.`);
  }
  const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 4096 ? v : 0);
  const inSize = count(la.input_size);
  const channels = count(la.channels);
  const head = count(headSize);
  if (!inSize || !channels || !head) throw new NamUnsupportedError(`Layer array ${i} has unreadable sizes.`);
  if (la.condition_size !== 1) throw new NamUnsupportedError(`Layer array ${i} is not conditioned on the mono input.`);
  return { inSize, channels, headSize: head, headBias, dilations: dilations as number[] };
}

/**
 * Read an A1 WaveNet (a `WaveNet` model object, 0.5.x or 0.7.x layout) into
 * float32 arrays. Throws NamUnsupportedError with a plain reason when it isn't one.
 */
export function parseA1(model: Json): A1Model {
  const config = model.config;
  if (!isObject(config)) throw new NamUnsupportedError('This model has no configuration.');
  if ((config.in_channels ?? 1) !== 1) throw new NamUnsupportedError('This model takes more than one input channel.');
  const layers = config.layers;
  if (!Array.isArray(layers) || layers.length === 0) throw new NamUnsupportedError('This model has no layer arrays.');
  if (config.head != null) throw new NamUnsupportedError('This model has a post-stack head, which is not a plain A1 model.');
  if (typeof config.head_scale !== 'number' || !Number.isFinite(config.head_scale)) {
    throw new NamUnsupportedError('This model has no head_scale.');
  }
  const specs = layers.map((la, i) => readLayerSpec(i, la));
  specs.forEach((s, i) => {
    const prev = specs[i - 1];
    if (i === 0 ? s.inSize !== 1 : s.inSize !== prev.channels || s.channels !== prev.headSize) {
      throw new NamUnsupportedError("This model's layer arrays don't chain like an A1 model.");
    }
  });
  if (specs[specs.length - 1].headSize !== 1) throw new NamUnsupportedError('This model is not mono.');

  const weights = readWeights(model.weights);
  const expected = specs.reduce((n, s) => {
    const C = s.channels;
    return n + C * s.inSize + s.dilations.length * (3 * C * C + 3 * C + C * C) + s.headSize * C + (s.headBias ? s.headSize : 0);
  }, 1);
  if (weights.length !== expected) {
    throw new NamUnsupportedError(`This model has ${weights.length} weights where its layers need ${expected}.`);
  }
  const r = new WeightReader(weights);
  const arrays = specs.map((s): A1LayerArray => {
    const C = s.channels;
    const rechannel = r.take(C * s.inSize);
    const arrayLayers = s.dilations.map(
      (d): A1Layer => ({
        dilation: d,
        look: 2 * d,
        conv: r.take(C * C * 3),
        convBias: r.take(C),
        mix: r.take(C),
        l1: r.take(C * C),
        l1Bias: r.take(C),
      }),
    );
    const head = r.take(s.headSize * C);
    const headBias = s.headBias ? r.take(s.headSize) : new Float32Array(s.headSize);
    return { inSize: s.inSize, channels: C, headSize: s.headSize, rechannel, layers: arrayLayers, head, headBias };
  });
  const headScale = r.take(1)[0];
  const receptiveField = 1 + arrays.reduce((sum, a) => sum + a.layers.reduce((t, l) => t + l.look, 0), 0);
  const first = arrays[0].channels;
  const second = arrays.length === 2 ? arrays[1].channels : -1;
  const size = A1_SIZES.find(([, a, b]) => a === first && b === second)?.[0] ?? 'custom';
  return { arrays, headScale, receptiveField, size };
}

/** NAM core's fast tanh, in place on z[0..n). */
function fastTanh(z: Float32Array, n: number): void {
  for (let i = 0; i < n; i++) {
    const x = z[i];
    const ax = Math.abs(x);
    const x2 = x * x;
    z[i] =
      (x * (2.45550750702956 + 2.45550750702956 * ax + (0.893229853513558 + 0.821226666969744 * ax) * x2)) /
      (2.44506634652299 + (2.44506634652299 + x2) * Math.abs(x + 0.814642734961073 * x * ax));
  }
}

/** y[o][t] = bias[o] + sum_i W[o][i] x[i][t], for channel-major x[i * n + t]. */
function matmul1x1(
  W: Float32Array,
  bias: Float32Array | null,
  x: Float32Array,
  cin: number,
  cout: number,
  n: number,
  y: Float32Array,
): void {
  for (let o = 0; o < cout; o++) {
    const yo = o * n;
    const b = bias ? bias[o] : 0;
    for (let t = 0; t < n; t++) y[yo + t] = b;
    for (let i = 0; i < cin; i++) {
      const w = W[o * cin + i];
      const xi = i * n;
      for (let t = 0; t < n; t++) y[yo + t] += w * x[xi + t];
    }
  }
}

export class A1Renderer implements NamRenderer {
  readonly sampleRate: number;
  private readonly model: A1Model;
  /** Per layer: [C][look + BLOCK], look frames of past input then the current block */
  private readonly bufs: Float32Array[][];
  private readonly hA: Float32Array;
  private readonly hB: Float32Array;
  private readonly arrayOut: Float32Array;
  private readonly z: Float32Array;
  private readonly headSum: Float32Array;
  private readonly headOut: Float32Array[];
  private readonly x: Float32Array;

  constructor(model: A1Model, sampleRate: number) {
    this.model = model;
    this.sampleRate = sampleRate;
    const maxC = Math.max(...model.arrays.map((a) => a.channels));
    this.bufs = model.arrays.map((a) => a.layers.map((l) => new Float32Array(a.channels * (l.look + BLOCK))));
    this.hA = new Float32Array(maxC * BLOCK);
    this.hB = new Float32Array(maxC * BLOCK);
    this.arrayOut = new Float32Array(maxC * BLOCK);
    this.z = new Float32Array(maxC * BLOCK);
    this.headSum = new Float32Array(maxC * BLOCK);
    this.headOut = model.arrays.map((a) => new Float32Array(a.headSize * BLOCK));
    this.x = new Float32Array(BLOCK);
    this.reset();
  }

  reset(): void {
    for (const arr of this.bufs) for (const b of arr) b.fill(0);
    const zeros = new Float32Array(BLOCK);
    const sink = new Float32Array(BLOCK);
    for (let done = 0; done < this.model.receptiveField; done += BLOCK) this.process(zeros, sink);
  }

  process(input: Float32Array, output: Float32Array): void {
    const n = input.length;
    if (n > BLOCK || output.length !== n) throw new RangeError(`process takes equal-length blocks of at most ${BLOCK} frames`);
    if (n === 0) return;
    const m = this.model;
    const x = this.x;
    for (let t = 0; t < n; t++) x[t] = input[t];
    let layerIn = x;
    let prevHead: Float32Array | null = null;
    for (let ai = 0; ai < m.arrays.length; ai++) {
      const a = m.arrays[ai];
      const C = a.channels;
      let h = this.hA;
      let hNext = this.hB;
      matmul1x1(a.rechannel, null, layerIn, a.inSize, C, n, h);
      const headSum = this.headSum;
      if (prevHead) for (let j = 0; j < C * n; j++) headSum[j] = prevHead[j];
      else headSum.fill(0, 0, C * n);
      const z = this.z;
      for (let li = 0; li < a.layers.length; li++) {
        const L = a.layers[li];
        const buf = this.bufs[ai][li];
        const look = L.look;
        const d = L.dilation;
        const stride = look + BLOCK;
        for (let c = 0; c < C; c++) {
          const base = c * stride + look;
          const hc = c * n;
          for (let t = 0; t < n; t++) buf[base + t] = h[hc + t];
        }
        for (let o = 0; o < C; o++) {
          const zo = o * n;
          const b = L.convBias[o];
          const mx = L.mix[o];
          for (let t = 0; t < n; t++) z[zo + t] = b + mx * x[t];
          for (let i = 0; i < C; i++) {
            const wi = (o * C + i) * 3;
            const w0 = L.conv[wi];
            const w1 = L.conv[wi + 1];
            const w2 = L.conv[wi + 2];
            const s2 = i * stride + look;
            const s1 = s2 - d;
            const s0 = s2 - 2 * d;
            for (let t = 0; t < n; t++) z[zo + t] += w0 * buf[s0 + t] + w1 * buf[s1 + t] + w2 * buf[s2 + t];
          }
        }
        fastTanh(z, C * n);
        for (let j = 0; j < C * n; j++) headSum[j] += z[j];
        matmul1x1(L.l1, L.l1Bias, z, C, C, n, hNext);
        for (let j = 0; j < C * n; j++) hNext[j] += h[j];
        for (let c = 0; c < C; c++) buf.copyWithin(c * stride, c * stride + n, c * stride + n + look);
        const tmp = h;
        h = hNext;
        hNext = tmp;
      }
      const ho = this.headOut[ai];
      matmul1x1(a.head, a.headBias, headSum, C, a.headSize, n, ho);
      prevHead = ho;
      if (ai + 1 < m.arrays.length) {
        for (let j = 0; j < C * n; j++) this.arrayOut[j] = h[j];
        layerIn = this.arrayOut;
      }
    }
    const last = prevHead as unknown as Float32Array;
    for (let t = 0; t < n; t++) output[t] = m.headScale * last[t];
  }
}
