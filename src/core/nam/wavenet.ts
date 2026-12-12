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

/** A layer prepared for the fused kernel: weights widened to float64 and laid out in access order. */
interface PreparedLayer {
  look: number;
  dilation: number;
  /** [o][tap][i], tap 0 the oldest frame */
  conv: Float64Array;
  convBias: Float64Array;
  mix: Float64Array;
  /** [out][in] */
  l1: Float64Array;
  l1Bias: Float64Array;
  /** conv for blocks of 4 outputs: [block][tap][i][4] */
  convQ: Float64Array;
  /** l1 for blocks of 4 outputs: [block][i][4] */
  l1Q: Float64Array;
}

interface PreparedArray {
  inSize: number;
  channels: number;
  headSize: number;
  rechannel: Float64Array;
  layers: PreparedLayer[];
  head: Float64Array;
  headBias: Float64Array;
}

const f64 = (a: Float32Array): Float64Array => Float64Array.from(a);

function prepare(model: A1Model): PreparedArray[] {
  return model.arrays.map((a) => {
    const C = a.channels;
    return {
      inSize: a.inSize,
      channels: C,
      headSize: a.headSize,
      rechannel: f64(a.rechannel),
      head: f64(a.head),
      headBias: f64(a.headBias),
      layers: a.layers.map((l) => {
        // file order is [o][i][tap]; the kernel wants [o][tap][i] so each tap's inputs are contiguous
        const conv = new Float64Array(C * 3 * C);
        for (let o = 0; o < C; o++) {
          for (let i = 0; i < C; i++) for (let k = 0; k < 3; k++) conv[o * 3 * C + k * C + i] = l.conv[(o * C + i) * 3 + k];
        }
        const l1 = f64(l.l1);
        const blocks = C >> 2;
        const convQ = new Float64Array(blocks * 12 * C);
        const l1Q = new Float64Array(blocks * 4 * C);
        for (let b = 0; b < blocks; b++) {
          for (let r = 0; r < 4; r++) {
            const o = b * 4 + r;
            for (let k = 0; k < 3; k++) for (let i = 0; i < C; i++) convQ[b * 12 * C + (k * C + i) * 4 + r] = conv[o * 3 * C + k * C + i];
            for (let i = 0; i < C; i++) l1Q[b * 4 * C + i * 4 + r] = l1[o * C + i];
          }
        }
        return { look: l.look, dilation: l.dilation, conv, convBias: f64(l.convBias), mix: f64(l.mix), l1, l1Bias: f64(l.l1Bias), convQ, l1Q };
      }),
    };
  });
}

/** y[t][o] = bias[o] + sum_i W[o][i] x[t][i], frame-major, x read from xOff frames in, y written yOff frames in. */
function matmul1x1(
  W: Float64Array,
  bias: Float64Array | null,
  x: Float64Array,
  xOff: number,
  cin: number,
  cout: number,
  n: number,
  y: Float64Array,
  yOff: number,
): void {
  for (let t = 0; t < n; t++) {
    const xb = (xOff + t) * cin;
    const yb = (yOff + t) * cout;
    for (let o = 0; o < cout; o++) {
      let acc = bias ? bias[o] : 0;
      const wb = o * cin;
      for (let i = 0; i < cin; i++) acc += W[wb + i] * x[xb + i];
      y[yb + o] = acc;
    }
  }
}

/**
 * Renders in float64 and frame-major buffers ([frame][channel]), block by block and
 * layer by layer. Each layer's input buffer holds (look) frames of history followed by
 * the current block, and the layer writes its residual output straight into the next
 * layer's buffer, so nothing is copied between layers. Per frame the dilated
 * convolution, input mixin, tanh, head accumulation and 1x1 are one fused pass.
 */
export class A1Renderer implements NamRenderer {
  readonly sampleRate: number;
  private readonly model: A1Model;
  private readonly prep: PreparedArray[];
  /** Per layer: [look + BLOCK][C], history then the current block */
  private readonly bufs: Float64Array[][];
  private readonly arrayOut: Float64Array;
  private readonly z: Float64Array;
  private readonly headSum: Float64Array;
  private readonly headOut: Float64Array[];

