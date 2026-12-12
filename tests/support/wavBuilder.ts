/** Builds small WAV files for the IR tests. */
export interface WavSpec {
  rate?: number;
  channels?: number;
  bits?: number;
  float?: boolean;
  /** Interleaved samples in -1..1 (or raw ints when `raw` is set). */
  samples: number[];
  extensible?: boolean;
  tagOverride?: number;
  /** Bytes put between fmt and data as an odd-size chunk. */
  oddChunkBefore?: boolean;
  junkAfter?: boolean;
  dataSize?: number;
  raw?: boolean;
}

export function makeWav(spec: WavSpec): Uint8Array {
  const rate = spec.rate ?? 44100;
  const ch = spec.channels ?? 1;
  const bits = spec.bits ?? 16;
  const bps = bits / 8;
  const data = new Uint8Array(spec.samples.length * bps);
  const dv = new DataView(data.buffer);
  spec.samples.forEach((s, i) => {
    const o = i * bps;
    if (spec.float) {
      if (bits === 32) dv.setFloat32(o, s, true); else dv.setFloat64(o, s, true);
    } else if (bits === 8) {
      data[o] = spec.raw ? s : Math.round(s * 128) + 128;
    } else if (bits === 16) {
      dv.setInt16(o, spec.raw ? s : Math.round(s * 0x8000), true);
    } else if (bits === 24) {
      const v = spec.raw ? s : Math.round(s * 0x800000);
      data[o] = v & 0xFF; data[o + 1] = (v >> 8) & 0xFF; data[o + 2] = (v >> 16) & 0xFF;
    } else {
      dv.setInt32(o, spec.raw ? s : Math.round(s * 0x80000000), true);
    }
  });
  const tag = spec.tagOverride ?? (spec.float ? 3 : 1);
  const fmtSize = spec.extensible ? 40 : 16;
  const fmt = new Uint8Array(fmtSize);
  const fv = new DataView(fmt.buffer);
  fv.setUint16(0, spec.extensible ? 0xFFFE : tag, true);
  fv.setUint16(2, ch, true);
  fv.setUint32(4, rate, true);
  fv.setUint32(8, rate * ch * bps, true);
  fv.setUint16(12, ch * bps, true);
  fv.setUint16(14, bits, true);
  if (spec.extensible) {
    fv.setUint16(16, 22, true);
    fv.setUint16(18, bits, true);
    fv.setUint16(24, tag, true);
  }
  const parts: Uint8Array[] = [];
  const chunk = (id: string, body: Uint8Array, declared = body.length) => {
    const h = new Uint8Array(8);
    h.set([...id].map((c) => c.charCodeAt(0)));
    new DataView(h.buffer).setUint32(4, declared, true);
    parts.push(h, body);
    if (body.length & 1) parts.push(new Uint8Array(1));
  };
  chunk('fmt ', fmt);
  if (spec.oddChunkBefore) chunk('LIST', new Uint8Array([1, 2, 3]));
  chunk('data', data, spec.dataSize);
  if (spec.junkAfter) chunk('junk', new Uint8Array([9, 9, 9, 9]));
  const body = parts.reduce((n, p) => n + p.length, 4);
  const out = new Uint8Array(12 + body - 4);
  out.set([82, 73, 70, 70]);
  new DataView(out.buffer).setUint32(4, body, true);
  out.set([87, 65, 86, 69], 8);
  let pos = 12;
  for (const p of parts) { out.set(p, pos); pos += p.length; }
  return out;
}
