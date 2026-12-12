/**
 * NAM A2 (the 0.7.x "SlimmableContainer", or a bare A2 WaveNet) rendered in plain
 * TypeScript: no wasm, runs in a browser, a Web Worker or node.
 *
 * Ported from VLTN-Tone-Studio (GPL-3.0): app/src/renderer/src/snaptone/a2.ts
 * (weight reader), a2kernel.c (the forward pass) and app/src/shared/nam.ts (the
 * A2 shape checks and container handling). Those follow NeuralAmpModelerCore
 * (MIT, Copyright (c) 2023 Steven Atkinson), NAM/wavenet/a2_fast.cpp: the
 * container renders its last (full-size) submodel through the A2 fast path, and
 * DSP::Reset prewarms the model with zeros first. This project is GPL-3.0-only.
 *
 * Arithmetic: every float32 add and multiply is rounded to float32 in the same
 * order as the reference, so the output is bit-identical to NAM core's A2 fast
 * path (checked against its reference output in tests/unit/nam.test.ts). The
 * order depends on the channel count: C=3 seeds sums with the bias, C=8 adds it
 * last (the reference's Eigen GEMM does).
 */
import {
  BLOCK,
  NamUnsupportedError,
  WeightReader,
  checkCoreVersion,
  isObject,
  readWeights,
  type Json,
  type NamRenderer,
} from './common.ts';

/** The A2 shape NAM core's fast path takes (a2_fast.cpp kKernelSizes / kDilations / kHeadKernelSize). */
export const A2_KERNEL_SIZES = [6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 15, 15, 6, 6, 6, 6, 6, 6, 6];
export const A2_DILATIONS = [1, 3, 7, 17, 41, 101, 239, 1, 3, 7, 17, 41, 101, 239, 1, 13, 1, 3, 7, 17, 41, 101, 239];
export const A2_HEAD_TAPS = 16;
const A2_CHANNELS = [3, 8];
/** Size names by channel count */
export const A2_CHANNELS_SIZE_NAMES: Record<number, string> = { 3: 'nano', 8: 'standard' };
const LEAKY_SLOPE = Math.fround(0.01);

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

/** rechannel C + per layer (conv K*C^2 + bias C + mixin C + layer1x1 C^2 + bias C) + head 16*C + head bias + head_scale. */
export const a2WeightCount = (c: number): number =>
  c + A2_KERNEL_SIZES.reduce((n, k) => n + k * c * c + 3 * c + c * c, 0) + A2_HEAD_TAPS * c + 2;

export interface A2Layer {
  kernel: number;
  dilation: number;
  /** [kernel][out][in] */
  conv: Float32Array;
  convBias: Float32Array;
  mix: Float32Array;
  /** [out][in] */
  l1: Float32Array;
  l1Bias: Float32Array;
}

export interface A2Model {
  channels: number;
  rechannel: Float32Array;
  layers: A2Layer[];
  /** [tap][in], oldest tap first */
  head: Float32Array;
  headBias: number;
  headScale: number;
  /** Frames DSP::Reset runs before the signal (A2FastModel::GetPrewarmSamples) */
  prewarm: number;
}

const fail = (reason: string) => new NamUnsupportedError(reason);

