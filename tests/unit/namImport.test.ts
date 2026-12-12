// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { validateGp200SnapTone } from '@/core/snaptone/container';
import { GUITAR_SAMPLE_PEAK_DB, GUITAR_SAMPLE_SECONDS, UserAudioError, decodeUserAudio, makeGuitarSample } from '@/core/namImport/guitarSample';
import { APPROXIMATION_NOTE, describeNamFile, qualitySentence, type LevelSummary } from '@/core/namImport/pipeline';
import { ImportCancelled, importNam } from '@/core/namImport/client';
import { CEILING, DEFAULT_VOLUME, createAbPlayer, matchGains } from '@/core/namImport/player';
import { FakeAudioContext, FakeAudioParam, FakeBufferSourceNode, FakeGainNode } from '../support/fakeAudio';

vi.setConfig({ testTimeout: 90000 });

const fixture = (n: string): string => {
  // 'nano_a2.nam' is the 3-channel first submodel of the NAM core A2 example as a bare A2 model (fast to render).
  if (n === 'nano_a2.nam') {
    const outer = JSON.parse(readFileSync('tests/fixtures/nam/nam_core_a2.nam', 'utf8'));
    const inner = outer.config.submodels[0].model;
    return JSON.stringify({ ...inner, sample_rate: inner.sample_rate ?? outer.sample_rate });
  }
  return readFileSync(`tests/fixtures/nam/${n}`, 'utf8');
};

describe('describeNamFile', () => {
  it('describes a usable A2 file and says it is an approximation', () => {
    const d = describeNamFile(fixture('nano_a2.nam'));
    expect(d.usable).toBe(true);
    expect(d.reasonIfNot).toBeNull();
    expect(d.name.length).toBeGreaterThan(0);
    expect(d.architecture).toMatch(/A2/);
    expect(d.sampleRate).toBe(48000);
    expect(d.notes).toContain(APPROXIMATION_NOTE);
  });

  it('describes an A1 WaveNet', () => {
    const d = describeNamFile(fixture('wavenet_a1_standard.nam'));
    expect(d.usable).toBe(true);
    expect(d.architecture).toMatch(/WaveNet/);
  });

  it('refuses an unsupported model type with a reason', () => {
    const d = describeNamFile(JSON.stringify({ version: '0.5.0', architecture: 'LSTM', config: {}, weights: [] }));
    expect(d.usable).toBe(false);
    expect(d.reasonIfNot).toMatch(/LSTM|rendered/);
    expect(d.notes.join(' ')).not.toContain('approximation');
  });

  it('refuses text that is not a NAM file, without throwing', () => {
    for (const text of ['', 'not json', '[1,2]', '{"version":"0.5.0"}']) {
      const d = describeNamFile(text);
      expect(d.usable).toBe(false);
      expect(d.reasonIfNot).toBeTruthy();
    }
  });
});

describe('makeGuitarSample', () => {
  it('is 10 s, mono, peaks at -6 dBFS, finite and the same every time', () => {
    const a = makeGuitarSample(48000);
    const b = makeGuitarSample(48000);
    expect(a.length).toBe(48000 * GUITAR_SAMPLE_SECONDS);
    expect(Array.from(a.subarray(1000, 1100))).toEqual(Array.from(b.subarray(1000, 1100)));
    expect(a.every((v) => Number.isFinite(v))).toBe(true);
    const peak = a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(20 * Math.log10(peak)).toBeCloseTo(GUITAR_SAMPLE_PEAK_DB, 1);
  });

  it('has sound in all three sections and works at other rates', () => {
    const a = makeGuitarSample(44100);
    expect(a.length).toBe(441000);
    const rmsOf = (from: number, to: number): number => {
      let s = 0;
      for (let i = from * 44100; i < to * 44100; i++) s += a[i] * a[i];
      return Math.sqrt(s / ((to - from) * 44100));
    };
    for (const [f, t] of [[0.1, 3], [3.5, 6], [6.7, 9.5]]) expect(rmsOf(f, t)).toBeGreaterThan(0.005);
  });
});

describe('decodeUserAudio', () => {
  it('mixes to mono at -6 dBFS and rejects clips over 30 s', async () => {
    const ctx = new FakeAudioContext(1000);
    const ok = new ArrayBuffer(4 * 2000);
    const fakeBuf = ctx.createBuffer(2, 2000, 1000);
    fakeBuf.copyToChannel(new Float32Array(2000).fill(0.2), 0);
    fakeBuf.copyToChannel(new Float32Array(2000).fill(0.4), 1);
    const dec = { decodeAudioData: async () => fakeBuf as unknown as AudioBuffer };
    const out = await decodeUserAudio(ok, dec);
    expect(out.length).toBe(2000);
    expect(20 * Math.log10(Math.max(...out))).toBeCloseTo(-6, 1);
    const long = { decodeAudioData: async () => ctx.createBuffer(1, 31000, 1000) as unknown as AudioBuffer };
    await expect(decodeUserAudio(ok, long)).rejects.toThrow(/30 seconds/);
    const bad = { decodeAudioData: async () => { throw new Error('x'); } };
    await expect(decodeUserAudio(ok, bad)).rejects.toBeInstanceOf(UserAudioError);
    const silent = { decodeAudioData: async () => ctx.createBuffer(1, 100, 1000) as unknown as AudioBuffer };
    await expect(decodeUserAudio(ok, silent)).rejects.toThrow(/silent/);
  });
});

