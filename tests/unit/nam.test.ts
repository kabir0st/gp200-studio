// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
vi.setConfig({ testTimeout: 90000 })
import { existsSync, readFileSync } from 'node:fs';
import {
  parseNam,
  renderNam,
  createRenderer,
  NamFileError,
  NamUnsupportedError,
  BLOCK,
} from '@/core/nam';

const FIX = 'tests/fixtures/nam/';
const text = (name: string) => {
  // 'nano_a2.nam' is not a file: it is the 3-channel first submodel of the NAM core A2 example, as a bare A2 model.
  if (name === 'nano_a2.nam') {
    const outer = JSON.parse(readFileSync(FIX + 'nam_core_a2.nam', 'utf8'));
    const inner = outer.config.submodels[0].model;
    return JSON.stringify({ ...inner, sample_rate: inner.sample_rate ?? outer.sample_rate });
  }
  return readFileSync(FIX + name, 'utf8');
};
const json = (name: string) => JSON.parse(text(name));
const f32 = (name: string) => {
  const b = readFileSync(FIX + name);
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
};

/** Park-Miller noise at +-0.25 (exact in float32): the input the reference outputs were rendered from. */
function noise(n: number): Float32Array {
  const x = new Float32Array(n);
  let s = 1;
  for (let i = 0; i < n; i++) {
    s = (s * 16807) % 2147483647;
    x[i] = (s / 2147483647 - 0.5) * 0.5;
  }
  return x;
}

const maxAbsDiff = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
};

describe('parseNam: files that can be rendered', () => {
  it('describes an A1 standard 0.5.x model', () => {
    const { info } = parseNam(text('wavenet_a1_standard.nam'));
    expect(info).toMatchObject({
      version: '0.5.0',
      architecture: 'WaveNet',
      family: 'A1',
      sizeName: 'standard',
      sampleRate: 48000,
      sampleRateInFile: false,
      usable: true,
    });
    expect(info.reason).toMatch(/can be rendered/);
  });

  it('describes an A2 container and reads its metadata', () => {
    const { info } = parseNam(text('nam_core_a2.nam'));
    expect(info).toMatchObject({
      version: '0.7.0',
      architecture: 'SlimmableContainer',
      family: 'A2',
      sizeName: 'standard',
      sampleRate: 48000,
      sampleRateInFile: true,
      usable: true,
    });
    expect(info.loudness).toBeCloseTo(-26.3839, 3);
    expect(info.inputLevelDbu).toBeCloseTo(14.76, 3);
    expect(info.outputLevelDbu).toBeNull();
  });

  it('describes the 3-channel A2 as nano', () => {
    const { info } = parseNam(text('nano_a2.nam'));
    expect(info).toMatchObject({ family: 'A2', sizeName: 'nano', usable: true });
  });

  it('takes the sample rate from the file when it has one', () => {
    const j = json('wavenet_a1_standard.nam');
    j.sample_rate = 44100;
    const { info } = parseNam(JSON.stringify(j));
    expect(info.sampleRate).toBe(44100);
    expect(info.sampleRateInFile).toBe(true);
  });

  it('accepts a bare A2 WaveNet (one container submodel exported alone)', () => {
    const j = json('nam_core_a2.nam');
    const last = j.config.submodels[j.config.submodels.length - 1].model;
    const { info } = parseNam(JSON.stringify(last));
    expect(info).toMatchObject({ family: 'A2', sizeName: 'standard', usable: true });
  });

  it('refuses an A1 whose channel counts do not match its weights', () => {
    const j = json('wavenet_a1_standard.nam');
    j.config.layers[0].channels = 8;
    const { info } = parseNam(JSON.stringify(j));
    expect(info.usable).toBe(false);
    expect(info.reason).toMatch(/chain|weights/);
  });
});