/** NAM core's `is_a2_shape` for a 0.7.x WaveNet. Returns the channel count (3 or 8). */
function checkA2Shape(model: Json): number {
  if (model.architecture !== 'WaveNet') throw fail(`The A2 model is ${String(model.architecture)}, not WaveNet.`);
  checkCoreVersion(model.version, 'A2 model');
  const config = model.config;
  if (!isObject(config) || !Array.isArray(config.layers) || config.layers.length !== 1) throw fail('An A2 model has exactly one layer array.');
  if (config.head != null) throw fail('An A2 model has no post-stack head.');
  if (typeof config.head_scale !== 'number') throw fail('This model has no head_scale.');
  if ((config.in_channels ?? 1) !== 1) throw fail('An A2 model takes one input channel.');
  const la = config.layers[0];
  if (!isObject(la)) throw fail("This model's layer array can't be read.");
  const ch = la.channels;
  if (typeof ch !== 'number' || !A2_CHANNELS.includes(ch) || la.bottleneck !== ch) {
    throw fail(`This A2 model has ${String(ch)} channels; only the standard (8) and nano (3) sizes can be rendered here.`);
  }
  if (la.input_size !== 1 || la.condition_size !== 1) throw fail("This model's layer array isn't conditioned on the mono input.");
  if (JSON.stringify(la.kernel_sizes) !== JSON.stringify(A2_KERNEL_SIZES) || JSON.stringify(la.dilations) !== JSON.stringify(A2_DILATIONS)) {
    throw fail("This model's kernel sizes or dilations aren't the standard A2 ones.");
  }
  const acts = la.activation;
  const n = A2_KERNEL_SIZES.length;
  if (!Array.isArray(acts) || acts.length !== n || !acts.every((a) => isObject(a) && a.type === 'LeakyReLU' && Math.abs(Number(a.negative_slope) - 0.01) < 1e-6)) {
    throw fail('This A2 model must use LeakyReLU(0.01) on every layer.');
  }
  if (la.gating_mode != null && !(Array.isArray(la.gating_mode) && la.gating_mode.length === n && la.gating_mode.every((g) => g === 'none'))) {
    throw fail('This A2 model is gated.');
  }
  if (la.secondary_activation != null && !(Array.isArray(la.secondary_activation) && la.secondary_activation.length === n && la.secondary_activation.every((s) => s === null))) {
    throw fail('This A2 model has secondary activations.');
  }
  if (isObject(la.head1x1) && la.head1x1.active) throw fail('This A2 model uses head1x1.');
  if (!isObject(la.layer1x1) || la.layer1x1.active !== true || (la.layer1x1.groups ?? 1) !== 1) throw fail('This A2 model needs an ungrouped layer1x1.');
  const head = la.head;
  if (!isObject(head) || head.out_channels !== 1 || head.kernel_size !== A2_HEAD_TAPS || head.bias !== true) {
    throw fail("This A2 model's head must be a 16-tap convolution with bias.");
  }
  if (FILM_KEYS.some((k) => isObject(la[k]) && la[k].active)) throw fail('This A2 model uses FiLM.');
  if ((la.groups_input ?? 1) !== 1 || (la.groups_input_mixin ?? 1) !== 1) throw fail('This A2 model uses grouped convolutions.');
  if (la.slimmable != null) throw fail('This A2 model layer array is slimmable.');
  const weights = readWeights(model.weights);
  const expected = a2WeightCount(ch);
  if (weights.length !== expected) throw fail(`This model has ${weights.length} weights where an A2 with ${ch} channels has ${expected}.`);
  return ch;
}

export interface A2Selection {
  /** The WaveNet that gets rendered: the container's last submodel, or the file itself */
  model: Json;
  channels: number;
  /** The model's own sample rate, or null when the file has none */
  sampleRate: number | null;
}

/** The model a SlimmableContainer renders, whatever its shape, and the rate it works at. */
export interface ContainerChoice {
  model: Json;
  sampleRate: number | null;
}

/**
 * The model NAM core renders from a container: its ContainerModel checks (non-empty,
 * max_value strictly ascending, the last at least 1.0) and starts on its last
 * (full-size) submodel. Nothing is said about what kind of model that is.
 */