  constructor(model: A1Model, sampleRate: number) {
    this.model = model;
    this.sampleRate = sampleRate;
    this.prep = prepare(model);
    const maxC = Math.max(...model.arrays.map((a) => a.channels));
    this.bufs = model.arrays.map((a) => a.layers.map((l) => new Float64Array(a.channels * (l.look + BLOCK))));
    this.arrayOut = new Float64Array(maxC * BLOCK);
    this.z = new Float64Array(2 * maxC);
    this.headSum = new Float64Array(maxC * BLOCK);
    this.headOut = model.arrays.map((a) => new Float64Array(a.headSize * BLOCK));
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
    const arrays = this.prep;
    const z = this.z;
    const headSum = this.headSum;
    for (let ai = 0; ai < arrays.length; ai++) {
      const a = arrays[ai];
      const C = a.channels;
      const lastArray = ai + 1 === arrays.length;
      const layers = a.layers;
      // rechannel straight into the first layer's buffer
      const first = this.bufs[ai][0];
      const firstLook = layers[0].look;
      if (ai === 0) {
        const wr = a.rechannel; // inSize is 1
        for (let t = 0; t < n; t++) {
          const v = input[t];
          const base = (firstLook + t) * C;
          for (let c = 0; c < C; c++) first[base + c] = wr[c] * v;
        }
      } else {
        matmul1x1(a.rechannel, null, this.arrayOut, 0, a.inSize, C, n, first, firstLook);
      }
      if (ai > 0) {
        const prevHead = this.headOut[ai - 1];
        for (let j = 0; j < C * n; j++) headSum[j] = prevHead[j];
      } else headSum.fill(0, 0, C * n);

      const C3 = 3 * C;
      for (let li = 0; li < layers.length; li++) {
        const L = layers[li];
        const buf = this.bufs[ai][li];
        const look = L.look;
        const dC = L.dilation * C;
        const cw = L.conv;
        const cb = L.convBias;
        const mix = L.mix;
        const l1 = L.l1;
        const cq = L.convQ;
        const l1q = L.l1Q;
        const l1b = L.l1Bias;
        const lastLayer = li + 1 === layers.length;
        const skipOut = lastLayer && lastArray;
        const dest = lastLayer ? this.arrayOut : this.bufs[ai][li + 1];
        const destOff = lastLayer ? 0 : layers[li + 1].look;
        // two frames per pass, so every weight loaded is used twice; an odd last frame is done twice
        for (let t = 0; t < n; t += 2) {
          const tB = t + 1 < n ? t + 1 : t;
          const p2 = (look + t) * C;
          const p1 = p2 - dC;
          const p0 = p1 - dC;
          const q2 = (look + tB) * C;
          const q1 = q2 - dC;
          const q0 = q1 - dC;
          const xt = input[t];
          const xu = input[tB];
          // dilated convolution + mixin
          let o = 0;
          for (; o + 4 <= C; o += 4) {
            let w = o * 3 * C;
            let a0 = cb[o] + mix[o] * xt;
            let a1 = cb[o + 1] + mix[o + 1] * xt;
            let a2 = cb[o + 2] + mix[o + 2] * xt;
            let a3 = cb[o + 3] + mix[o + 3] * xt;
            let b0 = cb[o] + mix[o] * xu;
            let b1 = cb[o + 1] + mix[o + 1] * xu;
            let b2 = cb[o + 2] + mix[o + 2] * xu;
            let b3 = cb[o + 3] + mix[o + 3] * xu;
            // one tap at a time keeps the 8 accumulators and the loaded values in registers
            for (let k = 0; k < 3; k++) {
              const sx = k === 0 ? p0 : k === 1 ? p1 : p2;
              const sy = k === 0 ? q0 : k === 1 ? q1 : q2;
              for (let i = 0; i < C; i++, w += 4) {
                const x = buf[sx + i];
                const y = buf[sy + i];
                const w0 = cq[w];
                const w1 = cq[w + 1];
                const w2 = cq[w + 2];
                const w3 = cq[w + 3];
                a0 += w0 * x;
                b0 += w0 * y;
                a1 += w1 * x;
                b1 += w1 * y;
                a2 += w2 * x;
                b2 += w2 * y;
                a3 += w3 * x;
                b3 += w3 * y;
              }
            }
            z[o] = a0;
            z[o + 1] = a1;
            z[o + 2] = a2;
            z[o + 3] = a3;
            z[C + o] = b0;
            z[C + o + 1] = b1;
            z[C + o + 2] = b2;
            z[C + o + 3] = b3;
          }
          for (; o < C; o++) {
            const w0 = o * C3;
            let a0 = cb[o] + mix[o] * xt;
            let b0 = cb[o] + mix[o] * xu;
            for (let i = 0; i < C; i++) {
              const w = cw[w0 + i];
              const v = cw[w0 + C + i];
              const u = cw[w0 + 2 * C + i];
              a0 += w * buf[p0 + i] + v * buf[p1 + i] + u * buf[p2 + i];
              b0 += w * buf[q0 + i] + v * buf[q1 + i] + u * buf[q2 + i];
            }
            z[o] = a0;
            z[C + o] = b0;
          }
          // fast tanh, and the head sum
          const hb = t * C;
          const hc = tB * C;
          for (let c = 0; c < 2 * C; c++) {
            const x = z[c];
            const ax = Math.abs(x);
            const x2 = x * x;
            z[c] =
              (x * (2.45550750702956 + 2.45550750702956 * ax + (0.893229853513558 + 0.821226666969744 * ax) * x2)) /
              (2.44506634652299 + (2.44506634652299 + x2) * Math.abs(x + 0.814642734961073 * x * ax));
          }
          for (let c = 0; c < C; c++) {
            headSum[hb + c] += z[c];
            if (tB !== t) headSum[hc + c] += z[C + c];
          }
          if (skipOut) continue;
          // layer 1x1 plus the residual, into the next buffer
          const db = (destOff + t) * C;
          const dc = (destOff + tB) * C;
          let c = 0;
          for (; c + 4 <= C; c += 4) {
            let w = c * C;
            let a0 = l1b[c] + buf[p2 + c];
            let a1 = l1b[c + 1] + buf[p2 + c + 1];
            let a2 = l1b[c + 2] + buf[p2 + c + 2];
            let a3 = l1b[c + 3] + buf[p2 + c + 3];
            let b0 = l1b[c] + buf[q2 + c];
            let b1 = l1b[c + 1] + buf[q2 + c + 1];
            let b2 = l1b[c + 2] + buf[q2 + c + 2];
            let b3 = l1b[c + 3] + buf[q2 + c + 3];
            for (let i = 0; i < C; i++, w += 4) {
              const zi = z[i];
              const zj = z[C + i];
              const w0 = l1q[w];
              const w1 = l1q[w + 1];
              const w2 = l1q[w + 2];
              const w3 = l1q[w + 3];
              a0 += w0 * zi;
              b0 += w0 * zj;
              a1 += w1 * zi;
              b1 += w1 * zj;
              a2 += w2 * zi;
              b2 += w2 * zj;
              a3 += w3 * zi;
              b3 += w3 * zj;
            }
            dest[db + c] = a0;
            dest[db + c + 1] = a1;
            dest[db + c + 2] = a2;
            dest[db + c + 3] = a3;
            dest[dc + c] = b0;
            dest[dc + c + 1] = b1;
            dest[dc + c + 2] = b2;
            dest[dc + c + 3] = b3;
          }
          for (; c < C; c++) {
            const r0 = c * C;
            let a0 = l1b[c] + buf[p2 + c];
            let b0 = l1b[c] + buf[q2 + c];
            for (let i = 0; i < C; i++) {
              const w = l1[r0 + i];
              a0 += w * z[i];
              b0 += w * z[C + i];
            }
            dest[db + c] = a0;
            dest[dc + c] = b0;
          }
        }
        // keep the last `look` frames of this layer's input as history for the next block
        if (n < BLOCK + look) buf.copyWithin(0, n * C, (n + look) * C);
      }
      matmul1x1(a.head, a.headBias, headSum, 0, C, a.headSize, n, this.headOut[ai], 0);
    }
    const last = this.headOut[arrays.length - 1];
    for (let t = 0; t < n; t++) output[t] = m.headScale * last[t];
  }
}