describe('qualitySentence', () => {
  const lv = (verdict: LevelSummary['verdict'], esrDb: number): LevelSummary => ({ name: 'clean', peakDb: -30, esrDb, levelDb: 0.5, verdict });
  it('is honest in good and bad cases and never claims to match the pedal', () => {
    expect(qualitySentence([lv('close', -20)])).toMatch(/close/);
    expect(qualitySentence([lv('very different', 2), lv('very different', 3)])).toMatch(/very different/);
    expect(qualitySentence([lv('close', -20), lv('noticeably different', -5)])).toMatch(/1 of 2 levels/);
    for (const s of [qualitySentence([]), qualitySentence([lv('close', -20)])]) expect(s).toMatch(/our model of the SnapTone/);
  });
});

describe('importNam (main thread)', () => {
  it('converts nano_a2.nam end to end', async () => {
    const stages: string[] = [];
    const r = await importNam(fixture('nano_a2.nam'), undefined, (s) => { if (!stages.includes(s)) stages.push(s); }, { mainThread: true });
    expect(validateGp200SnapTone(r.blob)).toBeNull();
    expect(r.blob.length).toBe(0x1288);
    const { dry, nam, pedal, rate } = r.previews;
    expect(rate).toBe(48000);
    expect(nam.length).toBe(dry.length);
    expect(pedal.length).toBe(dry.length);
    for (const s of [nam, pedal]) expect(s.every((v) => Number.isFinite(v))).toBe(true);
    expect(nam.some((v) => Math.abs(v) > 1e-4)).toBe(true);
    expect(pedal.some((v) => Math.abs(v) > 1e-4)).toBe(true);
    expect(r.quality.levels.map((l) => l.name)).toEqual(['clean', 'crunch', 'loud']);
    expect(r.quality.sentence).toMatch(/our model of the SnapTone/);
    expect(stages).toEqual(['reading', 'rendering the NAM', 'fitting', 'checking', 'preparing the preview']);
  });

  it('rejects an unusable file with its reason, and honours an abort', async () => {
    await expect(importNam('nope', undefined, undefined, { mainThread: true })).rejects.toThrow(/NAM/);
    const ac = new AbortController();
    ac.abort();
    await expect(importNam(fixture('nano_a2.nam'), undefined, undefined, { mainThread: true, signal: ac.signal })).rejects.toBeInstanceOf(ImportCancelled);
  });
});

// ---------------------------------------------------------------- the player

class FakeCompressor {
  threshold = new FakeAudioParam(0);
  knee = new FakeAudioParam(0);
  ratio = new FakeAudioParam(0);
  attack = new FakeAudioParam(0);
  release = new FakeAudioParam(0);
  connect<T>(n: T): T { return n; }
  disconnect(): void {}
}

class PlayerCtx extends FakeAudioContext {
  readonly gains: FakeGainNode[] = [];
  readonly compressors: FakeCompressor[] = [];
  override createGain(): FakeGainNode {
    const g = super.createGain();
    this.gains.push(g);
    return g;
  }
  createDynamicsCompressor(): FakeCompressor {
    const c = new FakeCompressor();
    this.compressors.push(c);
    return c;
  }
}

describe('createAbPlayer', () => {
  const sig = (amp: number): Float32Array => new Float32Array(48000).fill(amp);
  const setup = () => {
    const ctx = new PlayerCtx();
    const p = createAbPlayer(ctx as unknown as Parameters<typeof createAbPlayer>[0]);
    p.setSignals({ dry: sig(0.1), nam: sig(0.2), pedal: sig(0.4) }, 48000);
    return { ctx, p };
  };
  // gains[0] master, gains[1] ceiling, then dry, nam, pedal
  const levels = (ctx: PlayerCtx): number[] => ctx.gains.slice(2, 5).map((g) => g.gain.value);

  it('has a safe default volume, a limiter and a ceiling', () => {
    const { ctx } = setup();
    expect(ctx.gains[0].gain.value).toBe(DEFAULT_VOLUME);
    expect(DEFAULT_VOLUME).toBeLessThanOrEqual(0.5);
    expect(ctx.gains[1].gain.value).toBe(CEILING);
    expect(ctx.compressors[0].ratio.value).toBeGreaterThanOrEqual(12);
  });

  it('switches source without restarting the sources, and loops', () => {
    const { ctx, p } = setup();
    p.play('nam');
    expect(ctx.sources.length).toBe(3);
    ctx.advance(0.5);
    p.play('pedal');
    expect(ctx.sources.length).toBe(3);
    expect(ctx.sources.every((s: FakeBufferSourceNode) => s.loop && s.started !== null && s.stopped === null)).toBe(true);
    expect(p.current).toBe('pedal');
    expect(p.position()).toBeCloseTo(0.5, 5);
    ctx.advance(0.7); // 1.2 s into a 1 s loop
    expect(p.position()).toBeCloseTo(0.2, 5);
  });

  it('matches loudness to the NAM by default and can turn that off', () => {
    const g = matchGains({ dry: sig(0.1), nam: sig(0.2), pedal: sig(0.4) });
    expect(g.nam).toBe(1);
    expect(g.pedal).toBeCloseTo(0.5, 5);
    expect(g.dry).toBeCloseTo(2, 5);
    const { ctx, p } = setup();
    p.play('pedal');
    expect(levels(ctx)).toEqual([0, 0, 0.5]);
    p.setLoudnessMatch(false);
    expect(levels(ctx)).toEqual([0, 0, 1]);
  });

  it('stop and dispose silence everything; volume is clamped', () => {
    const { ctx, p } = setup();
    p.play('dry');
    p.setVolume(5);
    expect(p.volume()).toBe(1);
    p.stop();
    expect(p.playing).toBe(false);
    expect(ctx.sources.every((s) => s.stopped !== null && s.disconnected)).toBe(true);
    p.play('nam');
    expect(ctx.sources.length).toBe(6);
    p.dispose();
    expect(p.playing).toBe(false);
  });
});