describe('parseNam: files that cannot be rendered', () => {
  it('throws a clear error for text that is not JSON', () => {
    expect(() => parseNam('this is not json {')).toThrow(NamFileError);
    expect(() => parseNam('{"version": "0.5.0", "architecture": ')).toThrow(/not valid JSON/);
    expect(() => parseNam('')).toThrow(NamFileError);
  });

  it('throws for JSON that is not an object', () => {
    expect(() => parseNam('[1,2,3]')).toThrow(NamFileError);
    expect(() => parseNam('42')).toThrow(NamFileError);
    expect(() => parseNam('null')).toThrow(NamFileError);
  });

  it('returns usable=false for other architectures', () => {
    for (const architecture of ['LSTM', 'ConvNet', 'Linear', 'SomethingNew']) {
      const { info } = parseNam(JSON.stringify({ version: '0.5.4', architecture, config: {}, weights: [1] }));
      expect(info.usable).toBe(false);
      expect(info.family).toBeNull();
      expect(info.reason).toMatch(/can't be rendered here/);
    }
  });

  it('returns usable=false for an empty object or a missing architecture', () => {
    expect(parseNam('{}').info.usable).toBe(false);
    expect(parseNam('{}').info.reason).toMatch(/what kind of model/);
  });

  it('refuses versions outside 0.5 to 0.7, and missing versions', () => {
    const old = json('wavenet_a1_standard.nam');
    old.version = '0.4.0';
    expect(parseNam(JSON.stringify(old)).info.usable).toBe(false);
    old.version = '0.9.0';
    expect(parseNam(JSON.stringify(old)).info.reason).toMatch(/0\.9\.0/);
    delete old.version;
    expect(parseNam(JSON.stringify(old)).info.usable).toBe(false);
  });

  it('refuses a wrong weight count and non-numeric weights', () => {
    const j = json('wavenet_a1_standard.nam');
    const short = { ...j, weights: j.weights.slice(0, -5) };
    expect(parseNam(JSON.stringify(short)).info.reason).toMatch(/weights/);
    const bad = { ...j, weights: [...j.weights.slice(0, 10), 'x', ...j.weights.slice(11)] };
    expect(parseNam(JSON.stringify(bad)).info.reason).toMatch(/not a number/);
    const none = { ...j, weights: [] };
    expect(parseNam(JSON.stringify(none)).info.usable).toBe(false);
  });

  it('refuses an A1 with a different activation or a gated layer', () => {
    const a = json('wavenet_a1_standard.nam');
    a.config.layers[0].activation = 'ReLU';
    expect(parseNam(JSON.stringify(a)).info.reason).toMatch(/ReLU/);
    const g = json('wavenet_a1_standard.nam');
    g.config.layers[1].gated = true;
    expect(parseNam(JSON.stringify(g)).info.reason).toMatch(/gated/);
  });

  it('refuses an A2 that is not the standard or nano shape', () => {
    const j = json('nam_core_a2.nam');
    j.config.submodels[1].model.config.layers[0].channels = 16;
    const { info } = parseNam(JSON.stringify(j));
    expect(info.usable).toBe(false);
    expect(info.reason).toMatch(/16 channels/);
  });

  it('refuses a container with no submodels or unsorted submodels', () => {
    const j = json('nam_core_a2.nam');
    const none = { ...j, config: { submodels: [] } };
    expect(parseNam(JSON.stringify(none)).info.usable).toBe(false);
    const swapped = { ...j, config: { submodels: [...j.config.submodels].reverse() } };
    expect(parseNam(JSON.stringify(swapped)).info.reason).toMatch(/sorted/);
  });

  it('never throws on mangled models; it says they cannot be rendered', () => {
    const base = json('nam_core_a2.nam');
    const a1 = json('wavenet_a1_standard.nam');
    const mangles: unknown[] = [
      { ...base, config: null },
      { ...base, config: { submodels: [null] } },
      { ...base, config: { submodels: [{ max_value: 1, model: {} }] } },
      { ...a1, config: { layers: [null, 3] } },
      { ...a1, config: { layers: 'x', head_scale: 1 } },
      { ...a1, config: { ...a1.config, layers: [{ ...a1.config.layers[0], dilations: 'x' }, a1.config.layers[1]] } },
      { ...a1, config: { ...a1.config, layers: [{ ...a1.config.layers[0], dilations: [0, -1] }, a1.config.layers[1]] } },
      { ...a1, config: { ...a1.config, layers: [{ ...a1.config.layers[0], channels: 1e9 }, a1.config.layers[1]] } },
      { ...a1, weights: 'nope' },
      { version: 7, architecture: 7 },
      { version: '0.5.0', architecture: 'WaveNet', metadata: 'oops' },
    ];
    for (const m of mangles) {
      const model = parseNam(JSON.stringify(m));
      expect(model.info.usable).toBe(false);
      expect(model.info.reason.length).toBeGreaterThan(10);
    }
  });

  it('cannot be rendered when not usable', () => {
    const model = parseNam('{}');
    expect(() => renderNam(model, new Float32Array(10))).toThrow(NamUnsupportedError);
    expect(() => createRenderer(model)).toThrow(/what kind of model/);
  });
});

describe('renderNam: A2 against NeuralAmpModelerCore reference output', () => {
  // References rendered with NAM core's A2 fast path (commit baf1bf8), Reset(48000, 1024),
  // then 1024-frame blocks, on the same noise. 3003 frames end in a partial block.
  it.each([
    ['A2 standard (8 channels)', 'nam_core_a2.nam', 'nam_core_a2.lcg3003.f32'],
  ])('is bit-exact: %s', (_, nam, ref) => {
    const y = renderNam(parseNam(text(nam)), noise(3003));
    const expected = f32(ref);
    expect(y.length).toBe(3003);
    const err = maxAbsDiff(y, expected);
    console.info(`max abs error vs reference, ${nam}: ${err}`);
    expect(err).toBe(0);
    expect(Array.from(y)).toEqual(Array.from(expected));
  });

  it('gives the same output when the signal arrives in odd-sized chunks', () => {
    const model = parseNam(text('nam_core_a2.nam'));
    const x = noise(3003);
    const r = createRenderer(model);
    const out = new Float32Array(x.length);
    let pos = 0;
    for (const size of [1, 7, 1000, 3, 64, 500, 1024, 400]) {
      const end = Math.min(pos + size, x.length);
      r.process(x.subarray(pos, end), out.subarray(pos, end));
      pos = end;
    }
    r.process(x.subarray(pos), out.subarray(pos));
    expect(Array.from(out)).toEqual(Array.from(f32('nam_core_a2.lcg3003.f32')));
  });

  it('renders a bare A2 the same as its container', () => {
    const j = json('nam_core_a2.nam');
    const bare = parseNam(JSON.stringify(j.config.submodels[1].model));
    const x = noise(2000);
    expect(Array.from(renderNam(bare, x))).toEqual(Array.from(renderNam(parseNam(text('nam_core_a2.nam')), x)));
  });

  it('starts again from the zero-input state after reset()', () => {
    const model = parseNam(text('nano_a2.nam'));
    const r = createRenderer(model);
    const x = noise(1500);
    const a = new Float32Array(1500);
    const b = new Float32Array(1500);
    r.process(x.subarray(0, BLOCK), a.subarray(0, BLOCK));
    r.reset();
    r.process(x.subarray(0, BLOCK), b.subarray(0, BLOCK));
    expect(Array.from(b.subarray(0, BLOCK))).toEqual(Array.from(a.subarray(0, BLOCK)));
  });
});

/**
 * An independent A1 WaveNet: whole signal at a time, double precision, straight from
 * the JSON (0.5.x layout), written from the NAM WaveNet definition rather than from
 * the renderer's block structure.
 */
function referenceA1(nam: any, x: Float32Array, activation: (v: number) => number): Float64Array {
  const w: number[] = nam.weights;
  let p = 0;
  const take = (n: number) => w.slice(p, (p += n));
  const dilationsTotal = nam.config.layers.reduce((s: number, la: any) => s + la.dilations.reduce((a: number, d: number) => a + 2 * d, 0), 0);
  const pad = 2 * dilationsTotal + 8;
  const N = pad + x.length;
  const input = new Float64Array(N);
  for (let i = 0; i < x.length; i++) input[pad + i] = x[i];
  let signal: Float64Array[] = [input];
  let prevHead: Float64Array[] | null = null;
  for (const la of nam.config.layers) {
    const C: number = la.channels;
    // NAM core's reading of the layer array: 0.7.x keys (head object, kernel_sizes) or the 0.5.x ones
    const headSize: number = la.head ? la.head.out_channels : la.head_size;
    const headBias: boolean = la.head ? la.head.bias : la.head_bias;
    if (la.head) {
      expect(la.head.kernel_size).toBe(1);
      expect(la.kernel_sizes.every((k: number) => k === 3)).toBe(true);
      expect(la.activation.every((a: any) => a.type === 'Tanh')).toBe(true);
      expect(la.bottleneck ?? C).toBe(C);
      expect(la.head1x1?.active ?? false).toBe(false);
      expect(la.layer1x1?.active ?? true).toBe(true);
      expect(la.gating_mode.every((g: string) => g === 'none')).toBe(true);
    }
    const rech = take(C * la.input_size);
    let h: Float64Array[] = Array.from({ length: C }, (_, c) => {
      const o = new Float64Array(N);
      for (let t = 0; t < N; t++) for (let i = 0; i < la.input_size; i++) o[t] += rech[c * la.input_size + i] * signal[i][t];
      return o;
    });
    let headSum: Float64Array[] = prevHead ?? Array.from({ length: C }, () => new Float64Array(N));
    headSum = headSum.map((a) => Float64Array.from(a));
    for (const d of la.dilations as number[]) {
      const conv = take(C * C * 3);
      const cb = take(C);
      const mix = take(C);
      const l1 = take(C * C);
      const l1b = take(C);
      const a: Float64Array[] = [];
      for (let o = 0; o < C; o++) {
        const z = new Float64Array(N);
        for (let t = 0; t < N; t++) {
          let s = cb[o] + mix[o] * input[t];
          for (let i = 0; i < C; i++)
            for (let k = 0; k < 3; k++) {
              const tt = t - (2 - k) * d;
              if (tt >= 0) s += conv[(o * C + i) * 3 + k] * h[i][tt];
            }
          z[t] = activation(s);
        }
        a.push(z);
      }
      const next: Float64Array[] = [];
      for (let o = 0; o < C; o++) {
        const hn = new Float64Array(N);
        for (let t = 0; t < N; t++) {
          let s = l1b[o] + h[o][t];
          for (let i = 0; i < C; i++) s += l1[o * C + i] * a[i][t];
          hn[t] = s;
        }
        next.push(hn);
      }
      for (let c = 0; c < C; c++) for (let t = 0; t < N; t++) headSum[c][t] += a[c][t];
      h = next;
    }
    const hs: number = headSize;
    const head = take(hs * C);
    const hb = headBias ? take(hs) : new Array(hs).fill(0);
    prevHead = Array.from({ length: hs }, (_, o) => {
      const out = new Float64Array(N);
      for (let t = 0; t < N; t++) {
        let s = hb[o];
        for (let c = 0; c < C; c++) s += head[o * C + c] * headSum[c][t];
        out[t] = s;
      }
      return out;
    });
    signal = h;
  }
  const scale = take(1)[0];
  expect(p).toBe(w.length);
  return (prevHead as unknown as Float64Array[])[0].slice(pad).map((v) => v * scale);
}

/** NAM core's fast tanh, in double precision. */
const fastTanh = (x: number) => {
  const ax = Math.abs(x);
  const x2 = x * x;
  return (
    (x * (2.45550750702956 + 2.45550750702956 * ax + (0.893229853513558 + 0.821226666969744 * ax) * x2)) /
    (2.44506634652299 + (2.44506634652299 + x2) * Math.abs(x + 0.814642734961073 * x * ax))
  );
};

describe('renderNam: A1 against an independent scalar reference', () => {
  // There is no NeuralAmpModelerCore reference output for A1 in the fixtures, so the
  // reference is written here, whole-signal and double precision, with the same fast tanh.
  const x = noise(2500);

  it('agrees with the reference to float32 noise (standard, 0.5.x layout)', () => {
    const j = json('wavenet_a1_standard.nam');
    const y = renderNam(parseNam(text('wavenet_a1_standard.nam')), x);
    const ref = referenceA1(j, x, fastTanh);
    const err = maxAbsDiff(y, ref);
    console.info(`A1 standard: max abs error vs double-precision reference: ${err}`);
    expect(y.length).toBe(x.length);
    expect(err).toBeLessThan(1e-5);
    // and the signal is not silent or constant
    expect(maxAbsDiff(y, new Float32Array(y.length))).toBeGreaterThan(1e-3);
  });

  it('stays close to the same network with an exact tanh (fast tanh is an approximation)', () => {
    const y = renderNam(parseNam(text('wavenet_a1_standard.nam')), x);
    const ref = referenceA1(json('wavenet_a1_standard.nam'), x, Math.tanh);
    const err = maxAbsDiff(y, ref);
    console.info(`A1 standard: max abs error vs exact-tanh reference: ${err}`);
    expect(err).toBeLessThan(1e-2);
  });

  it('gives the same output in chunks of any size', () => {
    const model = parseNam(text('wavenet_a1_standard.nam'));
    const oneShot = renderNam(model, x);
    const r = createRenderer(model);
    const out = new Float32Array(x.length);
    let pos = 0;
    for (const size of [1, 5, 999, 17, 1024, 300]) {
      r.process(x.subarray(pos, pos + size), out.subarray(pos, pos + size));
      pos += size;
    }
    r.process(x.subarray(pos), out.subarray(pos));
    expect(maxAbsDiff(out, oneShot)).toBeLessThan(1e-6);
  });

  it('renders the 0.7.x layout of the same model identically', () => {
    const j = json('wavenet_a1_standard.nam');
    const v7 = {
      version: '0.7.0',
      architecture: 'WaveNet',
      sample_rate: 48000,
      config: {
        layers: j.config.layers.map((la: any) => ({
          input_size: la.input_size,
          condition_size: la.condition_size,
          channels: la.channels,
          kernel_sizes: la.dilations.map(() => 3),
          dilations: la.dilations,
          activation: la.dilations.map(() => ({ type: 'Tanh' })),
          gating_mode: la.dilations.map(() => 'none'),
          head: { out_channels: la.head_size, kernel_size: 1, bias: la.head_bias },
        })),
        head: null,
        head_scale: j.config.head_scale,
      },
      weights: j.weights,
    };
    const model = parseNam(JSON.stringify(v7));
    expect(model.info).toMatchObject({ usable: true, family: 'A1', sizeName: 'standard', version: '0.7.0' });
    const a = renderNam(model, x);
    const b = renderNam(parseNam(text('wavenet_a1_standard.nam')), x);
    expect(Array.from(a)).toEqual(Array.from(b));
  });

  it('handles empty input and reports progress', () => {
    const model = parseNam(text('wavenet_a1_standard.nam'));
    expect(renderNam(model, new Float32Array(0)).length).toBe(0);
    const seen: number[] = [];
    renderNam(model, noise(3000), (f) => seen.push(f));
    expect(seen[seen.length - 1]).toBe(1);
    expect(seen.every((v, i) => i === 0 || v >= seen[i - 1])).toBe(true);
  });

  it('refuses blocks larger than BLOCK', () => {
    const r = createRenderer(parseNam(text('wavenet_a1_standard.nam')));
    expect(() => r.process(new Float32Array(BLOCK + 1), new Float32Array(BLOCK + 1))).toThrow(RangeError);
  });
});

/** Straight DFT-free spectrum: power in octave bands from a radix-2 FFT of Hann-windowed frames. */
function octaveBandsDb(x: ArrayLike<number>, rate: number): number[] {
  const N = 4096;
  const power = new Float64Array(N / 2);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let start = 0; start + N <= x.length; start += N / 2) {
    for (let i = 0; i < N; i++) {
      re[i] = x[start + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
      im[i] = 0;
    }
    for (let i = 1, j = 0; i < N; i++) {
      let bit = N >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) [re[i], re[j]] = [re[j], re[i]];
    }
    for (let len = 2; len <= N; len <<= 1) {
      const ang = (-2 * Math.PI) / len;
      for (let i = 0; i < N; i += len)
        for (let k = 0; k < len / 2; k++) {
          const wr = Math.cos(ang * k);
          const wi = Math.sin(ang * k);
          const ur = re[i + k];
          const ui = im[i + k];
          const vr = re[i + k + len / 2] * wr - im[i + k + len / 2] * wi;
          const vi = re[i + k + len / 2] * wi + im[i + k + len / 2] * wr;
          re[i + k] = ur + vr;
          im[i + k] = ui + vi;
          re[i + k + len / 2] = ur - vr;
          im[i + k + len / 2] = ui - vi;
        }
    }
    for (let i = 0; i < N / 2; i++) power[i] += re[i] * re[i] + im[i] * im[i];
  }
  const bands: number[] = [];
  for (let lo = 125; lo < rate / 2 && lo < 16000; lo *= 2) {
    let sum = 0;
    for (let i = Math.floor((lo * N) / rate); i < Math.min(N / 2, Math.floor((2 * lo * N) / rate)); i++) sum += power[i];
    bands.push(10 * Math.log10(sum + 1e-30));
  }
  return bands;
}

