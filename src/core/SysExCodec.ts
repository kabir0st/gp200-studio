import type { GP200Preset } from './types';
import { GP200PresetSchema } from './types';
import { CONTROL_RECORDS_DUMP_OFFSET, parseControlRecords } from './controlRecords';
import { PRSTEncoder } from './PRSTEncoder';

/** A stored slot as the pedal sends it: 8 bytes naming the slot, then the
 *  `.prst` content from 0x30 up to the footer. */
const DUMP_LENGTH = 1176;
const DUMP_PREAMBLE_LENGTH = 8;
const FILE_CONTENT_START = 0x30;

/**
 * Typed view of the 0x4E state dump (846 decoded bytes on fw 1.8.0). The dump
 * is a flat TLV table: [u16 type LE][u16 len LE][payload], walked from offset
 * 0. Record types decoded from dumps/connection-and-opening-gp200.pcapng
 * (docs/protocol-capture.md §4):
 *   0x1007 len=72  general block; current slot at payload[4:6] LE
 *   0x1002 len=8   unknown (u16s 61, 110, 53, …)
 *   0x1010 len=4   tuner: payload[0:2] LE = A4 reference Hz (observed 440;
 *                  manual range 430–450) , field mapping unverified on
 *                  hardware, do not build UI on it yet
 *   0x1000 len=6   unknown
 *   0x1004 len=124 global EQ: 31 float32 LE (master enable + 6 filters:
 *                  low cut, 4 bands, high cut , per-field mapping pending a
 *                  hardware diff pass; exposed raw)
 *   0x000a len=20  drum style-group name: u16 index, name ASCII @ payload[4],
 *                  zero-terminated (indexes 1..11 factory genres, 12..19
 *                  "User1".."User8"; trailing bytes are stale device RAM)
 *   0x100e len=40  footswitch table, one record per mode (0 Patch, 1 Stomp,
 *                  2 User): u16 LE mode, 18 bytes kept as read, then 20 action
 *                  codes at payload[20] (see src/core/footswitchTables.ts).
 *                  The active mode is the 0x1007 record's u16 at payload[0x30].
 */
export interface DeviceStateDump {
  /** Currently active preset slot 0..255. */
  slot: number;
  /** Tuner A4 reference in Hz (record 0x1010), when present and plausible. */
  tunerA4Hz?: number;
  /** Raw 31-float global-EQ block (record 0x1004), field mapping pending. */
  globalEqFloats?: number[];
  /** Drum style-group names by dump index (record 0x000a). */
  drumStyleNames?: { index: number; name: string }[];
  /** Every TLV record, raw, for forensics and future decodes. */
  records?: { type: number; data: Uint8Array }[];
}

