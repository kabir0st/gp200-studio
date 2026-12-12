import { describe, it, expect } from 'vitest';
import { decodeWav, WavError } from '@/core/wavDecode';
import { makeWav } from '../support/wavBuilder';

const ramp = [0, 0.25, -0.5, 0.5];

function errorOf(bytes: Uint8Array): string {
  try {
    decodeWav(bytes);
  } catch (e) {
    expect(e).toBeInstanceOf(WavError);
    return (e as Error).message;
  }
  throw new Error('expected a WavError');
}

describe('decodeWav', () => {
  it('reads 16-bit PCM', () => {
    const w = decodeWav(makeWav({ bits: 16, samples: ramp }));
    expect(w.rate).toBe(44100);
    expect(w.bits).toBe(16);
    expect(w.format).toBe('pcm');
    expect(w.frames).toBe(4);
    expect(Array.from(w.channels[0])).toEqual(ramp);
  });

  it('reads 8-bit unsigned PCM', () => {
    const w = decodeWav(makeWav({ bits: 8, samples: [0, 0.5, -0.5, -1] }));
    expect(Array.from(w.channels[0])).toEqual([0, 0.5, -0.5, -1]);
  });

  it('reads 24-bit and 32-bit PCM', () => {
    expect(Array.from(decodeWav(makeWav({ bits: 24, samples: ramp })).channels[0])).toEqual(ramp);
    expect(Array.from(decodeWav(makeWav({ bits: 32, samples: ramp })).channels[0])).toEqual(ramp);
  });

  it('reads float 32 and 64', () => {
    const a = decodeWav(makeWav({ bits: 32, float: true, samples: ramp }));
    expect(a.format).toBe('float');
    expect(Array.from(a.channels[0])).toEqual(ramp);
    const b = decodeWav(makeWav({ bits: 64, float: true, samples: [0.1, 1.5] }));
    expect(b.bits).toBe(64);
    expect(b.channels[0][1]).toBe(1.5);
  });

  it('reads WAVE_FORMAT_EXTENSIBLE', () => {
    const w = decodeWav(makeWav({ bits: 24, extensible: true, samples: ramp }));
    expect(w.format).toBe('pcm');
    expect(Array.from(w.channels[0])).toEqual(ramp);
    const f = decodeWav(makeWav({ bits: 32, float: true, extensible: true, samples: ramp }));
    expect(f.format).toBe('float');
  });

  it('skips an odd-size chunk (with its pad byte) before data, and junk after', () => {
    const w = decodeWav(makeWav({ samples: ramp, oddChunkBefore: true, junkAfter: true }));
    expect(Array.from(w.channels[0])).toEqual(ramp);
  });

  it('takes what the file holds when the data size is 0 or 0xFFFFFFFF', () => {
    expect(decodeWav(makeWav({ samples: ramp, dataSize: 0xFFFFFFFF })).frames).toBe(4);
    expect(decodeWav(makeWav({ samples: ramp, dataSize: 0 })).frames).toBe(4);
  });

  it('deinterleaves stereo', () => {
    const w = decodeWav(makeWav({ channels: 2, samples: [0.5, -0.5, 0.25, -0.25] }));
    expect(w.channels).toHaveLength(2);
    expect(Array.from(w.channels[0])).toEqual([0.5, 0.25]);
    expect(Array.from(w.channels[1])).toEqual([-0.5, -0.25]);
  });

  it('replaces NaN and Infinity with 0', () => {
    const w = decodeWav(makeWav({ bits: 32, float: true, samples: [NaN, Infinity, -Infinity, 0.5] }));
    expect(Array.from(w.channels[0])).toEqual([0, 0, 0, 0.5]);
  });

  it('keeps an unusual sample rate', () => {
    expect(decodeWav(makeWav({ rate: 11025, samples: ramp })).rate).toBe(11025);
  });

  describe('errors', () => {
    it('says what other formats look like', () => {
      const id3 = new Uint8Array(20); id3.set([0x49, 0x44, 0x33]);
      expect(errorOf(id3)).toContain('MP3');
      expect(errorOf(new Uint8Array([0x4F, 0x67, 0x67, 0x53, 0, 0, 0, 0, 0, 0, 0, 0]))).toContain('Ogg');
      expect(errorOf(new Uint8Array([0x66, 0x4C, 0x61, 0x43, 0, 0, 0, 0, 0, 0, 0, 0]))).toContain('FLAC');
      expect(errorOf(new Uint8Array([0x52, 0x46, 0x36, 0x34, 0, 0, 0, 0, 0, 0, 0, 0]))).toContain('RF64');
      expect(errorOf(new Uint8Array([0x63, 0x61, 0x66, 0x66, 0, 0, 0, 0, 0, 0, 0, 0]))).toContain('CAF');
    });

    it('rejects anything else that is not a WAV, and tiny files', () => {
      expect(errorOf(new Uint8Array([1, 2, 3]))).toContain('not a WAV');
      expect(errorOf(new Uint8Array(40))).toContain('not a WAV');
    });

    it('needs a fmt chunk and a data chunk', () => {
      const good = makeWav({ samples: ramp });
      // Rename "fmt " to "fmt2" and "data" to "dat2".
      const noFmt = good.slice(); noFmt[15] = 0x32;
      expect(errorOf(noFmt)).toContain('fmt');
      const noData = good.slice(); noData[39] = 0x32;
      expect(errorOf(noData)).toContain('data');
    });

    it('names compressed formats', () => {
      const m = errorOf(makeWav({ tagOverride: 0x55, samples: ramp }));
      expect(m).toContain('MP3');
      expect(m).toContain(String(0x55));
      expect(m).toContain('re-export it as plain PCM or float WAV'.replace('re', 'Re'));
      expect(errorOf(makeWav({ tagOverride: 2, samples: ramp }))).toContain('ADPCM');
      expect(errorOf(makeWav({ tagOverride: 6, samples: ramp }))).toContain('A-law');
      expect(errorOf(makeWav({ tagOverride: 7, samples: ramp }))).toContain('mu-law');
      expect(errorOf(makeWav({ tagOverride: 0x1234, samples: ramp }))).toContain('4660');
    });

    it('rejects odd bit depths', () => {
      const w = makeWav({ samples: ramp });
      w[34] = 12; // 12 bits
      expect(errorOf(w)).toContain('12-bit');
      const f = makeWav({ bits: 32, float: true, samples: ramp });
      f[34] = 16; // 16-bit float
      expect(errorOf(f)).toContain('16-bit float');
    });

    it('rejects a file with no samples', () => {
      expect(errorOf(makeWav({ samples: [] }))).toContain('no audio samples');
    });

    it('rejects a damaged extensible header', () => {
      const w = makeWav({ samples: ramp, extensible: true });
      w[16] = 16; // fmt size 16 but tag extensible
      expect(errorOf(w)).toContain('damaged');
    });

    it('rejects files over 60 seconds', () => {
      const w = makeWav({ rate: 100, samples: new Array(6100).fill(0) });
      expect(errorOf(w)).toContain('too long to be an IR');
    });

    it('rejects files over 50 MB', () => {
      expect(errorOf(new Uint8Array(50 * 1024 * 1024 + 1))).toContain('too long to be an IR');
    });
  });
});