const rms = (a: ArrayLike<number>) => Math.sqrt(Array.from(a as ArrayLike<number> & number[]).reduce((s, v) => s + v * v, 0) / a.length);

/** A guitar-ish test signal: two sine partials and some noise, peaks around 0.5. */
function guitarish(n: number, rate = 48000): Float32Array {
  const nz = noise(n);
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    y[i] = 0.25 * Math.sin((2 * Math.PI * 196 * i) / rate) + 0.12 * Math.sin((2 * Math.PI * 392 * i) / rate) + 0.3 * nz[i];
  }
  return y;
}

/**
 * The 0.7.0 trainer layout: a SlimmableContainer whose submodels are two-array Tanh WaveNets
 * (16/8 channels for the largest) with per-layer-array activation / kernel / gating lists and
 * head objects. Built here from the A1 standard fixture's weights so the container is exercised
 * without any outside file; the result must equal that model rendered as plain A1.
 */
function v7Wavenet(a1: any, extra: (la: any, i: number) => void = () => {}) {
  return {
    version: '0.7.0',
    architecture: 'WaveNet',
    config: {
      layers: a1.config.layers.map((la: any, i: number) => {
        const n = la.dilations.length;
        const out: any = {
          input_size: la.input_size,
          condition_size: la.condition_size,
          head: { out_channels: la.head_size, kernel_size: 1, bias: la.head_bias },
          channels: la.channels,
          kernel_sizes: la.dilations.map(() => 3),
          dilations: la.dilations,
          activation: la.dilations.map(() => ({ type: 'Tanh' })),
          bottleneck: la.channels,
          head1x1: { active: false, out_channels: 1, groups: 1 },
          layer1x1: { active: true, groups: 1 },
          groups_input: 1,
          groups_input_mixin: 1,
          gating_mode: Array(n).fill('none'),
          secondary_activation: Array(n).fill(null),
          slimmable: null,
        };
        for (const k of ['conv_pre_film', 'conv_post_film', 'input_mixin_pre_film', 'input_mixin_post_film', 'activation_pre_film', 'activation_post_film', 'layer1x1_post_film', 'head1x1_post_film'])
          out[k] = { active: false, shift: true, groups: 1 };
        extra(out, i);
        return out;
      }),
      head: null,
      head_scale: a1.config.head_scale,
    },
    weights: a1.weights,
    sample_rate: 48000,
  };
}