export function selectContainerModel(nam: Json): ContainerChoice {
  checkCoreVersion(nam.version);
  const rateOf = (v: unknown) => (typeof v === 'number' && v > 0 ? v : null);
  const subs = isObject(nam.config) ? nam.config.submodels : undefined;
  if (!Array.isArray(subs) || subs.length === 0) throw fail('This container file has no submodels.');
  let previous = -Infinity;
  for (const s of subs) {
    if (!isObject(s) || typeof s.max_value !== 'number' || !isObject(s.model) || !Array.isArray(s.model.weights)) {
      throw fail("One of this container file's submodels can't be read.");
    }
    if (s.max_value <= previous) throw fail("This container file's submodels aren't sorted by max_value.");
    previous = s.max_value;
    checkCoreVersion(s.model.version, 'submodel');
    const rate = s.model.sample_rate;
    if (typeof nam.sample_rate === 'number' && typeof rate === 'number' && rate !== nam.sample_rate) {
      throw fail('This container file has submodels with different sample rates.');
    }
  }
  if (previous < 1) throw fail("This container file's last submodel has a max_value below 1.0.");
  const model = (subs[subs.length - 1] as Json).model as Json;
  return { model, sampleRate: rateOf(nam.sample_rate) ?? rateOf(model.sample_rate) };
}

/** The A2 model to render from an A2 file: a bare A2 WaveNet as is, or a container's last submodel. */
export function selectA2(nam: Json): A2Selection {
  checkCoreVersion(nam.version);
  if (nam.architecture === 'WaveNet') {
    const rate = typeof nam.sample_rate === 'number' && nam.sample_rate > 0 ? nam.sample_rate : null;
    return { model: nam, channels: checkA2Shape(nam), sampleRate: rate };
  }
  const choice = selectContainerModel(nam);
  return { model: choice.model, channels: checkA2Shape(choice.model), sampleRate: choice.sampleRate };
}

/** Read the selected A2 WaveNet's weights into the renderer's tap-major layout. */
export function parseA2(selection: A2Selection): A2Model {
  const C = selection.channels;
  const r = new WeightReader(selection.model.weights as number[]);
  const rechannel = r.take(C);
  const layers = A2_KERNEL_SIZES.map((K, li): A2Layer => {
    const fileConv = r.take(C * C * K); // [out][in][kernel]
    const conv = new Float32Array(K * C * C);
    for (let o = 0; o < C; o++) for (let i = 0; i < C; i++) for (let k = 0; k < K; k++) conv[(k * C + o) * C + i] = fileConv[(o * C + i) * K + k];
    return { kernel: K, dilation: A2_DILATIONS[li], conv, convBias: r.take(C), mix: r.take(C), l1: r.take(C * C), l1Bias: r.take(C) };
  });
  const fileHead = r.take(C * A2_HEAD_TAPS); // [in][tap]
  const head = new Float32Array(A2_HEAD_TAPS * C);
  for (let i = 0; i < C; i++) for (let k = 0; k < A2_HEAD_TAPS; k++) head[k * C + i] = fileHead[i * A2_HEAD_TAPS + k];
  const [headBias, headScale] = r.take(2);
  const prewarm = layers.reduce((s, l) => s + (l.kernel - 1) * l.dilation, 0) + A2_HEAD_TAPS - 1;
  return { channels: C, rechannel, layers, head, headBias, headScale, prewarm };
}

const f = Math.fround;

export class A2Renderer implements NamRenderer {
  readonly sampleRate: number;
  private readonly model: A2Model;
  /** Per layer [C][look + BLOCK]: look frames of past input, then the current block */
  private readonly hist: Float64Array[];
  private readonly layerIn: Float64Array;
  private readonly act: Float64Array;
  /** Per layer: layer1x1 weights, [out][in] */
  private readonly l1w: Float64Array[];
  /** Per layer: where each conv tap (kernel tap, input channel) starts in the layer's history buffer */
  private readonly tapOffsets: Int32Array[];
  /** Per layer: conv weights as [out][kernel tap][in], the order the taps are summed in */
  private readonly tapWeights: Float64Array[];
  /** [C][HEAD_TAPS - 1 + BLOCK] */
  private readonly headSum: Float32Array;

