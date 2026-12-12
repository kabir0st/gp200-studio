import { describe, it, expect } from 'vitest';
import { SysExCodec } from '@/core/SysExCodec';
import { decodeWav, type DecodedWav } from '@/core/wavDecode';
import {
  DEFAULT_IR_OPTIONS, USER_IR_SAMPLES, buildIrNameQuery, buildUserIrFrames, buildUserIrMessage,
  describeIrPlan, irMagnitudeResponse, irNameFromFileName, irRenderForListening, irWaveformPeaks,
  parseIrNameReply, parseIrResult, prepareUserIr, sanitizeIrName, IR_MAX_PEAK,
} from '@/core/userIr';
import { makeWav } from '../support/wavBuilder';

function wavOf(channels: number[][], rate = 44100): DecodedWav {
  return {
    rate, bits: 24, format: 'pcm', frames: channels[0].length,
    channels: channels.map((c) => Float32Array.from(c)),
  };
}

describe('prepareUserIr: make it louder', () => {
  const quiet = () => wavOf([[0.1, -0.05, 0.02, ...new Array(100).fill(0.01)]]);

  it('changes nothing unless it is chosen, but reports the headroom and calls a quiet IR quiet', () => {
    const p = prepareUserIr(quiet(), DEFAULT_IR_OPTIONS);
    expect(p.gainDb).toBe(0);
    expect(p.samples[0]).toBe(Math.round(0.1 * 0x800000));
    expect(p.peak).toBeCloseTo(0.1, 6);
    expect(p.sourcePeak).toBeCloseTo(0.1, 6);
    expect(p.headroomDb).toBeCloseTo(20 * Math.log10(IR_MAX_PEAK / 0.1), 6);
    expect(p.quiet).toBe(true);
    expect(describeIrPlan(p).join(' ')).not.toContain('louder');
  });

  it('raises the highest peak to just under full scale and reports the dB it added', () => {
    const base = prepareUserIr(quiet(), DEFAULT_IR_OPTIONS);
    const p = prepareUserIr(quiet(), { ...DEFAULT_IR_OPTIONS, makeLouder: true });
    expect(p.samples[0]).toBe(0x7FFFFF);
    expect(Math.max(...p.samples.map(Math.abs))).toBe(0x7FFFFF);
    expect(p.clipped).toBe(false);
    expect(p.gainDb).toBeCloseTo(p.headroomDb, 9);
    expect(p.gainDb).toBeCloseTo(20.0, 0);
    // the shape is the same: every sample scaled by the same factor
    const k = p.samples[0] / base.samples[0];
    expect(p.samples[1] / base.samples[1]).toBeCloseTo(k, 4);
    expect(describeIrPlan(p).join(' ')).toContain(`Made louder by ${p.gainDb.toFixed(1)} dB`);
  });

  it('fits a negative peak too, and never overflows 24 bits', () => {
    const p = prepareUserIr(wavOf([[0.01, -0.3, 0.2]]), { ...DEFAULT_IR_OPTIONS, makeLouder: true });
    expect(p.samples[1]).toBe(-0x7FFFFF);
    expect(p.clipped).toBe(false);
    for (const v of p.samples) expect(v >= -0x800000 && v <= 0x7FFFFF).toBe(true);
  });

  it('never lowers an IR that is already full scale or clipping, and leaves silence alone', () => {
    const loud = prepareUserIr(wavOf([[1.5, -2, 0.5]]), { ...DEFAULT_IR_OPTIONS, makeLouder: true });
    expect(loud.gainDb).toBe(0);
    expect(loud.headroomDb).toBe(0);
    expect(loud.quiet).toBe(false);
    expect(loud.samples[0]).toBe(0x7FFFFF);
    const full = prepareUserIr(wavOf([[IR_MAX_PEAK, 0.5]]), { ...DEFAULT_IR_OPTIONS, makeLouder: true });
    expect(full.gainDb).toBe(0);
    const silent = prepareUserIr(wavOf([[0, 0, 0]]), { ...DEFAULT_IR_OPTIONS, makeLouder: true });
    expect(silent.gainDb).toBe(0);
    expect(silent.silent).toBe(true);
    expect(silent.quiet).toBe(false);
  });

  it('measures the peak after the fade and resample, and an IR at 0.5 is not called quiet', () => {
    expect(prepareUserIr(wavOf([[0.5, 0.1]]), DEFAULT_IR_OPTIONS).quiet).toBe(false);
    const p = prepareUserIr(wavOf([[0.5, 0.1]]), { ...DEFAULT_IR_OPTIONS, makeLouder: true });
    expect(p.gainDb).toBeCloseTo(6.02, 1);
  });
});