export const SysExCodec = {
  /**
   * Encode a parameter value into the 2-byte logarithmic "display value" field
   * that lives at decoded[14:16] of a Param Change message (#80).
   *
   * Reverse-engineered from the Valeton knob-sweep capture
   * (gp200-capture-20260412-143552.pcap): the field is a custom log encoding,
   * identical across params for the same value, fit (±1 LSB) by
   *   u16 = round(16367 + 16 * log2(value))
   * with value <= 0 mapping to 0. Returns [lowByte, highByte] (LE) for
   * decoded[14], decoded[15].
   *
   * The device reads THIS field (not the float32 at [20:24]) for the first
   * parameter of a block, which is why hardcoding 0x6F there zeroed param 0.
   */
  encodeDisplayValue(value: number): Uint8Array {
    let u16 = 0;
    if (value > 0) {
      u16 = Math.round(16367 + 16 * Math.log2(value));
      if (u16 < 0) u16 = 0;
      if (u16 > 0xFFFF) u16 = 0xFFFF;
    }
    return new Uint8Array([u16 & 0xFF, (u16 >> 8) & 0xFF]);
  },

  nibbleDecode(data: Uint8Array): Uint8Array {
    const out = new Uint8Array(Math.floor(data.length / 2));
    for (let i = 0; i < out.length; i++) {
      out[i] = ((data[2 * i] & 0x0F) << 4) | (data[2 * i + 1] & 0x0F);
    }
    return out;
  },

  nibbleEncode(data: Uint8Array): Uint8Array {
    const out = new Uint8Array(data.length * 2);
    for (let i = 0; i < data.length; i++) {
      out[2 * i]     = (data[i] >> 4) & 0x0F;
      out[2 * i + 1] = data[i] & 0x0F;
    }
    return out;
  },

  slotToLabel(slot: number): string {
    const bank = Math.floor(slot / 4) + 1;
    const letter = 'ABCD'[slot % 4];
    return `${bank}${letter}`;
  },

  labelToSlot(label: string): number {
    const match = label.match(/^(\d+)([ABCD])$/);
    if (!match) throw new Error(`Invalid slot label: ${label}`);
    const bank = parseInt(match[1], 10);
    const letter = 'ABCD'.indexOf(match[2]);
    return (bank - 1) * 4 + letter;
  },

  buildReadRequest(slot: number): Uint8Array {
    // CMD=0x11, sub=0x10, 46 bytes. Corrected from USB capture 2026-03-19
    // Slot nibble-encoded (high first) at positions [25-26], [37-38], [41-42]
    const sh = (slot >> 4) & 0x0F;
    const sl = slot & 0x0F;
    return new Uint8Array([
      0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32,  // [0-7]   header
      0x11, 0x10,                                        // [8-9]   CMD, sub
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,  // [10-17] padding
      0x04, 0x00, 0x00, 0x00,                            // [18-21] constant
      0x01, 0x00,                                        // [22-23] constant
      0x00,                                              // [24]    padding
      sh, sl,                                            // [25-26] slot nibble
      0x00, 0x00, 0x00,                                  // [27-29] padding
      0x01, 0x00,                                        // [30-31] constant
      0x00, 0x00,                                        // [32-33] padding
      0x04, 0x00, 0x00,                                  // [34-36] constant (3 bytes)
      sh, sl,                                            // [37-38] slot nibble
      0x00, 0x00,                                        // [39-40] padding
      sh, sl,                                            // [41-42] slot nibble
      0x00, 0x00,                                        // [43-44] padding
      0xF7,                                              // [45]    end
    ]);
  },

  parsePresetName(sysexMsg: Uint8Array): string {
    // Extract nibble data from a sub=0x18 chunk (offset must be 0)
    // sysexMsg layout: [F0 header(10B)][slot(1B)][off_lo(1B)][off_hi(1B)][nibble_data...][F7]
    const nibbleData = sysexMsg.slice(13, sysexMsg.length - 1);
    const decoded = this.nibbleDecode(nibbleData);
    // In a full preset, name starts at byte 28 (16 bytes). In the first chunk (offset=0),
    // the nibble data covers decoded bytes 0..184, so name is at decoded[28..43].
    let name = '';
    for (let i = 0; i < 16; i++) {
      const b = decoded[28 + i];
      if (b === 0) break;
      name += String.fromCharCode(b);
    }
    return name;
  },

  /** Shared: assemble sorted chunks → nibble-decoded bytes */
  assembleChunks(chunks: Uint8Array[]): Uint8Array {
    const sorted = [...chunks].sort((a, b) => {
      const offA = a[11] | (a[12] << 8);
      const offB = b[11] | (b[12] << 8);
      return offA - offB;
    });
    const nibbleParts = sorted.map(msg => msg.slice(13, msg.length - 1));
    const totalLen = nibbleParts.reduce((s, p) => s + p.length, 0);
    const allNibbles = new Uint8Array(totalLen);
    let pos = 0;
    for (const part of nibbleParts) {
      allNibbles.set(part, pos);
      pos += part.length;
    }
    return this.nibbleDecode(allNibbles);
  },

  /** Parse preset data from decoded bytes (shared by parseReadChunks and parseStateDump) */
  parsePresetFromDecoded(decoded: Uint8Array, fallbackName?: string): GP200Preset {
    let patchName = '';
    if (decoded.length > 43) {
      for (let i = 0; i < 16; i++) {
        const b = decoded[28 + i];
        if (b === 0) break;
        patchName += String.fromCharCode(b);
      }
    }
    patchName = patchName.trim();
    if (!patchName && fallbackName) patchName = fallbackName;

    // Author at decoded[44:60] (16 bytes, null-terminated)
    let author = '';
    if (decoded.length > 59) {
      for (let i = 0; i < 16; i++) {
        const b = decoded[44 + i];
        if (b === 0) break;
        author += String.fromCharCode(b);
      }
    }

    const rawSend = decoded.length > 106 ? decoded[106] : 4;
    const rawReturn = decoded.length > 107 ? decoded[107] : 4;
    const fxLoopSend = rawSend >= 1 && rawSend <= 11 ? rawSend : 4;
    const fxLoopReturn = rawReturn >= 1 && rawReturn <= 11 ? rawReturn : 4;

    // Per-patch VOL/PAN/TEMPO/STYLE/NOTE. Dump mirrors the file shifted -0x28,
    // so file 0x36/0x38/0x3A/0x3C/0x42/0x64 land at 14/16/18/20/26/60.
    // Defensively clamped like fxLoop above.
    const rawVol = decoded.length > 16 ? decoded[16] : 50;
    const patchVolume = rawVol <= 100 ? rawVol : 50;
    const patchTempo = decoded.length > 15 ? decoded[14] | (decoded[15] << 8) : 120;
    const rawPan = decoded.length > 19 ? decoded[18] | (decoded[19] << 8) : 0;
    const panSigned = rawPan > 0x7FFF ? rawPan - 0x10000 : rawPan;
    const patchPan = panSigned >= -50 && panSigned <= 50 ? panSigned : 0;
    const patchStyle = decoded.length > 21 ? decoded[20] | (decoded[21] << 8) : 0;
    // The byte after it is padding, which now and then holds leftovers.
    const fxLoopMode = decoded.length > 26 && decoded[26] === 1 ? 1 : 0;

    // Note at decoded[60:100] (40 bytes, null-terminated)
    let patchNote = '';
    if (decoded.length > 99) {
      for (let i = 0; i < 40; i++) {
        const b = decoded[60 + i];
        if (b === 0) break;
        patchNote += String.fromCharCode(b);
      }
    }

    const effects: GP200Preset['effects'] = [];
    const view = new DataView(decoded.buffer, decoded.byteOffset, decoded.byteLength);
    for (let b = 0; b < 11; b++) {
      const base = 120 + b * 72;
      if (base + 72 > decoded.length) {
        effects.push({ slotIndex: b, enabled: false, effectId: 0, params: new Array(15).fill(0) });
        continue;
      }
      const slotIndex = decoded[base + 4];
      const enabled = decoded[base + 5] === 1;
      const effectId = view.getUint32(base + 8, true);
      const params: number[] = [];
      for (let p = 0; p < 15; p++) {
        // Param slots the effect doesn't use can hold NaN on the pedal, factory
        // patches included. Zod rejects NaN, so one of them used to fail the
        // whole read (#12). Same substitution PRSTDecoder makes for files.
        const raw = view.getFloat32(base + 12 + p * 4, true);
        params.push(Number.isFinite(raw) ? raw : 0);
      }
      effects.push({ slotIndex, enabled, effectId, params });
    }

    // Re-order by the routing table at decoded[108..118] (mirrors the .prst
    // routing bytes at 0x94..0x9E; the dump payload sits 0x28 before the
    // file layout, consistent with fxSend/fxReturn at 106/107 and blocks at
    // 120). Without this, a device preset with a reordered chain displays in
    // physical order, and saving it back overwrites the user's real routing
    // with identity order. Same defensive recovery as PRSTDecoder: keep valid
    // in-range non-duplicate bytes in order, append whatever's missing.
    if (decoded.length > 118) {
      const routing: number[] = [];
      const seen = new Set<number>();
      for (let i = 0; i < 11; i++) {
        const v = decoded[108 + i];
        if (v < 11 && !seen.has(v)) {
          routing.push(v);
          seen.add(v);
        }
      }
      for (let si = 0; si < 11; si++) {
        if (!seen.has(si)) routing.push(si);
      }
      const byBlock = [...effects];
      effects.length = 0;
      for (const si of routing) effects.push(byBlock[si]);
    }

    // Controller/EXP assignment records. Dump payload mirrors the file
    // layout shifted -0x28 (name 0x44→28, blocks 0xA0→120), so the tail
    // records sit at 0x3B0-0x28 = 0x388. The strict record validation in
    // parseControlRecords makes a wrong offset yield undefined rather than
    // garbage, so attaching is safe even before hardware confirmation.
    const controls = parseControlRecords(decoded, CONTROL_RECORDS_DUMP_OFFSET);

    const preset = GP200PresetSchema.parse({
      version: '1', patchName, author: author || undefined, effects,
      fxLoopSend, fxLoopReturn, fxLoopMode,
      patchVolume, patchPan, patchStyle, patchTempo, checksum: 0,
      patchNote: patchNote || undefined,
      expAssignments: controls?.exp,
      ctrlAssignments: controls?.ctrl,
    });
    // Keep the bytes too when the whole patch is here. Quick Access knobs and
    // send/return levels aren't modeled, and without these a copied, swapped or
    // exported patch would come out with the defaults instead.
    if (controls && decoded.length >= DUMP_LENGTH) {
      const file = new Uint8Array(new PRSTEncoder().encode(preset));
      file.set(decoded.subarray(DUMP_PREAMBLE_LENGTH, DUMP_LENGTH), FILE_CONTENT_START);
      preset.rawSource = file;
    }
    return preset;
  },

  parseReadChunks(chunks: Uint8Array[]): GP200Preset {
    const decoded = this.assembleChunks(chunks);
    return this.parsePresetFromDecoded(decoded);
  },

  /**
   * Assemble the message that writes a whole patch into `slot`, from its encoded
   * `.prst` bytes (PRSTEncoder output or a raw imported file).
   *
   *   [0:16]  two TLV records the file lacks: `{0x0000: 1, slot}` (a stored
   *           slot, not the edit buffer) and `{0x0001: slot, 0}`
   *   [16:]   the file from 0x30 up to its 8-byte footer and checksum
   *   [20], [112]  the file's own two copies of the slot, blanked to 0xFF
   *
   * A 1224-byte file yields a 1184-byte image. Layout from a capture of the
   * official editor (dumps/patch-upload.pcapng). That the slot goes in the two
   * records was established on hardware by donpark2000 (GP-200-Patch-Manager).
   */
  buildUploadImage(fileBytes: Uint8Array, slot: number): Uint8Array {
    const FOOTER_LEN = 8; // C0 04 00 00 00 00 + 2-byte checksum
    const content = fileBytes.subarray(FILE_CONTENT_START, fileBytes.length - FOOTER_LEN);
    const image = new Uint8Array(16 + content.length);
    image.set([
      0x00, 0x00, 0x04, 0x00, 0x01, 0x00, slot, 0x00,
      0x01, 0x00, 0x04, 0x00, slot, 0x00, 0x00, 0x00,
    ]);
    image.set(content, 16);
    image[20] = 0xFF;  // file 0x34
    image[112] = 0xFF; // file 0x90
    return image;
  },

  /**
   * Split an upload image into wire frames. The pedal writes to flash directly. A
   * save must not follow: it would overwrite the slot with the edit buffer.
   *
   * The official editor puts 183 bytes in a frame, which makes it 380 bytes long.
   * Chromium on Linux cuts every SysEx over 256 bytes in two, and then the pedal
   * ignores the upload: the same frames worked when sent around Chromium. With
   * 120 bytes a frame is 254 long. The pedal goes by the offset in each frame, so
   * the size is ours to choose.
   */
  buildUploadChunks(image: Uint8Array): Uint8Array[] {
    const CHUNK_RAW = 120;
    const chunks: Uint8Array[] = [];
    for (let off = 0; off < image.length; off += CHUNK_RAW) {
      chunks.push(this.buildFrame(
        0x12, image.subarray(off, off + CHUNK_RAW), off, image.length,
      ));
    }
    return chunks;
  },

  buildIdentityQuery(): Uint8Array {
    return new Uint8Array([
      0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32,
      0x11, 0x04,
      0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00,
      0xF7,
    ]);
  },

  buildEnterEditorMode(): Uint8Array {
    return new Uint8Array([
      0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32,
      0x11, 0x12,
      0x00, 0x00, 0x00,
      0xF7,
    ]);
  },

  buildStateDumpRequest(): Uint8Array {
    return new Uint8Array([
      0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32,
      0x11, 0x04,
      0x00, 0x00, 0x00, 0x00, 0x06, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00,
      0xF7,
    ]);
  },

  buildVersionCheck(): Uint8Array {
    return new Uint8Array([
      0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32,
      0x11, 0x0A,
      0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x06, 0x00, 0x00,
      0x0D, 0x04, 0x0F, 0x07, 0x08, 0x0B, 0x00, 0x00, 0x0C, 0x0B, 0x04, 0x05,
      0xF7,
    ]);
  },

  buildAssignmentQuery(section: number, page: number, block: number): Uint8Array {
    const SEC0_HDR = [0x00, 0x00, 0x00, 0x00, 0x09, 0x01, 0x00, 0x01, 0x08];
    const SEC1_HDR = [0x00, 0x00, 0x00, 0x01, 0x02, 0x01, 0x00, 0x01, 0x08];
    const header = section === 1 ? SEC1_HDR : SEC0_HDR;
    // REF_DATA: bytes [26-68] from capture (msg #12, section 0/page 0/block 0)
    const REF_DATA = [
      0x01, 0x00, 0x00,
      0x0C, 0x0E, 0x07, 0x03, 0x0B, 0x02, 0x00, 0x00,
      0x07, 0x02, 0x04, 0x0F, 0x06, 0x05, 0x00, 0x09,
      0x00, 0x0C, 0x0F, 0x0E, 0x0D, 0x0A, 0x00, 0x0B,
      0x09, 0x08, 0x07, 0x05, 0x0E, 0x08, 0x00, 0x02,
      0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ];
    return new Uint8Array([
      0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32,
      0x11, 0x1C,
      ...header,
      0x00, 0x00,
      page & 0xFF,
      block & 0x0F,
      0x00, 0x00, 0x00,
      ...REF_DATA,
      0xF7,
    ]);
  },

  parseIdentityResponse(msg: Uint8Array): { deviceType: number; firmwareValues: number[] } {
    // sub=0x08 response: bytes [22] and [26] are NOT firmware version
    // (they show 1.2 regardless of actual FW, likely protocol version).
    // Actual firmware version is not transmitted via SysEx identity.
    // We return deviceType only; firmware compat uses version check (sub=0x0A).
    return {
      deviceType: msg[18],
      firmwareValues: [],
    };
  },

  parseVersionResponse(msg: Uint8Array): { accepted: boolean } {
    // Validate basic SysEx structure: F0 header + CMD=0x12 (device→host) + sub=0x0A
    // The original strict check (bytes 21-32 all zero) rejected FW 1.8.0,
    // so we only verify the message envelope is a valid version response.
    if (msg.length < 34) return { accepted: false };
    if (msg[0] !== 0xF0) return { accepted: false };
    if (msg[8] !== 0x12) return { accepted: false };
    if (msg[9] !== 0x0A) return { accepted: false };
    return { accepted: true };
  },

  parseAssignmentResponse(msg: Uint8Array, section: number, page: number): { section: number; page: number; block: number; name: string; rawData: Uint8Array } {
    const block = msg[22];
    const nibbleData = msg.slice(27, msg.length - 1);
    const decoded = this.nibbleDecode(nibbleData);
    let name = '';
    let nameStart = 0;
    while (nameStart < decoded.length && decoded[nameStart] === 0) nameStart++;
    for (let i = nameStart; i < decoded.length; i++) {
      if (decoded[i] === 0) break;
      name += String.fromCharCode(decoded[i]);
    }
    return { section, page, block, name, rawData: decoded };
  },

  parseStateDump(chunks: Uint8Array[]): DeviceStateDump {
    // State dump uses same nibble-encoded chunk format as read responses.
    // The decoded stream is a TLV table (see DeviceStateDump); the historical
    // slot read at decoded[8:10] is the general record's payload[4:6]
    // (record header 4 bytes + payload offset 4). Verified via captures
    // 084047 (slot 13 = 04-B) and 084156 (slot 0 = 01-A).
    if (chunks.length === 0) return { slot: 0 };
    const decoded = this.assembleChunks(chunks);

    let slot = 0;
    if (decoded.length >= 10) {
      const rawSlot = decoded[8] | (decoded[9] << 8);
      if (rawSlot >= 0 && rawSlot < 256) slot = rawSlot;
    }

    // Defensive TLV walk: any implausible header ends the walk, keeping
    // whatever parsed cleanly before it. Firmware revisions may append or
    // resize records, so nothing below assumes a fixed record order.
    const dump: DeviceStateDump = { slot };
    const records: { type: number; data: Uint8Array }[] = [];
    const drumStyleNames: { index: number; name: string }[] = [];
    let offset = 0;
    while (offset + 4 <= decoded.length) {
      const type = decoded[offset] | (decoded[offset + 1] << 8);
      const len = decoded[offset + 2] | (decoded[offset + 3] << 8);
      if (len === 0 || offset + 4 + len > decoded.length) break;
      const payload = decoded.slice(offset + 4, offset + 4 + len);
      records.push({ type, data: payload });

      if (type === 0x1010 && len >= 2) {
        const hz = payload[0] | (payload[1] << 8);
        if (hz >= 430 && hz <= 450) dump.tunerA4Hz = hz;
      } else if (type === 0x1004 && len % 4 === 0) {
        const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
        const floats: number[] = [];
        for (let i = 0; i + 4 <= len; i += 4) floats.push(view.getFloat32(i, true));
        dump.globalEqFloats = floats;
      } else if (type === 0x000a && len >= 5) {
        const index = payload[0] | (payload[1] << 8);
        let name = '';
        for (let i = 4; i < len; i++) {
          const byte = payload[i];
          if (byte === 0) break;
          if (byte < 0x20 || byte >= 0x7f) { name = ''; break; }
          name += String.fromCharCode(byte);
        }
        if (name) drumStyleNames.push({ index, name });
      }

      offset += 4 + len;
    }
    if (records.length > 0) dump.records = records;
    if (drumStyleNames.length > 0) dump.drumStyleNames = drumStyleNames;
    return dump;
  },

  // ── Real-time editing commands (reverse-engineered 2026-03-19) ──────────

  buildToggleEffect(blockIndex: number, enabled: boolean): Uint8Array {
    // CMD=0x12, sub=0x10, 46 bytes, raw SysEx (not nibble-encoded)
    // Confirmed: captures 100548 (WAH OFF, BOOST OFF, DLY ON, MOD ON) + 101538
    // Block indices: 0=PRE 1=WAH 2=BOOST 3=AMP 4=NR 5=CAB 6=EQ 7=MOD 8=DLY 9=RVB 10=VOL
    return new Uint8Array([
      0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32, // [0-7]   header
      0x12, 0x10,                                        // [8-9]   CMD, sub
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,  // [10-17] padding
      0x04, 0x00, 0x00, 0x00,                            // [18-21] constant
      0x00, 0x00, 0x00,                                  // [22-24] padding
      0x00, 0x00,                                        // [25-26] zeros
      0x00, 0x00,                                        // [27-28] padding
      0x01, 0x05,                                        // [29-30] constant
      0x00, 0x00, 0x00,                                  // [31-33] padding
      0x04, 0x00, 0x00, 0x00,                            // [34-37] constant
      blockIndex & 0x0F,                                 // [38]    block index
      0x00,                                              // [39]    padding
      enabled ? 0x01 : 0x00,                             // [40]    state
      0x09, 0x0C,                                        // [41-42] constant
      0x00, 0x02,                                        // [43-44] constant
      0xF7,                                              // [45]    end
    ]);
  },

  buildEffectChange(blockIndex: number, effectId: number): Uint8Array {
    // CMD=0x12, sub=0x14, 54 bytes, raw SysEx (not nibble-encoded)
    // Confirmed: captures 134828 (COMP→COMP4→AC Boost) + 143107 (AMP→SnapTone)
    // raw[38]=block, raw[45:47]=variant nibble-encoded, raw[52]=module type
    // NOTE: Sub-category byte (bits 16-23, e.g. 0x10 for User IR) encoding position
    // is unknown; only regular effects (sub-category=0x00) are confirmed via captures.
    const moduleType = (effectId >> 24) & 0xFF;
    const variant = effectId & 0xFF;
    return new Uint8Array([
      0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32, // [0-7]   header
      0x12, 0x14,                                        // [8-9]   CMD=SET, sub=EFFECT_CHANGE
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,  // [10-17]
      0x04, 0x00, 0x00, 0x00,                            // [18-21] constant
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,         // [22-28]
      0x01, 0x06,                                        // [29-30] constant
      0x00, 0x00, 0x00,                                  // [31-33]
      0x08,                                              // [34]    constant
      0x00, 0x00, 0x00,                                  // [35-37]
      blockIndex & 0x0F,                                 // [38]    block index
      0x00, 0x00,                                        // [39-40]
      0x07, 0x06, 0x00, 0x02,                            // [41-44] constant
      (variant >> 4) & 0x0F,                             // [45]    variant high nibble
      variant & 0x0F,                                    // [46]    variant low nibble
      0x00, 0x00, 0x00, 0x00, 0x00,                     // [47-51]
      moduleType & 0xFF,                                 // [52]    module type
      0xF7,                                              // [53]    end
    ]);
  },

  buildParamChange(blockIndex: number, paramIndex: number, effectId: number, value: number): Uint8Array {
    // CMD=0x12, sub=0x18, 62 bytes, nibble-encoded 24-byte payload
    // Confirmed: capture 102448 (DLY Ping Pong: Mix/Feedback/Time/Sync/Trail)
    //            capture 102857 (AMP Mess4 LD: Gain/Presence/Volume/Bass/Middle/Treble)
    // ParamIndex matches effectParams.ts definition order
    // effectId: uint32 LE from preset effect block (e.g. 0x0B000004 = DLY Ping Pong)
    const decoded = new Uint8Array(24);
    const view = new DataView(decoded.buffer);
    decoded[2] = 0x04;                          // constant
    decoded[8] = 0x05;                          // msg type: param change
    decoded[10] = 0x0C;                         // constant
    decoded[12] = blockIndex;                   // 0-10
    decoded[13] = paramIndex;                   // 0-14
    // decoded[14:16] = logarithmic display-value field. The device reads this
    // (not the float32 below) for a block's FIRST parameter, so the old constant
    // 0x6F made param 0 of every effect land at 0 (#80). Encode the real value.
    const disp = this.encodeDisplayValue(value);
    decoded[14] = disp[0];
    decoded[15] = disp[1];
    view.setUint32(16, effectId, true);         // effect code LE
    view.setFloat32(20, value, true);           // parameter value

    const nibbles = this.nibbleEncode(decoded);
    const msg = new Uint8Array(62);
    msg.set([0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32, 0x12, 0x18, 0x00, 0x00, 0x00]);
    msg.set(nibbles, 13);
    msg[61] = 0xF7;
    return msg;
  },

  buildPatchSetting(target: number, value: number): Uint8Array {
    // CMD=0x12, sub=0x10, 46 bytes, similar to toggle but different constants
    // Confirmed: capture 140802 (Valeton VOL/PAN/Tempo): bytes[29:31]=0x00,0x06 (not 0x01,0x05 like toggle)
    // target: 0x00=VOL, 0x01=Tempo, 0x06=PAN
    // value: nibble-encoded at raw[41:43], for PAN-left also raw[43:45]=0x0F,0x0F
    const msg = new Uint8Array([
      0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32, // [0-7]   header
      0x12, 0x10,                                        // [8-9]   CMD, sub
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,  // [10-17] padding
      0x04, 0x00, 0x00, 0x00,                            // [18-21] constant
      0x00, 0x00, 0x00,                                  // [22-24] padding
      0x00, 0x00,                                        // [25-26]
      0x00, 0x00,                                        // [27-28]
      0x00, 0x06,                                        // [29-30] patch setting constant (toggle has 0x01,0x05)
      0x00, 0x00, 0x00,                                  // [31-33]
      0x04, 0x00, 0x00, 0x00,                            // [34-37] constant
      target & 0x0F,                                     // [38]    target (VOL/Tempo/PAN)
      0x00,                                              // [39]
      0x00,                                              // [40]    0x00 = patch setting (not toggle)
      (value >> 4) & 0x0F,                               // [41]    value high nibble
      value & 0x0F,                                      // [42]    value low nibble
      0x00, 0x00,                                        // [43-44] 0x00 normally, 0x0F for PAN-left
      0xF7,                                              // [45]    end
    ]);
    // PAN left-of-center: values 128-255, set raw[43:45] = 0x0F, 0x0F
    if (target === 0x06 && value > 127) {
      msg[43] = 0x0F;
      msg[44] = 0x0F;
    }
    // Tempo > 255: high byte in raw[43:45]
    if (target === 0x01 && value > 255) {
      msg[41] = (value >> 4) & 0x0F;
      msg[42] = value & 0x0F;
      msg[43] = (value >> 12) & 0x0F;
      msg[44] = (value >> 8) & 0x0F;
    }
    return msg;
  },

  buildReorderEffects(order: number[], send: number, ret: number): Uint8Array {
    // CMD=0x12, sub=0x20, 78 bytes, nibble-encoded 32-byte payload
    // Confirmed: capture 101538 (NR↔AMP swap) + 101714 (NR↔AMP + DLY↔RVB)
    // order: array of 11 slot indices representing the new chain order
    // decoded[14]=SEND, decoded[15]=RETURN (1..10). decoded[27]=0x44 flags this
    // as a routing-reorder (vs FX-loop move which uses 0x08/0xBA; see buildFxLoopMove).
    // Device responds with sub=0x14 echoing the new routing order
    const decoded = new Uint8Array(32);
    decoded[2] = 0x04;                          // constant
    decoded[8] = 0x08;                          // msg type: reorder
    decoded[10] = 0x10;                         // constant
    decoded[14] = send & 0xFF;                  // SEND position (1..10)
    decoded[15] = ret & 0xFF;                   // RETURN position (1..10)
    for (let i = 0; i < 11 && i < order.length; i++) {
      decoded[16 + i] = order[i];
    }
    decoded[27] = 0x44;                         // terminator

    const nibbles = this.nibbleEncode(decoded);
    const msg = new Uint8Array(78);
    msg.set([0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32, 0x12, 0x20, 0x00, 0x00, 0x00]);
    msg.set(nibbles, 13);
    msg[77] = 0xF7;
    return msg;
  },

  buildFxLoopMove(order: number[], send: number, ret: number, which: 'send' | 'return'): Uint8Array {
    // CMD=0x12, sub=0x20, 78 bytes, nibble-encoded 32-byte payload
    // Confirmed: captures 075745 (SEND moves) + 075856 (RETURN moves), 2026-05-18
    // Same envelope as buildReorderEffects, but with FX-loop discriminators:
    //   decoded[6]=0x51 and decoded[12]=0x51 (vs 0x00 in reorder)
    //   decoded[27]=0x08 (send moved) or 0xBA (return moved), vs 0x44 (reorder)
    // Routing array decoded[16:27] reflects current state (unchanged by this op).
    const decoded = new Uint8Array(32);
    decoded[2] = 0x04;
    decoded[6] = 0x51;
    decoded[8] = 0x08;
    decoded[10] = 0x10;
    decoded[12] = 0x51;
    decoded[14] = send & 0xFF;
    decoded[15] = ret & 0xFF;
    for (let i = 0; i < 11 && i < order.length; i++) {
      decoded[16 + i] = order[i];
    }
    decoded[27] = which === 'send' ? 0x08 : 0xBA;

    const nibbles = this.nibbleEncode(decoded);
    const msg = new Uint8Array(78);
    msg.set([0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32, 0x12, 0x20, 0x00, 0x00, 0x00]);
    msg.set(nibbles, 13);
    msg[77] = 0xF7;
    return msg;
  },

  buildSaveCommit(presetName: string, slot: number): Uint8Array {
    // CMD=0x12, sub=0x18, 62 bytes, nibble-encoded "save to slot" commit
    // From captures 100548 + 101538: sent after live edits to persist the edit buffer.
    // One record: [0:2]=type 0x2003, [2:4]=length 20, [4:6]=absolute slot 0-255,
    // [6:8]=0x005A, [8:24]=name.
    const decoded = new Uint8Array(24);
    decoded[0] = 0x03;
    decoded[1] = 0x20;
    decoded[2] = 0x14;
    decoded[4] = slot;
    // With zero here the pedal accepts the message but never stores the patch.
    // 0x5A is what the official editor sends; found by klynam on fw 1.8.0 (#9).
    decoded[6] = 0x5A;
    // [8:24] = preset name (16 bytes, null-terminated; same as .prst format)
    for (let i = 0; i < 16 && i < presetName.length; i++) {
      decoded[8 + i] = presetName.charCodeAt(i);
    }

    const nibbles = this.nibbleEncode(decoded);
    const msg = new Uint8Array(62);
    msg.set([0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32, 0x12, 0x18, 0x00, 0x00, 0x00]);
    msg.set(nibbles, 13);
    msg[61] = 0xF7;
    return msg;
  },

  buildAuthorName(author: string): Uint8Array {
    // CMD=0x12, sub=0x20, 78 bytes, nibble-encoded 32-byte payload
    // Confirmed: capture 143029 pkt 71: decoded[8]=0x09 (Author msg type)
    // Decoded: 00 00 04 00 00 00 01 00 09 00 14 00 01 00 70 0B [author 16B]
    const decoded = new Uint8Array(32);
    decoded[2] = 0x04;
    decoded[6] = 0x01;
    decoded[8] = 0x09;                          // msg type: author
    decoded[10] = 0x14;
    decoded[12] = 0x01;
    decoded[14] = 0x70;
    decoded[15] = 0x0B;
    for (let i = 0; i < 16 && i < author.length; i++) {
      decoded[16 + i] = author.charCodeAt(i);
    }

    const nibbles = this.nibbleEncode(decoded);
    const msg = new Uint8Array(78);
    msg.set([0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32, 0x12, 0x20, 0x00, 0x00, 0x00]);
    msg.set(nibbles, 13);
    msg[77] = 0xF7;
    return msg;
  },

  buildNote(note: string): Uint8Array {
    // CMD=0x12, sub=0x38, 126 bytes, nibble-encoded 56-byte payload
    // Confirmed: capture 143029 pkt 129: decoded[8]=0x0B (Note msg type)
    // Decoded: 00 00 04 00 00 00 01 00 0B 00 2C 00 01 00 A1 00 [note 40B]
    const decoded = new Uint8Array(56);
    decoded[2] = 0x04;
    decoded[6] = 0x01;
    decoded[8] = 0x0B;                          // msg type: note
    decoded[10] = 0x2C;
    decoded[12] = 0x01;
    decoded[14] = 0xA1;
    for (let i = 0; i < 40 && i < note.length; i++) {
      decoded[16 + i] = note.charCodeAt(i);
    }

    const nibbles = this.nibbleEncode(decoded);
    const msg = new Uint8Array(126);
    msg.set([0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32, 0x12, 0x38, 0x00, 0x00, 0x00]);
    msg.set(nibbles, 13);
    msg[125] = 0xF7;
    return msg;
  },

  /**
   * Generic wire framer, exe-confirmed (editor FSM `FUN_005ae6d0`,
   * dumps/re-output/ir-handlers.txt): F0, 7-byte header, CMD, then the
   * decoded message length and chunk offset as 7-bit splits, then the
   * payload as nibbles (high first), F7. The length is always the whole
   * message's: pass `totalLength` when sending it in several chunks, or the
   * pedal waits for bytes that never come and ignores the lot. What the protocol notes long
   * called the "sub-opcode" (wire[9]) is decodedLen & 0x7F , message
   * semantics live in the payload's leading TLV record id instead
   * (docs/protocol-capture.md §4). Reproduces every existing hand-built
   * frame byte-for-byte for payloads under 128 bytes.
   */
  buildFrame(
    cmd: number, decoded: Uint8Array, chunkOffset = 0, totalLength = decoded.length,
  ): Uint8Array {
    const nibbles = this.nibbleEncode(decoded);
    const msg = new Uint8Array(14 + nibbles.length);
    msg.set([
      0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32,
      cmd & 0xFF,
      totalLength & 0x7F, (totalLength >> 7) & 0x7F,
      chunkOffset & 0x7F, (chunkOffset >> 7) & 0x7F,
    ]);
    msg.set(nibbles, 13);
    msg[msg.length - 1] = 0xF7;
    return msg;
  },

  /**
   * Move a patch between slots (the editor's "Patch Number" reorder).
   * TLV {0x2007, len 4, {u16 from, u16 to}}, CMD 0x12. Decompile-evidenced
   * (`FUN_005955d0`: local = 0x42007 + from + to, logged "move:%d to %d";
   * dumps/re-output/name-writer.txt) but NOT yet hardware-verified.
   */
  buildPatchMove(fromSlot: number, toSlot: number): Uint8Array {
    const decoded = new Uint8Array([
      0x07, 0x20, 0x04, 0x00,
      fromSlot & 0xFF, (fromSlot >> 8) & 0xFF,
      toSlot & 0xFF, (toSlot >> 8) & 0xFF,
    ]);
    return this.buildFrame(0x12, decoded);
  },

  /**
   * Commit a batch of patch moves. TLV {0x2008, len 4, {u16 1, u16 0}},
   * CMD 0x12; the editor sends it once after its 0x2007 moves
   * (`FUN_00595480`, dumps/re-output/name-writer.txt). NOT yet
   * hardware-verified.
   */
  buildPatchMoveCommit(): Uint8Array {
    const decoded = new Uint8Array([0x08, 0x20, 0x04, 0x00, 0x01, 0x00, 0x00, 0x00]);
    return this.buildFrame(0x12, decoded);
  },

  /**
   * EXPERIMENTAL patch-name single-field write , hypothesis, NOT observed
   * on the wire and NOT found in the editor binary. Shape: the confirmed
   * author frame (type 0x09 @ field address 0x0B70) with the address moved
   * to 0x0B60 , name precedes author by 0x10 both in the editor's preset
   * model (+0x88/+0x98) and in the .prst file (28/44). The editor's own
   * rename dialog instead persists names via a full preset write; this
   * frame exists purely for the guarded hardware experiment in renameSlot
   * (docs/protocol-capture.md §2b). Do not send it outside that gate.
   */
  buildPatchName(name: string): Uint8Array {
    const decoded = new Uint8Array(32);
    decoded[2] = 0x04;
    decoded[6] = 0x01;
    decoded[8] = 0x09;                          // msg type: string field
    decoded[10] = 0x14;
    decoded[12] = 0x01;
    decoded[14] = 0x60;                         // field address 0x0B60 (author is 0x0B70)
    decoded[15] = 0x0B;
    for (let i = 0; i < 16 && i < name.length; i++) {
      decoded[16 + i] = name.charCodeAt(i);
    }
    return this.buildFrame(0x12, decoded);
  },

  /**
   * EXPERIMENTAL User-IR slot rename , hypothesis. The read side is
   * confirmed (query TLV {0x1009, len 0x18, {u16 slot, u16 1, 16-byte
   * name, 4 spare}}, CMD 0x11 , `FUN_005b4170`); this is the same record
   * with the name filled and CMD 0x12. The editor's actual IR-rename
   * builder was not found in any dump, so treat as unverified until a
   * hardware trial on a scratch IR slot.
   */
  buildIrRename(irSlot: number, name: string): Uint8Array {
    const decoded = new Uint8Array(28);
    decoded[0] = 0x09;
    decoded[1] = 0x10;
    decoded[2] = 0x18;
    decoded[4] = irSlot & 0xFF;
    decoded[5] = (irSlot >> 8) & 0xFF;
    decoded[6] = 0x01;
    for (let i = 0; i < 16 && i < name.length; i++) {
      decoded[8 + i] = name.charCodeAt(i);
    }
    return this.buildFrame(0x12, decoded);
  },

  buildExpNavigation(page: number, item?: number, blockIndex?: number, paramIndex?: number): Uint8Array {
    // CMD=0x12, sub=0x18, 62 bytes, nibble-encoded "section navigation"
    // Selects which EXP/Mode to edit AND which effect parameter to assign.
    // Confirmed: capture 200517: decoded[2]=0x40 discriminates from param change,
    // decoded[11]=page (0=EXP1 ModeA, 1=EXP1 ModeB, 2=EXP2)
    // Confirmed: capture 204352: decoded[13]=blockIndex<<4, decoded[14]=paramIndex<<4
    //   COMP(PRE,block0,param0): decoded[13:15]=00 00
    //   WAH(block1,param1):      decoded[13:15]=10 10
    //   VOL-Volume(block10):     decoded[13:15]=a0 00
    const decoded = new Uint8Array(24);
    decoded[2] = 0x04;                            // discriminator: section nav
    decoded[8] = 0x0C;                            // constant
    decoded[10] = 0x0C;                           // constant
    decoded[11] = page & 0xFF;                    // 0=EXP1A, 1=EXP1B, 2=EXP2
    decoded[12] = (item ?? 0) & 0x0F;            // Para slot: 0=Para1, 1=Para2, 2=Para3
    decoded[13] = (blockIndex ?? 0) & 0x0F;       // effect block (0-10)
    decoded[14] = (paramIndex ?? 0) & 0x0F;       // param index
    decoded[18] = 0xC8;                           // constant (was 0x84; off-by-one analysis error)
    decoded[19] = 0x42;                           // constant (was 0x20)

    const nibbles = this.nibbleEncode(decoded);
    const msg = new Uint8Array(62);
    msg.set([0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32, 0x12, 0x18, 0x00, 0x00, 0x00]);
    msg.set(nibbles, 13);
    msg[61] = 0xF7;
    return msg;
  },

  buildExpAssignment(section: number, page: number, item: number, value: number): Uint8Array {
    // CMD=0x12, sub=0x14, 54 bytes, EXP/QA assignment write
    // Confirmed: capture 200517: type=0x0E at raw[30]
    // raw[38]=section (0=param select, 1=min/max), raw[39]=page, raw[40]=item (Para 1-3)
    // Nibble-decoded float32 LE at decoded[2:6] for value
    // section=0: float=param dropdown index (0.0=unassign, 1.0+=param)
    // section=1: float=min or max value
    const decoded = new Uint8Array(6);
    decoded[0] = 0x40;                            // constant marker
    decoded[1] = 0x0C;                            // constant marker
    const view = new DataView(decoded.buffer);
    view.setFloat32(2, value, true);              // float32 LE

    const nibbles = this.nibbleEncode(decoded);
    const msg = new Uint8Array(54);
    msg.set([
      0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32, // [0-7]   header
      0x12, 0x14,                                        // [8-9]   CMD=SET, sub
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,  // [10-17] padding
      0x04, 0x00, 0x00, 0x00,                            // [18-21] constant
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,         // [22-28] padding
      0x00, 0x0E,                                        // [29-30] type=EXP/QA assignment
      0x00, 0x00, 0x00,                                  // [31-33]
      0x08,                                              // [34]    constant
      0x00, 0x00, 0x00,                                  // [35-37]
      section & 0x01,                                    // [38]    section (0=param, 1=min/max)
      page & 0xFF,                                       // [39]    page (0=EXP1A, 1=EXP1B, 2=EXP2)
      item & 0x0F,                                       // [40]    item (0=Para1, 1=Para2, 2=Para3)
    ]);
    msg.set(nibbles, 41);                                // [41-52] nibble-encoded float32
    msg[53] = 0xF7;                                      // [53]    end
    return msg;
  },

  /**
   * Per-patch CTRL footswitch assignment write , the live sibling of
   * buildExpAssignment (same CMD/sub/length, different record type).
   *
   * Ground truth: dumps/ctrl-assignment/ (2026-08-08, fw 1.8.0), six frames
   * across four captures, cross-validated against the patch the editor then
   * exported (`01-A strat.prst`, whose tail decodes to CTRL 1 state=1
   * mask=0x004 and CTRL 8 state=0 mask=0x400 , the last frame of each
   * session, state byte included), plus `fs-1-mod-assign-unassign.pcapng`
   * (2026-08-09), the MOD-bit capture that settled the mask encoding.
   *
   *   [30-33] 0f 00 00 00  record type u32 LE = TYPE_CTRL (the EXP writer
   *                        sends 0x0E here; the CTRL TLV type is 0x000F)
   *   [34-37] 08 00 00 00  record size u32 LE = the 8-byte CTRL payload
   *   [38-39] ctrlIndex    (ctl-1-* → 00, ctl-8-* → 07)
   *   [40]    state        saved toggle position (ctl-1 sessions → 01,
   *                        ctl-8 → 00, matching the exported tail)
   *   [41-44] payload+2..3 nibble pairs , the "uninitialized" window; the
   *                        editor carries the patch's stored garbage through
   *                        (5c 53 in the MOD capture), we write zeros
   *   [45-48] blockMask    two nibbleEncode pairs, one per mask byte:
   *                        [45]=(m>>4)&0xF [46]=m&0xF (low byte),
   *                        [47]=(m>>12)&0xF [48]=(m>>8)&0xF (high byte)
   *   [49-52] payload+6..7 nibble pairs, same uninitialized window
   *
   * The mask travels NIBBLE-ENCODED high-first, not 7+1-split. The first six
   * captures never exercised a high nibble (every observed byte was ≤ 0x0F),
   * which is what let three models fit them; the MOD capture disambiguated:
   * assigning MOD flipped [45] 08→00 (mask 0x880→0x800, FX LOOP already on
   * that switch). This also explains both hardware rounds , the firmware
   * evidently decodes byte = wire[2i]<<4 | wire[2i+1] without masking the low
   * slot to 4 bits, so our old 7+1 frames worked for bits 0-6 and 8-11 (whole
   * byte in the low-nibble slot, e.g. [46]=0x40 for EQ) while MOD's carry at
   * [47] landed in the HIGH byte's high nibble (bit 12) and did nothing.
   *
   * This is a WHOLE-MASK write, not a per-bit toggle: assigning VOL on CTRL 8
   * sent 0x400 alone and the export shows the previously-set DST bit gone. No
   * navigation frame precedes it (unlike the EXP path, which needs
   * buildExpNavigation) , each captured action is exactly one frame. The MOD
   * capture also showed [26]=03 where earlier captures had 00; meaning
   * unknown, but frames with [26]=00 are hardware-confirmed accepted.
   */
  buildCtrlAssignment(ctrlIndex: number, blockMask: number, state = 0): Uint8Array {
    const msg = new Uint8Array(54);
    msg.set([
      0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32, // [0-7]   header
      0x12, 0x14,                                        // [8-9]   CMD=SET, sub
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,  // [10-17] padding
      0x04, 0x00, 0x00, 0x00,                            // [18-21] constant
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,  // [22-29] padding
      0x0F, 0x00, 0x00, 0x00,                            // [30-33] type=CTRL assignment
      0x08, 0x00, 0x00, 0x00,                            // [34-37] payload size 8
    ]);
    msg[38] = ctrlIndex & 0x0F;
    msg[39] = 0;
    msg[40] = state & 0x7F;             // observed 0/1; low slot takes a whole byte
    // [41-44] stay zero (uninitialized payload window).
    msg[45] = (blockMask >> 4) & 0x0F;  // mask low byte, high nibble , MOD (bit 7)
    msg[46] = blockMask & 0x0F;         // mask low byte, low nibble
    msg[47] = (blockMask >> 12) & 0x0F; // mask high byte, high nibble (always 0)
    msg[48] = (blockMask >> 8) & 0x0F;  // mask high byte, low nibble , VOL/FX LOOP
    // [49-52] stay zero (uninitialized payload window).
    msg[53] = 0xF7;                                      // [53]    end
    return msg;
  },

  buildPresetChange(slot: number): Uint8Array {
    // CMD=0x12, sub=0x08, 30 bytes, switch device to preset slot
    // Slot nibble-encoded at [25:26] (SysEx data bytes must be 0x00-0x7F)
    // H→D: device switches to slot. D→H: device notifies slot change.
    const sh = (slot >> 4) & 0x0F;
    const sl = slot & 0x0F;
    return new Uint8Array([
      0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32, // [0-7]   header
      0x12, 0x08,                                        // [8-9]   CMD, sub
      0x00, 0x00, 0x00, 0x00,                            // [10-13] padding
      0x08, 0x01,                                        // [14-15] constant
      0x00, 0x00,                                        // [16-17] padding
      0x04, 0x00, 0x00, 0x00,                            // [18-21] constant
      0x00, 0x00, 0x00,                                  // [22-24] padding
      sh,                                                // [25]    slot high nibble
      sl,                                                // [26]    slot low nibble
      0x00, 0x00,                                        // [27-28] padding
      0xF7,                                              // [29]    end
    ]);
  },

  /**
   * Generic 30-byte global-settings write (CMD=0x12, sub=0x08). Decoded from
   * the dumps/ capture set (docs/protocol-capture.md §0.2): one frame per
   * changed setting, addressed by bytes [13]/[14]/[15] (family) and
   * [21]/[22] (setting id), value in [25..28] (per-setting layout). The
   * device echoes the frame back verbatim; senders must raise the FX
   * suppression window so the echo is ignored (see useMidiDevice's
   * settings-echo guard for the [21]/[22]!=0 discriminator).
   */
  buildSettingsWrite(fields: {
    b13?: number; b14: number; b15?: number;
    b21?: number; b22?: number;
    b25?: number; b26?: number; b27?: number; b28?: number;
  }): Uint8Array {
    return new Uint8Array([
      0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32,  // [0-7]   header
      0x12, 0x08,                                        // [8-9]   CMD, sub
      0x00, 0x00, 0x00,                                  // [10-12] padding
      fields.b13 ?? 0x00,                                // [13]    family hi
      fields.b14,                                        // [14]    family
      fields.b15 ?? 0x01,                                // [15]    constant
      0x00, 0x00,                                        // [16-17] padding
      0x04, 0x00, 0x00,                                  // [18-20] constant
      fields.b21 ?? 0x00,                                // [21]    setting id hi
      fields.b22 ?? 0x00,                                // [22]    setting id lo
      0x00, 0x00,                                        // [23-24] padding
      fields.b25 ?? 0x00,                                // [25]    value field
      fields.b26 ?? 0x00,                                // [26]    value field
      fields.b27 ?? 0x00,                                // [27]    value field
      fields.b28 ?? 0x00,                                // [28]    value field
      0xF7,                                              // [29]    end
    ]);
  },

  /** FS Mode: 0=Patch, 1=Stomp, 2=User (capture: fs-template-change). */
  buildFsMode(mode: number): Uint8Array {
    return this.buildSettingsWrite({ b14: 0x08, b21: 0x01, b22: 0x08, b26: mode & 0x03 });
  },

  /** Auto Cab Match on/off (capture: auto-cab-match). */
  buildAutoCabMatch(on: boolean): Uint8Array {
    let value = 0;
    if (on) value = 1;
    return this.buildSettingsWrite({ b14: 0x08, b21: 0x02, b22: 0x04, b26: value });
  },

  /**
   * One Global EQ float write (CMD 0x12, TLV 0x1005, 8 data bytes: u16 LE float
   * index 0..30, two zero bytes, float32 LE value). 38 bytes on the wire; the
   * pedal echoes it back verbatim. Experimental: format from VLTN-Tone-Studio.
   */
  buildGlobalEqWrite(index: number, value: number): Uint8Array {
    if (!Number.isInteger(index) || index < 0 || index > 30) {
      throw new RangeError(`Global EQ float index ${index} is not 0..30`);
    }
    if (!Number.isFinite(value)) throw new RangeError(`Global EQ value ${value} is not a finite number`);
    const record = new Uint8Array(12);
    const view = new DataView(record.buffer);
    view.setUint16(0, 0x1005, true);
    view.setUint16(2, 8, true);
    view.setUint16(4, index, true);
    view.setFloat32(8, value, true);
    return this.buildFrame(0x12, record);
  },

  /** Global EQ master ON/OFF: global setting 0x1E (TLV 0x1008), value 0/1. Experimental, like the float write. */
  buildGlobalEqMaster(on: boolean): Uint8Array {
    return this.buildSettingsWrite({ b14: 0x08, b21: 0x01, b22: 0x0E, b26: on ? 1 : 0 });
  },

  /**
   * One footswitch-table write (TLV 0x100F: u16 LE mode, u8 record, u8 func),
   * carried by the settings-write frame. Mode is the byte at [21]/[22]
   * (0 Patch, 1 Stomp, 2 User), record at [25]/[26] (0..15 = (fs-1)*2 + hold,
   * 16..19 = combos), function code at [27]/[28]; each as high/low nibble.
   * Verified on hardware: mode 0, record 1, code 7 is
   * F021257E47502D321208000000000F0100000400000000000000010007F7.
   */
  buildFsFunction(mode: number, record: number, func: number): Uint8Array {
    return this.buildSettingsWrite({
      b14: 0x0F,
      b21: (mode >> 4) & 0x0F, b22: mode & 0x0F,
      b25: (record >> 4) & 0x0F, b26: record & 0x0F,
      b27: (func >> 4) & 0x0F, b28: func & 0x0F,
    });
  },

  /**
   * FS TAP/HOLD target in Stomp mode: record index = (fs-1)*2 + (0 TAP / 1
   * HOLD). Action ids live in src/core/deviceSettings.ts (captures:
   * fs-1-tap/hold-all-changes, FS-Tap-None-Set-1-8).
   */
  buildFsTarget(fs: number, kind: 'tap' | 'hold', actionId: number): Uint8Array {
    let holdBit = 0;
    if (kind === 'hold') holdBit = 1;
    return this.buildFsFunction(1, (fs - 1) * 2 + holdBit, actionId);
  },

  /** FS combo target in Stomp mode: combo 0..3 = FS1+5, FS5+6, FS6+7, FS7+8 (Valeton manual V1.8.0, Dual FS, and the pedal's own screen) (capture: fs-combination-set-none). */
  buildFsCombo(comboIndex: number, actionId: number): Uint8Array {
    return this.buildFsFunction(1, 16 + (comboIndex & 0x03), actionId);
  },
};
