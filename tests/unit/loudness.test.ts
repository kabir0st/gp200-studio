import { describe, it, expect } from 'vitest';
import {
  kWeightingFilters,
  kWeight,
  measureLoudness,
  flagsFor,
  volumeForDelta,
  dbForVolumes,
  planMatching,
  median,
  CLIP_PEAK_DB,
  type Biquad,
  type LoudnessResult,
  type MatchInput,
} from '@/core/loudness';

function sine(freq: number, peakDb: number, seconds: number, sr: number, phase = 0): Float64Array {
  const n = Math.round(seconds * sr);
  const out = new Float64Array(n);
  const amp = Math.pow(10, peakDb / 20);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin(2 * Math.PI * freq * (i / sr) + phase);
  return out;
}

function concat(...parts: Float64Array[]): Float64Array {
  const out = new Float64Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** |H(e^jw)| in dB of one biquad, evaluated directly from the polynomial. */
function magDb(c: Biquad, freq: number, sr: number): number {
  const w = (2 * Math.PI * freq) / sr;
  const ev = (k0: number, k1: number, k2: number): [number, number] => [
    k0 + k1 * Math.cos(w) + k2 * Math.cos(2 * w),
    -(k1 * Math.sin(w) + k2 * Math.sin(2 * w)),
  ];
  const [nr, ni] = ev(c.b0, c.b1, c.b2);
  const [dr, di] = ev(1, c.a1, c.a2);
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
}

function kDb(sr: number, f: number): number {
  const { shelf, highpass } = kWeightingFilters(sr);
  return magDb(shelf, f, sr) + magDb(highpass, f, sr);
}

describe('kWeightingFilters', () => {
  it('matches the BS.1770 table at 48 kHz', () => {
    const { shelf, highpass } = kWeightingFilters(48000);
    expect(shelf.b0).toBeCloseTo(1.53512485958697, 9);
    expect(shelf.b1).toBeCloseTo(-2.69169618940638, 9);
    expect(shelf.b2).toBeCloseTo(1.19839281085285, 9);
    expect(shelf.a1).toBeCloseTo(-1.69065929318241, 9);
    expect(shelf.a2).toBeCloseTo(0.73248077421585, 9);
    expect(highpass.b0).toBe(1);
    expect(highpass.b1).toBe(-2);
    expect(highpass.b2).toBe(1);
    expect(highpass.a1).toBeCloseTo(-1.99004745483398, 9);
    expect(highpass.a2).toBeCloseTo(0.99007225036621, 9);
  });

  it('has the expected K-weighting response at 48 kHz', () => {
    // Shelf lifts the highs by about 4 dB, RLB high-pass cuts the lows.
    expect(kDb(48000, 1000)).toBeGreaterThan(0.5);
    expect(kDb(48000, 1000)).toBeLessThan(0.9);
    expect(kDb(48000, 10000)).toBeGreaterThan(3.5);
    expect(kDb(48000, 10000)).toBeLessThan(4.2);
    expect(kDb(48000, 20)).toBeLessThan(-8);
  });

  it('gives the same response at 44.1 kHz and 96 kHz as at 48 kHz', () => {
    for (const f of [100, 1000, 10000]) {
      expect(Math.abs(kDb(44100, f) - kDb(48000, f))).toBeLessThan(0.1);
      expect(Math.abs(kDb(96000, f) - kDb(48000, f))).toBeLessThan(0.1);
    }
  });

  it('kWeight filters the samples with those coefficients', () => {
    const x = sine(1000, 0, 1, 48000);
    const y = kWeight(x, 48000);
    let peak = 0;
    for (let i = 24000; i < y.length; i++) peak = Math.max(peak, Math.abs(y[i]!));
    expect(20 * Math.log10(peak)).toBeCloseTo(kDb(48000, 1000), 1);
  });
});

describe('measureLoudness', () => {
  for (const sr of [48000, 44100]) {
    it(`reads -23 LUFS for a -23 dBFS 997 Hz stereo sine at ${sr} Hz`, () => {
      const ch = sine(997, -23, 20, sr);
      const r = measureLoudness([ch, ch], sr);
      expect(r.integrated).toBeCloseTo(-23.0, 1);
      expect(r.momentaryMax).toBeCloseTo(-23.0, 1);
      expect(r.durationSeconds).toBeCloseTo(20, 6);
    });

    it(`reads -26 LUFS for the same sine in mono at ${sr} Hz`, () => {
      const r = measureLoudness([sine(997, -23, 20, sr)], sr);
      expect(r.integrated).toBeCloseTo(-26.0, 1);
    });
  }

  it('gives null for silence', () => {
    const r = measureLoudness([new Float64Array(20 * 48000)], 48000);
    expect(r.integrated).toBeNull();
    expect(r.gatedSeconds).toBe(0);
    expect(r.samplePeakDb).toBe(-Infinity);
    expect(r.truePeakDb).toBe(-Infinity);
  });

  it('ignores content below the absolute gate', () => {
    const sr = 48000;
    // mono -80 LUFS is below -70: everything is gated away.
    const quiet = sine(997, -80, 10, sr); // about -83 LUFS mono
    expect(measureLoudness([quiet], sr).integrated).toBeNull();
    // Adding it to a -23 part does not move the result.
    const loud = sine(997, -20, 10, sr);
    const both = measureLoudness([concat(quiet, loud)], sr).integrated!;
    const only = measureLoudness([loud], sr).integrated!;
    expect(Math.abs(both - only)).toBeLessThan(0.2); // block-edge blending only
  });

  it('applies the relative gate: a -40 LUFS part beside a -20 LUFS part', () => {
    const sr = 48000;
    // Mono sine peak p dBFS reads about p - 3.0 LUFS.
    const quietPart = sine(997, -37, 10, sr); // -40 LUFS
    const loudPart = sine(997, -17, 10, sr); // -20 LUFS
    const r = measureLoudness([concat(quietPart, loudPart)], sr);
    // -40 is more than 10 LU below the abs-gated mean (about -23), so it is dropped.
    const loudOnly = measureLoudness([loudPart], sr).integrated!;
    expect(loudOnly).toBeCloseTo(-20, 1);
    expect(Math.abs(r.integrated! - loudOnly)).toBeLessThan(0.2); // only block-edge blending differs
    // Without a relative gate the answer would be the power mean of both parts.
    const ungated = -0.691 + 10 * Math.log10((Math.pow(10, (-40 + 0.691) / 10) + Math.pow(10, (-20 + 0.691) / 10)) / 2);
    expect(Math.abs(r.integrated! - ungated)).toBeGreaterThan(2);
  });

  it('keeps a part less than 10 LU below the loud part (EBU 3341 style)', () => {
    const sr = 48000;
    const a = sine(997, -36, 10, sr); // -36 LUFS stereo
    const b = sine(997, -23, 60, sr);
    const r = measureLoudness([concat(a, b), concat(a, b)], sr); // stereo: -36 then -23
    expect(Math.abs(r.integrated! + 23)).toBeLessThan(0.2);
    expect(r.gatedSeconds).toBeGreaterThan(55);
  });

  it('returns null integrated and momentary for input shorter than 400 ms', () => {
    const r = measureLoudness([sine(997, -20, 0.3, 48000)], 48000);
    expect(r.integrated).toBeNull();
    expect(r.momentaryMax).toBeNull();
    expect(r.samplePeakDb).toBeCloseTo(-20, 1);
  });

  it('measures a 12 s mono signal in one pass', () => {
    // Correctness only: no assertion on elapsed time, which depends on how busy the machine is.
    const x = sine(997, -6, 12, 48000);
    const r = measureLoudness([x], 48000);
    expect(r.integrated).not.toBeNull();
    expect(r.integrated as number).toBeCloseTo(-9.0, 0);
  });
});

describe('peaks', () => {
  it('reports sample peak of a full-scale and a half-scale sine', () => {
    const sr = 48000;
    // 1000 Hz at 48k: 48 samples per cycle, hits +-1 exactly at quarter cycle.
    expect(measureLoudness([sine(1000, 0, 1, sr, 0)], sr).samplePeakDb).toBeCloseTo(0, 6);
    const half = Float64Array.from(sine(1000, 0, 1, sr), (v) => v * 0.5);
    expect(measureLoudness([half], sr).samplePeakDb).toBeCloseTo(-6.0206, 3);
  });

  it('finds inter-sample peaks with the true-peak meter', () => {
    const sr = 48000;
    // fs/4 with a 45 degree phase: every sample is +-0.7071, real peak is 1.
    const x = sine(sr / 4, 0, 1, sr, Math.PI / 4);
    const r = measureLoudness([x], sr);
    expect(r.samplePeakDb).toBeCloseTo(-3.01, 1);
    expect(r.truePeakDb).toBeGreaterThan(r.samplePeakDb + 2.5);
    expect(r.truePeakDb).toBeGreaterThan(-0.3);
    expect(r.truePeakDb).toBeLessThan(0.2);
  });

  it('never reports a true peak below the sample peak', () => {
    const sr = 44100;
    const r = measureLoudness([sine(997, -10, 2, sr)], sr);
    expect(r.truePeakDb).toBeGreaterThanOrEqual(r.samplePeakDb - 0.01);
  });
});

describe('flagsFor', () => {
  const ok: LoudnessResult = {
    integrated: -23,
    momentaryMax: -20,
    gatedSeconds: 8,
    durationSeconds: 8,
    samplePeakDb: -6,
    truePeakDb: -5.5,
  };
  it('has no flags for a good measurement', () => {
    expect(flagsFor(ok)).toEqual([]);
  });
  it('flags silence', () => {
    expect(flagsFor({ ...ok, integrated: null, gatedSeconds: 0 })).toEqual(['silent', 'too-short']);
  });
  it('flags too quiet', () => {
    expect(flagsFor({ ...ok, integrated: -56 })).toEqual(['too-quiet']);
    expect(flagsFor({ ...ok, integrated: -55 })).toEqual([]);
  });
  it('flags too short', () => {
    expect(flagsFor({ ...ok, gatedSeconds: 2.9 })).toEqual(['too-short']);
  });
  it('flags clipping by sample or true peak', () => {
    expect(flagsFor({ ...ok, samplePeakDb: -0.5 })).toEqual(['clipped']);
    expect(flagsFor({ ...ok, samplePeakDb: -2, truePeakDb: 0.1 })).toEqual(['clipped']);
  });
  it('can have several flags', () => {
    expect(flagsFor({ ...ok, integrated: -60, gatedSeconds: 1, samplePeakDb: 0 })).toEqual([
      'too-quiet',
      'too-short',
      'clipped',
    ]);
  });
});

describe('volume law', () => {
  it('computes dB between volumes', () => {
    expect(dbForVolumes(50, 100)).toBeCloseTo(6.0206, 3);
    expect(dbForVolumes(50, 25)).toBeCloseTo(-6.0206, 3);
    expect(dbForVolumes(40, 40)).toBe(0);
  });

  it('rounds to an integer volume', () => {
    const r = volumeForDelta(50, 3);
    expect(r.volume).toBe(71);
    expect(r.limited).toBeNull();
    expect(r.reachableDb).toBeCloseTo(dbForVolumes(50, 71), 9);
  });

  it('reaches 100 from 50 with +6.02 dB without calling it a limit', () => {
    const r = volumeForDelta(50, 6.02);
    expect(r.volume).toBe(100);
    expect(r.limited).toBeNull();
  });

  it('limits at the maximum', () => {
    const r = volumeForDelta(50, 9);
    expect(r.volume).toBe(100);
    expect(r.limited).toBe('max');
    expect(r.reachableDb).toBeCloseTo(6.02, 2);
  });

  it('limits at the minimum', () => {
    const r = volumeForDelta(10, -34);
    expect(r.volume).toBe(1);
    expect(r.limited).toBe('min');
    expect(r.reachableDb).toBeCloseTo(-20, 5);
  });

  it('cannot scale volume 0', () => {
    expect(volumeForDelta(0, 6)).toEqual({ volume: 0, limited: 'min', reachableDb: 0 });
  });
});

describe('planMatching', () => {
  const mk = (slot: number, volume: number, loudness: number | null, extra: Partial<MatchInput> = {}): MatchInput => ({
    slot,
    name: `P${slot}`,
    volume,
    loudness,
    flags: loudness === null ? ['silent'] : [],
    peakDb: -12,
    ...extra,
  });

  it('matches to the median of three patches', () => {
    const plan = planMatching([mk(0, 50, -26), mk(1, 50, -23), mk(2, 50, -20)], { kind: 'median' });
    expect(plan.target).toBe(-23);
    const [a, b, c] = plan.rows;
    expect(a!.status).toBe('change');
    expect(a!.newVolume).toBe(71);
    expect(a!.predicted).toBeCloseTo(-26 + dbForVolumes(50, 71), 9);
    expect(b!.status).toBe('unchanged');
    expect(b!.newVolume).toBe(50);
    expect(b!.deltaDb).toBe(0);
    expect(c!.status).toBe('change');
    expect(c!.newVolume).toBe(35);
    expect(c!.predicted).toBeCloseTo(-20 + dbForVolumes(50, 35), 9);
    expect(plan.changeCount).toBe(2);
  });

  it('uses a reference patch as the target', () => {
    const plan = planMatching([mk(0, 50, -26), mk(1, 50, -20)], { kind: 'reference', slot: 1 });
    expect(plan.target).toBe(-20);
    expect(plan.rows[1]!.status).toBe('unchanged');
    expect(plan.rows[0]!.newVolume).toBe(100);
  });

  it('has no target when the reference is skipped or missing', () => {
    const plan = planMatching([mk(0, 50, -26), mk(1, 50, null)], { kind: 'reference', slot: 1 });
    expect(plan.target).toBeNull();
    expect(plan.targetNote).toBeTruthy();
    expect(plan.changeCount).toBe(0);
    expect(planMatching([mk(0, 50, -26)], { kind: 'reference', slot: 9 }).target).toBeNull();
  });

  it('accepts a custom target in range and rejects one outside', () => {
    const inputs = [mk(0, 50, -26), mk(1, 50, -20)];
    const ok = planMatching(inputs, { kind: 'custom', lufs: -23 });
    expect(ok.target).toBe(-23);
    expect(ok.changeCount).toBe(2);
    for (const lufs of [-61, -9, NaN]) {
      const bad = planMatching(inputs, { kind: 'custom', lufs });
      expect(bad.target).toBeNull();
      expect(bad.targetNote).toBeTruthy();
      expect(bad.changeCount).toBe(0);
    }
  });

  it('skips silent, too quiet, clipped and volume 0 rows and ignores them for the median', () => {
    const plan = planMatching(
      [
        mk(0, 50, -24),
        mk(1, 50, -22),
        mk(2, 50, null),
        mk(3, 50, -58, { flags: ['too-quiet'] }),
        mk(4, 50, -5, { flags: ['clipped'], peakDb: 0 }),
        mk(5, 0, -30),
      ],
      { kind: 'median' },
    );
    expect(plan.target).toBe(-23);
    expect(plan.rows.slice(2).every((r) => r.status === 'skipped')).toBe(true);
    for (const r of plan.rows.slice(2)) {
      expect(r.newVolume).toBe(r.volume);
      expect(r.notes.length).toBeGreaterThan(0);
      expect(r.predicted).toBeNull();
    }
    expect(plan.changeCount).toBe(2);
  });

  it('needs two usable rows for a median', () => {
    const plan = planMatching([mk(0, 50, -24), mk(1, 50, null)], { kind: 'median' });
    expect(plan.target).toBeNull();
    expect(plan.targetNote).toBeTruthy();
    expect(plan.rows[0]!.status).toBe('unchanged');
  });

  it('still plans too-short rows, with a warning', () => {
    const plan = planMatching(
      [mk(0, 50, -26, { flags: ['too-short'] }), mk(1, 50, -23)],
      { kind: 'custom', lufs: -23 },
    );
    expect(plan.rows[0]!.status).toBe('change');
    expect(plan.rows[0]!.notes.join(' ')).toMatch(/short/i);
  });

  it('explains when the volume limit stops the change', () => {
    const plan = planMatching([mk(0, 50, -30)], { kind: 'custom', lufs: -20 });
    const r = plan.rows[0]!;
    expect(r.status).toBe('change');
    expect(r.newVolume).toBe(100);
    expect(r.limited).toBe('max');
    expect(r.predicted).toBeCloseTo(-30 + 6.0206, 3);
    expect(r.notes.join(' ')).toMatch(/only \+6\.0 dB possible/i);

    const stuck = planMatching([mk(0, 100, -30)], { kind: 'custom', lufs: -20 }).rows[0]!;
    expect(stuck.status).toBe('unchanged');
    expect(stuck.limited).toBe('max');
    expect(stuck.notes.join(' ')).toMatch(/already 100/);
  });

  it('treats a change too small for one volume step as unchanged', () => {
    const plan = planMatching([mk(0, 50, -23.02)], { kind: 'custom', lufs: -23 });
    expect(plan.rows[0]!.status).toBe('unchanged');
    expect(plan.rows[0]!.newVolume).toBe(50);
    expect(plan.changeCount).toBe(0);
  });

  it('warns when the raised peak would clip', () => {
    const plan = planMatching([mk(0, 50, -26, { peakDb: -4 })], { kind: 'custom', lufs: -20 });
    const r = plan.rows[0]!;
    expect(r.predictedPeakDb!).toBeCloseTo(-4 + r.deltaDb, 9);
    expect(r.predictedPeakDb!).toBeGreaterThanOrEqual(CLIP_PEAK_DB);
    expect(r.notes.join(' ')).toMatch(/clip/i);
    const safe = planMatching([mk(0, 50, -26, { peakDb: -20 })], { kind: 'custom', lufs: -20 }).rows[0]!;
    expect(safe.notes.join(' ')).not.toMatch(/clip/i);
  });

  it('keeps predictions consistent with the volume law', () => {
    const plan = planMatching(
      [mk(0, 30, -28), mk(1, 64, -25), mk(2, 80, -21), mk(3, 12, -19)],
      { kind: 'median' },
    );
    for (const r of plan.rows) {
      if (r.status !== 'change') continue;
      expect(r.predicted).toBeCloseTo(r.loudness! + dbForVolumes(r.volume, r.newVolume), 9);
      expect(Math.abs(r.predicted! - plan.target!)).toBeLessThan(1.5);
    }
  });
});

describe('median', () => {
  it('handles odd, even and unsorted input', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([5])).toBe(5);
  });
});
