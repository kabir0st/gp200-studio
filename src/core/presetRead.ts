import { SysExCodec } from './SysExCodec';

/** A preset read is answered in this many 0x12/0x18 chunks. */
export const PRESET_READ_CHUNKS = 7;

/** Frame bytes that are not nibble payload: 13 of header plus the closing F7. */
const FRAME_OVERHEAD = 14;

/**
 * Collects the chunked reply to one preset read. Feed it every 0x12/0x18 frame;
 * it returns the reply's chunks, in order, once the whole patch for `slot` has
 * arrived, and null until then.
 *
 * Replies carry no request id, so this identifies them instead of trusting
 * arrival order. A reply starts at chunk offset 0 and names its own slot at
 * decoded[6:8]. Without that check, a read sent close behind another can be
 * answered with the previous one's tail, or with the wrong patch entirely.
 */
export function createPresetReadCollector(
  slot: number,
): (frame: Uint8Array) => Uint8Array[] | null {
  let chunks: Uint8Array[] = [];

  return (frame) => {
    // wire[9..10] is the length of the whole message, wire[11..12] this chunk's
    // offset into it, both 7-bit split (see SysExCodec.buildFrame).
    const declared = frame[9] | (frame[10] << 7);
    const offset = frame[11] | (frame[12] << 7);
    const carried = (frame.length - FRAME_OVERHEAD) / 2;
    // A 24-byte message (a save echo, say) shares this frame id. One that is
    // complete in a single frame is never a patch.
    if (offset === 0 && declared <= carried) return null;

    if (offset === 0) chunks = [];
    else if (chunks.length === 0) return null; // the tail of an earlier reply
    chunks.push(new Uint8Array(frame));
    if (chunks.length < PRESET_READ_CHUNKS) return null;

    const complete = chunks;
    chunks = [];
    const decoded = SysExCodec.assembleChunks(complete);
    const repliedSlot = decoded[6] | (decoded[7] << 8);
    return repliedSlot === slot ? complete : null;
  };
}