describe('prepareUserIr', () => {
  it('round-trips a 24-bit 44.1 kHz file exactly', () => {
    const ints = [0, 1, -1, 0x7FFFFF, -0x800000, 123456, -654321, 0x400000];
    const wav = decodeWav(makeWav({ bits: 24, raw: true, samples: ints }));
    const p = prepareUserIr(wav, DEFAULT_IR_OPTIONS);
    expect(Array.from(p.samples.slice(0, ints.length))).toEqual(ints);
    expect(p.samples).toHaveLength(USER_IR_SAMPLES);
    expect(p.clipped).toBe(false);
    expect(p.resampled).toBe(false);
  });

  it('pads a short file with silence', () => {
    const p = prepareUserIr(wavOf([[0.5, 0.25]]), DEFAULT_IR_OPTIONS);
    expect(p.padded).toBe(true);
    expect(p.truncated).toBe(false);
    expect(p.keptSamples).toBe(2);
    expect(p.samples[2]).toBe(0);
    expect(p.samples[1023]).toBe(0);
    expect(p.faded).toBe(false);
  });

  it('truncates a long file with a fade, and without one when asked', () => {
    const ones = new Array(2000).fill(0.5);
    const p = prepareUserIr(wavOf([ones]), DEFAULT_IR_OPTIONS);
    expect(p.truncated).toBe(true);
    expect(p.faded).toBe(true);
    expect(p.keptSamples).toBe(1024);
    expect(p.padded).toBe(false);
    expect(p.droppedMs).toBeCloseTo((976 / 44100) * 1000, 6);
    expect(p.samples[895]).toBe(0x400000);
    expect(p.samples[1023]).toBe(0);
    expect(p.samples[960]).toBeLessThan(0x400000);
    const raw = prepareUserIr(wavOf([ones]), { ...DEFAULT_IR_OPTIONS, fadeOnTruncate: false });
    expect(raw.faded).toBe(false);
    expect(raw.samples[1023]).toBe(0x400000);
  });

  it('does not fade a file that fits', () => {
    const p = prepareUserIr(wavOf([new Array(1024).fill(0.5)]), DEFAULT_IR_OPTIONS);
    expect(p.truncated).toBe(false);
    expect(p.faded).toBe(false);
    expect(p.samples[1023]).toBe(0x400000);
  });

  it('resamples 48 kHz', () => {
    const n = 4800;
    const sig = Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 1000 * i) / 48000));
    const p = prepareUserIr(wavOf([sig], 48000), DEFAULT_IR_OPTIONS);
    expect(p.resampled).toBe(true);
    expect(p.truncated).toBe(true);
    expect(p.sourceRate).toBe(48000);
    expect(p.sourceMs).toBeCloseTo(100, 6);
    expect(p.droppedMs).toBeCloseTo(((4410 - 1024) / 44100) * 1000, 3);
    expect(p.samples[100]).toBeGreaterThan(0);
  });

  it('picks channels', () => {
    const wav = wavOf([[0.5, 0], [-0.25, 0.5]]);
    expect(prepareUserIr(wav, DEFAULT_IR_OPTIONS).samples[0]).toBe(0x400000);
    const r = prepareUserIr(wav, { ...DEFAULT_IR_OPTIONS, channel: 'right' });
    expect(r.channelUsed).toBe('right');
    expect(r.samples[0]).toBe(-0x200000);
    const m = prepareUserIr(wav, { ...DEFAULT_IR_OPTIONS, channel: 'mix' });
    expect(m.channelUsed).toBe('mix');
    expect(m.samples[0]).toBe(0x100000);
    expect(m.samples[1]).toBe(0x200000);
    expect(m.channelCount).toBe(2);
  });

  it('falls back to the only channel for right on a mono file', () => {
    const p = prepareUserIr(wavOf([[0.5]]), { ...DEFAULT_IR_OPTIONS, channel: 'right' });
    expect(p.samples[0]).toBe(0x400000);
    expect(p.channelUsed).toBe('left');
  });

  it('trims leading silence only when asked', () => {
    const sig = [0, 0, 0.0001, 0, 0.5, 0.25];
    const off = prepareUserIr(wavOf([sig]), DEFAULT_IR_OPTIONS);
    expect(off.trimmedSamples).toBe(0);
    expect(off.samples[4]).toBe(0x400000);
    const on = prepareUserIr(wavOf([sig]), { ...DEFAULT_IR_OPTIONS, trimStart: true });
    expect(on.trimmedSamples).toBe(4);
    expect(on.samples[0]).toBe(0x400000);
    expect(on.samples[1]).toBe(0x200000);
    expect(on.keptSamples).toBe(2);
  });

  it('flags a silent file and has nothing to trim', () => {
    const p = prepareUserIr(wavOf([[0, 0, 0]]), { ...DEFAULT_IR_OPTIONS, trimStart: true });
    expect(p.silent).toBe(true);
    expect(p.trimmedSamples).toBe(0);
    expect(describeIrPlan(p).join(' ')).toContain('silent');
  });

  it('clamps peaks and says so', () => {
    const p = prepareUserIr(wavOf([[1.5, -2, 0.5]]), DEFAULT_IR_OPTIONS);
    expect(p.clipped).toBe(true);
    expect(p.peak).toBeCloseTo(2, 6);
    expect(p.samples[0]).toBe(0x7FFFFF);
    expect(p.samples[1]).toBe(-0x800000);
    expect(describeIrPlan(p).join(' ')).toContain('clipped');
  });

  it('describes the plan in plain English', () => {
    const p = prepareUserIr(wavOf([new Array(4800).fill(0.1), new Array(4800).fill(0.1)], 48000), DEFAULT_IR_OPTIONS);
    const text = describeIrPlan(p).join('\n');
    expect(text).toContain('Resampled from 48000 Hz to 44100 Hz.');
    expect(text).toContain('Used the left channel of 2.');
    expect(text).toContain('cut off');
    expect(text).toContain('fade-out');
    const short = describeIrPlan(prepareUserIr(wavOf([[0.5]]), DEFAULT_IR_OPTIONS)).join('\n');
    expect(short).toContain('Shorter than the 23.2 ms slot: the rest is silence.');
  });
});

