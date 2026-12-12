/**
 * A small WAV reader for the IR loader. Chunk walking follows VLTN-Tone-Studio
 * userir/convert.ts, GPL-3.0.
 *
 * Reads PCM 8/16/24/32 bit and float 32/64 bit, any channel count, any rate,
 * plain or WAVE_FORMAT_EXTENSIBLE. Everything else throws a WavError whose
 * message is written to be shown to a player as it is.
 */

export interface DecodedWav {
  rate: number;
  /** One array per channel, samples in -1..1. */
  channels: Float32Array[];
  bits: number;
  format: 'pcm' | 'float';
  frames: number;
}

export class WavError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WavError';
  }
}

export const WAV_MAX_BYTES = 50 * 1024 * 1024;
export const WAV_MAX_SECONDS = 60;

const TAG_PCM = 1;
const TAG_FLOAT = 3;
const TAG_EXTENSIBLE = 0xFFFE;

const FORMAT_NAMES: Record<number, string> = {
  2: 'ADPCM',
  6: 'A-law',
  7: 'mu-law',
  0x11: 'IMA ADPCM',
  0x55: 'MP3',
  0x50: 'MP2',
  0x161: 'Windows Media Audio',
  0x2000: 'AC-3',
};

function tag4(b: Uint8Array, off: number): string {
  return String.fromCharCode(b[off], b[off + 1], b[off + 2], b[off + 3]);
}

function otherFormat(b: Uint8Array): string | null {
  const t = tag4(b, 0);
  if (t.startsWith('ID3') || (b[0] === 0xFF && (b[1] & 0xE0) === 0xE0)) return 'an MP3 file';
  if (t === 'OggS') return 'an Ogg file';
  if (t === 'fLaC') return 'a FLAC file';
  if (t === 'RF64') return 'an RF64 file (a very large WAV variant)';
  if (t === 'caf ' || t === 'caff') return 'a CAF file';
  if (t === 'FORM') return 'an AIFF file';
  return null;
}

export function decodeWav(bytes: Uint8Array): DecodedWav {
  if (bytes.length > WAV_MAX_BYTES) {
    throw new WavError('This file is bigger than 50 MB, which is far too long to be an IR. An IR is a fraction of a second.');
  }
  if (bytes.length < 12 || tag4(bytes, 0) !== 'RIFF' || tag4(bytes, 8) !== 'WAVE') {
    const other = bytes.length >= 4 ? otherFormat(bytes) : null;
    if (other) throw new WavError(`This looks like ${other}, not a WAV. Re-export it as a WAV file.`);
    throw new WavError('This is not a WAV file. Pick a .wav file.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let fmtAt = -1;
  let fmtSize = 0;
  let dataAt = -1;
  let dataSize = 0;
  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const id = tag4(bytes, pos);
    const size = view.getUint32(pos + 4, true);
    const body = pos + 8;
    if (id === 'fmt ' && fmtAt < 0) {
      fmtAt = body;
      fmtSize = Math.min(size, bytes.length - body);
    } else if (id === 'data') {
      dataAt = body;
      // Streaming writers leave 0 or 0xFFFFFFFF here: take what the file holds.
      const left = bytes.length - body;
      dataSize = size === 0 || size > left ? left : size;
      break;
    }
    pos = body + size + (size & 1);
  }

  if (fmtAt < 0) throw new WavError('This WAV file has no format information (no "fmt" chunk), so it cannot be read.');
  if (dataAt < 0) throw new WavError('This WAV file has no audio in it (no "data" chunk).');
  if (fmtSize < 16) throw new WavError('This WAV file has a damaged format section and cannot be read.');

  let tag = view.getUint16(fmtAt, true);
  const channelCount = view.getUint16(fmtAt + 2, true);
  const rate = view.getUint32(fmtAt + 4, true);
  const bits = view.getUint16(fmtAt + 14, true);
  if (tag === TAG_EXTENSIBLE) {
    if (fmtSize < 40) throw new WavError('This WAV file has a damaged extended format section and cannot be read.');
    tag = view.getUint16(fmtAt + 24, true);
  }

  if (tag !== TAG_PCM && tag !== TAG_FLOAT) {
    const name = FORMAT_NAMES[tag];
    throw new WavError(
      `This WAV is compressed${name ? ` (${name}, ` : ' ('}format tag ${tag}). Re-export it as plain PCM or float WAV.`,
    );
  }
  const format: 'pcm' | 'float' = tag === TAG_FLOAT ? 'float' : 'pcm';
  const okBits = format === 'float' ? [32, 64] : [8, 16, 24, 32];
  if (!okBits.includes(bits)) {
    throw new WavError(
      `${bits}-bit ${format === 'float' ? 'float' : 'PCM'} WAV files are not supported. Re-export it as 16-bit, 24-bit or 32-bit float WAV.`,
    );
  }
  if (channelCount < 1) throw new WavError('This WAV file says it has no channels, so it cannot be read.');
  if (rate < 1) throw new WavError('This WAV file has an invalid sample rate and cannot be read.');

  const bytesPer = bits / 8;
  const frames = Math.floor(dataSize / (bytesPer * channelCount));
  if (frames < 1) throw new WavError('This WAV file holds no audio samples.');
  if (frames / rate > WAV_MAX_SECONDS) {
    throw new WavError('This file is longer than 60 seconds, which is too long to be an IR. An IR is a fraction of a second.');
  }

  const channels: Float32Array[] = [];
  for (let c = 0; c < channelCount; c++) channels.push(new Float32Array(frames));
  const step = bytesPer * channelCount;
  for (let c = 0; c < channelCount; c++) {
    const out = channels[c];
    let p = dataAt + c * bytesPer;
    for (let i = 0; i < frames; i++, p += step) {
      let v: number;
      if (format === 'float') {
        v = bits === 32 ? view.getFloat32(p, true) : view.getFloat64(p, true);
        if (!Number.isFinite(v)) v = 0;
      } else if (bits === 8) {
        v = (bytes[p] - 128) / 128;
      } else if (bits === 16) {
        v = view.getInt16(p, true) / 0x8000;
      } else if (bits === 24) {
        v = (((bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16)) << 8) >> 8) / 0x800000;
      } else {
        v = view.getInt32(p, true) / 0x80000000;
      }
      out[i] = v;
    }
  }
  return { rate, channels, bits, format, frames };
}