  constructor(model: A2Model, sampleRate: number) {
    this.model = model;
    this.sampleRate = sampleRate;
    const C = model.channels;
    this.hist = model.layers.map((l) => new Float64Array(C * ((l.kernel - 1) * l.dilation + BLOCK)));
    this.tapOffsets = model.layers.map((l) => {
      const look = (l.kernel - 1) * l.dilation;
      const offs = new Int32Array(l.kernel * C);
      for (let k = 0; k < l.kernel; k++) for (let i = 0; i < C; i++) offs[k * C + i] = i * (look + BLOCK) + look - (l.kernel - 1 - k) * l.dilation;
      return offs;
    });
    this.tapWeights = model.layers.map((l) => {
      const w = new Float64Array(l.kernel * C * C);
      for (let o = 0; o < C; o++) for (let k = 0; k < l.kernel; k++) for (let i = 0; i < C; i++) w[(o * l.kernel + k) * C + i] = l.conv[(k * C + o) * C + i];
      return w;
    });
    this.l1w = model.layers.map((l) => Float64Array.from(l.l1));
    this.layerIn = new Float64Array(C * BLOCK);
    this.act = new Float64Array(C * BLOCK);
    this.headSum = new Float32Array(C * (A2_HEAD_TAPS - 1 + BLOCK));
    this.reset();
  }

  reset(): void {
    for (const h of this.hist) h.fill(0);
    this.headSum.fill(0);
    const zeros = new Float32Array(BLOCK);
    const sink = new Float32Array(BLOCK);
    for (let done = 0; done < this.model.prewarm; done += BLOCK) this.process(zeros, sink);
  }

  /** Dilated conv + mixin + LeakyReLU for output channel o into act[o][0..n). */
  private conv(li: number, o: number, x: Float32Array, n: number): void {
    const L = this.model.layers[li];
    const hist = this.hist[li];
    const taps = this.tapOffsets[li];
    const w = this.tapWeights[li];
    const T = taps.length;
    const wBase = o * T;
    const seed = this.model.channels === 3 ? L.convBias[o] : 0;
    const bias = this.model.channels === 3 ? 0 : L.convBias[o];
    const mix = L.mix[o];
    const out = this.act;
    const base = o * BLOCK;
    // four output frames at a time (independent chains keep the CPU busy), each summed in the
    // reference's order: taps oldest first, input channel inner
    const addBias = bias !== 0 || seed === 0;
    let t = 0;
    for (; t + 4 <= n; t += 4) {
      let a0 = seed;
      let a1 = seed;
      let a2 = seed;
      let a3 = seed;
      for (let j = 0; j < T; j++) {
        const wj = w[wBase + j];
        const p = taps[j] + t;
        a0 = f(a0 + f(wj * hist[p]));
        a1 = f(a1 + f(wj * hist[p + 1]));
        a2 = f(a2 + f(wj * hist[p + 2]));
        a3 = f(a3 + f(wj * hist[p + 3]));
      }
      if (addBias) {
        a0 = f(a0 + bias);
        a1 = f(a1 + bias);
        a2 = f(a2 + bias);
        a3 = f(a3 + bias);
      }
      a0 = f(a0 + f(mix * x[t]));
      a1 = f(a1 + f(mix * x[t + 1]));
      a2 = f(a2 + f(mix * x[t + 2]));
      a3 = f(a3 + f(mix * x[t + 3]));
      out[base + t] = a0 < 0 ? f(a0 * LEAKY_SLOPE) : a0;
      out[base + t + 1] = a1 < 0 ? f(a1 * LEAKY_SLOPE) : a1;
      out[base + t + 2] = a2 < 0 ? f(a2 * LEAKY_SLOPE) : a2;
      out[base + t + 3] = a3 < 0 ? f(a3 * LEAKY_SLOPE) : a3;
    }
    for (; t < n; t++) {
      let acc = seed;
      for (let j = 0; j < T; j++) acc = f(acc + f(w[wBase + j] * hist[taps[j] + t]));
      if (addBias) acc = f(acc + bias);
      acc = f(acc + f(mix * x[t]));
      out[base + t] = acc < 0 ? f(acc * LEAKY_SLOPE) : acc;
    }
  }