describe('names', () => {
  it('sanitizes to printable ASCII, 15 chars', () => {
    expect(sanitizeIrName('  Café   Müller  ')).toBe('Cafe Muller');
    expect(sanitizeIrName('日本語')).toBe('');
    expect(sanitizeIrName('a\tb\u0000c')).toBe('abc');
    expect(sanitizeIrName('abcdefghijklmnopqrstuvwxyz')).toHaveLength(15);
    expect(sanitizeIrName('abcdefghijkl  mnop')).toBe('abcdefghijkl mn');
  });

  it('derives a name from a file name', () => {
    expect(irNameFromFileName('C:\\irs\\My_Big-Cab__v2.wav')).toBe('My Big Cab v2');
    expect(irNameFromFileName('/home/x/Cab.final.WAV')).toBe('Cab.final');
    expect(irNameFromFileName('日本語.wav')).toBe('My IR');
    expect(irNameFromFileName('')).toBe('My IR');
  });
});

describe('records', () => {
  const samples = new Int32Array(USER_IR_SAMPLES);
  samples[0] = 5;
  samples[1] = -1;
  samples[1023] = -0x800000;

  it('lays the 0x100A record out byte for byte', () => {
    const m = buildUserIrMessage(7, 'Test Cab', samples);
    expect(m).toHaveLength(4124);
    const dv = new DataView(m.buffer);
    expect(dv.getUint16(0, true)).toBe(0x100A);
    expect(dv.getUint16(2, true)).toBe(4120);
    expect(dv.getUint16(4, true)).toBe(7);
    expect(dv.getUint16(6, true)).toBe(0);
    const pcm = m.subarray(28);
    expect(pcm).toHaveLength(4096);
    const sum = pcm.reduce((a, b) => a + b, 0);
    expect(dv.getUint32(8, true)).toBe(sum >>> 0);
    expect(sum).toBe(5 + 4 * 0xFF + 0x80 + 0xFF);
    expect(new TextDecoder().decode(m.subarray(12, 20))).toBe('Test Cab');
    expect(Array.from(m.subarray(20, 28))).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(dv.getInt32(28, true)).toBe(5);
    expect(dv.getInt32(32, true)).toBe(-1);
    expect(Array.from(m.subarray(32, 36))).toEqual([0xFF, 0xFF, 0xFF, 0xFF]);
    expect(dv.getInt32(28 + 4 * 1023, true)).toBe(-0x800000);
  });

  it('sanitizes the name in the record and keeps the NUL', () => {
    const m = buildUserIrMessage(0, 'A very long name indeed', samples);
    expect(new TextDecoder().decode(m.subarray(12, 27))).toBe('A very long nam');
    expect(m[27]).toBe(0);
  });

  it('rejects bad input', () => {
    expect(() => buildUserIrMessage(20, 'x', samples)).toThrow(RangeError);
    expect(() => buildUserIrMessage(-1, 'x', samples)).toThrow(RangeError);
    expect(() => buildUserIrMessage(0, 'x', new Int32Array(10))).toThrow(RangeError);
    const bad = new Int32Array(USER_IR_SAMPLES); bad[3] = 0x800000;
    expect(() => buildUserIrMessage(0, 'x', bad)).toThrow(RangeError);
    const frac = new Float64Array(USER_IR_SAMPLES); frac[3] = 1.5;
    expect(() => buildUserIrMessage(0, 'x', frac as unknown as Int32Array)).toThrow(RangeError);
  });

  it('cuts into frames of at most 256 bytes that reassemble to the message', () => {
    const frames = buildUserIrFrames(3, 'Cab', samples);
    expect(frames).toHaveLength(Math.ceil(4124 / 120));
    for (const f of frames) {
      expect(f.length).toBeLessThanOrEqual(256);
      expect(f[0]).toBe(0xF0);
      expect(f[f.length - 1]).toBe(0xF7);
      expect(f[8]).toBe(0x12);
    }
    expect(frames[0]).toHaveLength(254);
    const back = SysExCodec.assembleChunks(frames);
    expect(Array.from(back)).toEqual(Array.from(buildUserIrMessage(3, 'Cab', samples)));
  });

  it('builds the name query as one frame', () => {
    const q = buildIrNameQuery(5);
    expect(q[8]).toBe(0x11);
    const d = SysExCodec.nibbleDecode(q.subarray(13, q.length - 1));
    expect(Array.from(d)).toEqual([0x09, 0x10, 24, 0, 5, 0, 1, 0, ...new Array(20).fill(0)]);
  });

  it('parses a name reply, from one frame or several', () => {
    const rec = new Uint8Array(4 + 24);
    const dv = new DataView(rec.buffer);
    dv.setUint16(0, 0x1009, true);
    dv.setUint16(2, 24, true);
    dv.setUint16(4, 9, true);
    dv.setUint16(6, 1, true);
    dv.setUint32(8, 0x12345678, true);
    rec.set([...'My Cab'].map((c) => c.charCodeAt(0)), 12);
    const frame = SysExCodec.buildFrame(0x12, rec);
    const want = { slot: 9, flag: 1, sum: 0x12345678, name: 'My Cab' };
    expect(parseIrNameReply(frame)).toEqual(want);
    const split = [SysExCodec.buildFrame(0x12, rec.subarray(0, 10), 0, 28), SysExCodec.buildFrame(0x12, rec.subarray(10), 10, 28)];
    expect(parseIrNameReply(split)).toEqual(want);
    expect(parseIrResult(frame)).toBeNull();
  });

  it('parses an upload result', () => {
    const mk = (status: number) => {
      const rec = new Uint8Array([0x0B, 0x10, 4, 0, 2, 0, status, 0]);
      return SysExCodec.buildFrame(0x12, rec);
    };
    expect(parseIrResult(mk(1))).toEqual({ slot: 2, status: 1, ok: true });
    expect(parseIrResult([mk(0)])).toEqual({ slot: 2, status: 0, ok: false });
    expect(parseIrNameReply(mk(1))).toBeNull();
    expect(parseIrResult([])).toBeNull();
    expect(parseIrResult(new Uint8Array(3))).toBeNull();
    expect(parseIrResult(SysExCodec.buildFrame(0x11, new Uint8Array([0x0B, 0x10, 4, 0, 2, 0, 1, 0])))).toBeNull();
  });
});

