import { describe, expect, it } from 'vitest';
import { createPresetReadCollector } from '@/core/presetRead';
import { SysExCodec } from '@/core/SysExCodec';

const PRESET_BYTES = 1176;
const DEVICE_CHUNK = 185;

/** A pedal's reply to a read of `slot`: 7 frames, 7-bit length and offsets. */
function reply(slot: number): Uint8Array[] {
  const payload = new Uint8Array(PRESET_BYTES);
  payload.set([0x00, 0x00, 0x04, 0x00, 0x01, 0x00, slot, 0x00]);
  const frames: Uint8Array[] = [];
  for (let off = 0; off < payload.length; off += DEVICE_CHUNK) {
    const frame = SysExCodec.buildFrame(0x12, payload.subarray(off, off + DEVICE_CHUNK), off);
    frame[9] = PRESET_BYTES & 0x7F;
    frame[10] = PRESET_BYTES >> 7;
    frames.push(frame);
  }
  return frames;
}

function feed(collect: ReturnType<typeof createPresetReadCollector>, frames: Uint8Array[]) {
  return frames.map((frame) => collect(frame)).filter((result) => result !== null);
}

describe('createPresetReadCollector', () => {
  it('resolves only once all 7 chunks are in', () => {
    const frames = reply(5);
    const collect = createPresetReadCollector(5);
    expect(feed(collect, frames.slice(0, 6))).toEqual([]);
    expect(collect(frames[6])).toHaveLength(7);
  });

  it('ignores the tail of an earlier reply', () => {
    const collect = createPresetReadCollector(6);
    const [complete, ...rest] = feed(collect, [...reply(5).slice(3), ...reply(6)]);
    expect(rest).toEqual([]);
    expect(SysExCodec.assembleChunks(complete!)[6]).toBe(6);
  });

  it('ignores a whole reply for another slot and waits for its own', () => {
    const collect = createPresetReadCollector(200);
    expect(feed(collect, reply(199))).toEqual([]);
    expect(feed(collect, reply(200))).toHaveLength(1);
  });

  it('is not disturbed by a single-frame message with the same frame id', () => {
    // A save echo is 24 bytes, so it is also 0x12/0x18 at offset 0.
    const frames = reply(5);
    const saveEcho = SysExCodec.buildSaveCommit('Echo', 5);
    const collect = createPresetReadCollector(5);
    expect(feed(collect, [frames[0], frames[1], saveEcho, ...frames.slice(2)])).toHaveLength(1);
  });
});