describe('renderNam: 0.7.0 trainer WaveNets in a container (two layer arrays, Tanh)', () => {
  const a1 = json('wavenet_a1_standard.nam');
  const x = noise(2500);
  const container = (largest: unknown) => ({
    version: '0.7.0',
    architecture: 'SlimmableContainer',
    config: {
      submodels: [
        { max_value: 0.5, model: { ...v7Wavenet(a1), weights: a1.weights.slice(0, 5) } },
        { max_value: 1.0, model: largest },
      ],
    },
    weights: [],
    sample_rate: 48000,
  });

  it('is described as an A2 container holding a WaveNet 16/8 and renders its last submodel', () => {
    const model = parseNam(JSON.stringify(container(v7Wavenet(a1))));
    expect(model.info).toMatchObject({ usable: true, family: 'A1', sizeName: 'standard', architecture: 'SlimmableContainer', sampleRate: 48000, version: '0.7.0' });
    expect(model.info.reason).toMatch(/A2 container.*WaveNet 16\/8/);
    const ref = referenceA1(v7Wavenet(a1), x, fastTanh);
    const y = renderNam(model, x);
    const err = maxAbsDiff(y, ref);
    console.info(`0.7.0 container, 16/8: max abs error vs double-precision reference: ${err}`);
    expect(err).toBeLessThan(1e-5);
    // and it is the same signal as the plain A1 model with the same weights
    expect(maxAbsDiff(y, renderNam(parseNam(text('wavenet_a1_standard.nam')), x))).toBeLessThan(1e-6);
  });

  it('reads a bare 0.7.0 two-array WaveNet too, and takes the rate from the submodel when the container has none', () => {
    const bare = parseNam(JSON.stringify(v7Wavenet(a1)));
    expect(bare.info).toMatchObject({ usable: true, family: 'A1', sizeName: 'standard' });
    const c = container({ ...v7Wavenet(a1), sample_rate: 44100 }) as any;
    delete c.sample_rate;
    expect(parseNam(JSON.stringify(c)).info).toMatchObject({ usable: true, sampleRate: 44100, sampleRateInFile: true });
  });

  it('keeps refusing a one-array LeakyReLU container that is not an A2 size, with its own reason', () => {
    const j = json('nam_core_a2.nam');
    j.config.submodels[1].model.config.layers[0].channels = 16;
    expect(parseNam(JSON.stringify(j)).info.reason).toMatch(/16 channels/);
  });

  const refused: [string, (la: any, i: number) => void, RegExp][] = [
    ['gated layers', (la) => (la.gating_mode = la.gating_mode.map(() => 'gated')), /gated/],
    ['blended layers', (la) => (la.gating_mode = la.gating_mode.map(() => 'blended')), /gated/],
    ['a secondary activation', (la) => (la.secondary_activation = la.secondary_activation.map(() => ({ type: 'Sigmoid' }))), /gated/],
    ['FiLM', (la) => (la.conv_post_film = { active: true, shift: true, groups: 1 }), /FiLM/],
    ['an active head1x1', (la) => (la.head1x1 = { active: true, out_channels: 2, groups: 1 }), /head1x1/],
    ['an inactive layer1x1', (la) => (la.layer1x1 = { active: false, groups: 1 }), /layer1x1/],
    ['a grouped layer1x1', (la) => (la.layer1x1 = { active: true, groups: 2 }), /layer1x1/],
    ['grouped convolutions', (la) => (la.groups_input = 2), /grouped/],
    ['a bottleneck', (la) => (la.bottleneck = la.channels / 2), /bottleneck/],
    ['an unknown activation', (la) => (la.activation = la.activation.map(() => ({ type: 'SiLU' }))), /SiLU/],
    ['LeakyReLU', (la) => (la.activation = la.activation.map(() => ({ type: 'LeakyReLU', negative_slope: 0.01 }))), /LeakyReLU/],
    ['a long head kernel', (la) => (la.head.kernel_size = 2), /head kernel/],
    ['kernel size 5', (la) => (la.kernel_sizes = la.kernel_sizes.map(() => 5)), /kernel size 5/],
    ['mixed activations', (la, i) => (la.activation = la.activation.map((a: any, j: number) => (j === 1 && i === 0 ? { type: 'ReLU' } : a))), /different activation/],
    ['a slimmable layer', (la) => (la.slimmable = { method: 'slice_channels_uniform' }), /slimmable/],
  ];
  it.each(refused)('refuses %s with a precise reason, inside a container', (_, mutate, reason) => {
    const m = parseNam(JSON.stringify(container(v7Wavenet(a1, (la, i) => (i === 0 ? mutate(la, i) : undefined)))));
    expect(m.info.usable).toBe(false);
    expect(m.info.reason).toMatch(reason);
    expect(() => renderNam(m, new Float32Array(10))).toThrow(NamUnsupportedError);
  });

  it('refuses a post-stack head, extra input channels, and containers of other models', () => {
    const withHead = v7Wavenet(a1) as any;
    withHead.config.head = { channels: 2, out_channels: 1, kernel_sizes: [1], activation: { type: 'Tanh' } };
    expect(parseNam(JSON.stringify(container(withHead))).info.reason).toMatch(/post-stack head/);
    const stereo = v7Wavenet(a1) as any;
    stereo.config.in_channels = 2;
    expect(parseNam(JSON.stringify(container(stereo))).info.reason).toMatch(/input channel/);
    const lstm = { version: '0.7.0', architecture: 'LSTM', config: {}, weights: [1], sample_rate: 48000 };
    const info = parseNam(JSON.stringify(container(lstm))).info;
    expect(info.usable).toBe(false);
    expect(info.reason).toMatch(/LSTM/);
  });

  it('only looks at the last submodel: a broken small one is not rendered, but unsorted ones are refused', () => {
    const m = parseNam(JSON.stringify(container(v7Wavenet(a1))));
    expect(m.info.usable).toBe(true);
    const c = container(v7Wavenet(a1)) as any;
    c.config.submodels[1].max_value = 0.25;
    expect(parseNam(JSON.stringify(c)).info.reason).toMatch(/sorted/);
    c.config.submodels[1].max_value = 0.75;
    c.config.submodels.reverse();
    expect(parseNam(JSON.stringify(c)).info.usable).toBe(false);
  });
});