describe('display helpers', () => {
  it('gives a frequency response, loudest point at 0 dB', () => {
    const impulse = new Int32Array(USER_IR_SAMPLES);
    impulse[0] = 0x400000;
    const r = irMagnitudeResponse(impulse, 64);
    expect(r.hz).toHaveLength(64);
    expect(r.hz[0]).toBeCloseTo(20, 6);
    expect(r.hz[63]).toBeCloseTo(20000, 3);
    for (const v of r.db) expect(Math.abs(v)).toBeLessThan(0.01);
    const silent = irMagnitudeResponse(new Int32Array(USER_IR_SAMPLES));
    expect(silent.db.every((v) => v === -80)).toBe(true);
    expect(irMagnitudeResponse(impulse).hz).toHaveLength(128);
  });

  it('shows a low-pass as falling response', () => {
    const lp = new Int32Array(USER_IR_SAMPLES);
    for (let i = 0; i < 16; i++) lp[i] = 0x40000;
    const r = irMagnitudeResponse(lp);
    expect(r.db[0]).toBeGreaterThan(-1);
    expect(r.db[127]).toBeLessThan(-20);
  });

  it('gives waveform peaks and a listening render', () => {
    const s = new Int32Array(USER_IR_SAMPLES);
    s[0] = -0x400000;
    s[1023] = 0x7FFFFF;
    const peaks = irWaveformPeaks(s, 128);
    expect(peaks).toHaveLength(128);
    expect(peaks[0]).toBe(0.5);
    expect(peaks[127]).toBeCloseTo(1, 5);
    expect(peaks[50]).toBe(0);
    const f = irRenderForListening(s);
    expect(f).toHaveLength(USER_IR_SAMPLES);
    expect(f[0]).toBe(-0.5);
  });
});