  /** layer1x1 residual for output channel o: layerIn[o] += W[o] . act (+ bias), in the reference order. */
  private residual(li: number, o: number, n: number): void {
    const C = this.model.channels;
    const l1 = this.l1w[li];
    const act = this.act;
    const layerIn = this.layerIn;
    const lin = o * BLOCK;
    const bias = this.model.layers[li].l1Bias[o];
    const nano = C === 3;
    const seed = nano ? bias : 0;
    const wo = o * C;
    let t = 0;
    for (; t + 4 <= n; t += 4) {
      let s0 = seed;
      let s1 = seed;
      let s2 = seed;
      let s3 = seed;
      for (let i = 0; i < C; i++) {
        const w = l1[wo + i];
        const a = i * BLOCK + t;
        s0 = f(s0 + f(w * act[a]));
        s1 = f(s1 + f(w * act[a + 1]));
        s2 = f(s2 + f(w * act[a + 2]));
        s3 = f(s3 + f(w * act[a + 3]));
      }
      const p = lin + t;
      if (nano) {
        layerIn[p] = f(layerIn[p] + s0);
        layerIn[p + 1] = f(layerIn[p + 1] + s1);
        layerIn[p + 2] = f(layerIn[p + 2] + s2);
        layerIn[p + 3] = f(layerIn[p + 3] + s3);
      } else {
        layerIn[p] = f(f(layerIn[p] + s0) + bias);
        layerIn[p + 1] = f(f(layerIn[p + 1] + s1) + bias);
        layerIn[p + 2] = f(f(layerIn[p + 2] + s2) + bias);
        layerIn[p + 3] = f(f(layerIn[p + 3] + s3) + bias);
      }
    }
    for (; t < n; t++) {
      let s = seed;
      for (let i = 0; i < C; i++) s = f(s + f(l1[wo + i] * act[i * BLOCK + t]));
      const p = lin + t;
      layerIn[p] = nano ? f(layerIn[p] + s) : f(f(layerIn[p] + s) + bias);
    }
  }

  process(x: Float32Array, y: Float32Array): void {
    const n = x.length;
    if (n > BLOCK || y.length !== n) throw new RangeError(`process takes equal-length blocks of at most ${BLOCK} frames`);
    if (n === 0) return;
    const m = this.model;
    const C = m.channels;
    const H = A2_HEAD_TAPS - 1 + BLOCK;
    const layerIn = this.layerIn;
    for (let c = 0; c < C; c++) {
      const r = m.rechannel[c];
      for (let t = 0; t < n; t++) layerIn[c * BLOCK + t] = f(r * x[t]);
    }
    for (let li = 0; li < m.layers.length; li++) {
      const L = m.layers[li];
      const hist = this.hist[li];
      const look = (L.kernel - 1) * L.dilation;
      const stride = look + BLOCK;
      for (let c = 0; c < C; c++) for (let t = 0; t < n; t++) hist[c * stride + look + t] = layerIn[c * BLOCK + t];
      for (let o = 0; o < C; o++) {
        this.conv(li, o, x, n);
        const sum = o * H + A2_HEAD_TAPS - 1;
        const a = o * BLOCK;
        if (li === 0) for (let t = 0; t < n; t++) this.headSum[sum + t] = this.act[a + t];
        else for (let t = 0; t < n; t++) this.headSum[sum + t] = f(this.headSum[sum + t] + this.act[a + t]);
      }
      if (li + 1 < m.layers.length) for (let o = 0; o < C; o++) this.residual(li, o, n);
      for (let c = 0; c < C; c++) hist.copyWithin(c * stride, c * stride + n, c * stride + n + look);
    }
    const headSum = this.headSum;
    for (let t = 0; t < n; t++) {
      let v = m.headBias;
      for (let k = 0; k < A2_HEAD_TAPS; k++) for (let c = 0; c < C; c++) v = f(v + f(m.head[k * C + c] * headSum[c * H + t + k]));
      y[t] = f(v * m.headScale);
    }
    for (let c = 0; c < C; c++) headSum.copyWithin(c * H, c * H + n, c * H + n + A2_HEAD_TAPS - 1);
  }
}