/**
 * Real files from the NAM trainer (tcbtcb, MIT, kept outside the repo): the same capture as an old-layout
 * "-a1" file and as a "-a2" 0.7.0 container. Skipped when the folder is not there.
 */
const TCB = '/tmp/claude-1000/s/326476497597/scratchpad/nam-candidates/tcbtcb/';
const tcb = (n: string) => readFileSync(TCB + n, 'utf8');
describe.skipIf(!existsSync(TCB + 'ird-clean-center-full-bal-a2.nam'))('renderNam: tcbtcb trainer files, -a2 (0.7.0 container) against -a1', () => {
  const names = ['ird-clean-center-full-bal', 'dover-dist-bal', 'superat-od1-bal', 'masmalo-fuzz-bal'];
  const x = guitarish(48000);

  it('reads the -a2 container as WaveNet 16/8 and the -a1 file as a plain standard WaveNet', () => {
    const a2 = parseNam(tcb(`${names[0]}-a2.nam`));
    expect(a2.info).toMatchObject({ usable: true, family: 'A1', sizeName: 'standard', architecture: 'SlimmableContainer', version: '0.7.0' });
    expect(a2.info.reason).toMatch(/A2 container.*WaveNet 16\/8/);
    expect(parseNam(tcb(`${names[0]}-a1.nam`)).info).toMatchObject({ usable: true, family: 'A1', sizeName: 'standard' });
  });

  it('matches an independent double-precision reference built from the container JSON', () => {
    const j = JSON.parse(tcb(`${names[0]}-a2.nam`));
    const last = j.config.submodels[j.config.submodels.length - 1].model;
    const y = renderNam(parseNam(tcb(`${names[0]}-a2.nam`)), x.subarray(0, 4000));
    const err = maxAbsDiff(y, referenceA1(last, x.subarray(0, 4000), fastTanh));
    console.info(`tcbtcb ${names[0]}-a2 (container, 16/8): max abs error vs double-precision reference: ${err}`);
    expect(err).toBeLessThan(1e-5);
  });

  it.each(names)('%s: -a2 and -a1 of the same capture agree in level and spectrum', (name) => {
    const a2 = renderNam(parseNam(tcb(`${name}-a2.nam`)), x);
    const a1 = renderNam(parseNam(tcb(`${name}-a1.nam`)), x);
    let e = 0;
    let p = 0;
    for (let i = 0; i < a1.length; i++) {
      e += (a2[i] - a1[i]) ** 2;
      p += a1[i] ** 2;
    }
    const esr = e / p;
    const ratio = rms(a2) / rms(a1);
    const b2 = octaveBandsDb(a2, 48000);
    const b1 = octaveBandsDb(a1, 48000);
    const bandDiff = Math.max(...b2.map((v, i) => Math.abs(v - b1[i])));
    console.info(`tcbtcb ${name}: ESR(a2 vs a1) ${esr.toFixed(4)}, RMS ratio ${ratio.toFixed(3)}, max octave-band difference ${bandDiff.toFixed(2)} dB`);
    expect(rms(a2)).toBeGreaterThan(1e-3);
    expect(ratio).toBeGreaterThan(0.7);
    expect(ratio).toBeLessThan(1.4);
    expect(bandDiff).toBeLessThan(6);
  });

  it('runs faster than real time (reported, not asserted tightly)', () => {
    const sec = 5;
    const sig = guitarish(48000 * sec);
    const speed = (file: string) => {
      const model = parseNam(tcb(file));
      renderNam(model, sig.subarray(0, 4800));
      const t0 = performance.now();
      renderNam(model, sig);
      return sec / ((performance.now() - t0) / 1000);
    };
    const f2 = speed(`${names[0]}-a2.nam`);
    const f1 = speed(`${names[0]}-a1.nam`);
    console.info(`speed (realtime factor): -a2 container 16/8 ${f2.toFixed(1)}x, -a1 ${f1.toFixed(1)}x`);
    expect(f2).toBeGreaterThan(1);
  });
});
