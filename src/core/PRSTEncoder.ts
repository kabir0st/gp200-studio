import { BufferGenerator } from './BufferGenerator';
import { GP200PresetSchema, type GP200Preset } from './types';
import {
  CONTROL_RECORDS_FILE_OFFSET,
  applyControlRecords,
  buildDefaultTail,
} from './controlRecords';

// Mirror of PRSTDecoder offsets, confirmed against real .prst files from GP-200
const PRST_MAGIC         = 'TSRP';
const DEVICE_ID          = '2-PG';
const TOTAL_SIZE         = 1224;
const OFFSET_MAGIC       = 0x00;
const OFFSET_DEVICE_ID   = 0x10;
const OFFSET_FW_VERSION  = 0x14;  // 4 bytes: 00 01 01 00
const OFFSET_TIMESTAMP   = 0x1C;  // 4 bytes LE uint32
const OFFSET_MRAP_PTR    = 0x20;  // u32 LE: offset of the MRAP block (= OFFSET_MRAP)
const OFFSET_MRAP        = 0x28;
const OFFSET_MRAP_SIZE   = 0x2C;
const MRAP_CONTENT_SIZE  = 1172;

// Pre-name metadata (0x30-0x43)
const OFFSET_PRE_META    = 0x30;
// Per-patch settings inside the pre-name block (mirror of PRSTDecoder).
const OFFSET_PATCH_SLOT  = 0x34;  // u8: target slot 0..255 (mirrored at 0x90)
const OFFSET_PATCH_TEMPO = 0x36;  // u16 LE
const OFFSET_PATCH_VOLUME = 0x38; // u16 LE, but 0..100 so only the low byte is written
const OFFSET_PATCH_PAN   = 0x3A;  // s16 LE
const OFFSET_PATCH_STYLE = 0x3C;  // u16 LE
const OFFSET_FX_MODE     = 0x42;  // u16 LE: 0 = parallel, 1 = serial

const OFFSET_PATCH_NAME  = 0x44;
const PATCH_NAME_MAX     = 16;   // name is 16 bytes, author follows at 0x54
const OFFSET_AUTHOR      = 0x54;
const AUTHOR_MAX         = 16;
const OFFSET_NOTE        = 0x64;
const NOTE_MAX           = 40;

// Routing section (0x8C-0x9F)
const OFFSET_ROUTING     = 0x8C;
const OFFSET_ROUTING_SLOT = 0x90; // u8: mirror of the target slot at 0x34
const OFFSET_FX_SEND     = 0x92;
const OFFSET_FX_RETURN   = 0x93;

// Effect blocks
const EFFECT_BLOCK_COUNT = 11;
const EFFECT_BLOCK_START = 0xA0;
const EFFECT_BLOCK_SIZE  = 0x48;
const PARAMS_OFFSET      = 0x0C;
const PARAMS_COUNT       = 15;

const OFFSET_CHECKSUM    = 0x4C6;

// Pedals hold a few values the model has no room for, factory patches included:
// NaN in params an effect doesn't use, an FX loop at position 0, a pan out of
// range. The decoders replace those with a stand-in. As long as a preset still
// has the stand-in, encoding keeps the original, so that a backup puts back what
// the pedal had.

function isNonFiniteFloat(bytes: Uint8Array, offset: number): boolean {
  // All exponent bits set: NaN or an infinity.
  return (bytes[offset + 3] & 0x7F) === 0x7F && (bytes[offset + 2] & 0x80) !== 0;
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, true);
}

function readInt16LE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] | (bytes[offset + 1] << 8)) << 16) >> 16;
}

/** Both ends or neither: moving one makes the other one's shown position real. */
function keepUnmodeledLoopPosition(gen: BufferGenerator, raw: Uint8Array, preset: GP200Preset) {
  const shown = (value: number) => (value >= 1 && value <= 11 ? value : 4);
  const send = raw[OFFSET_FX_SEND];
  const back = raw[OFFSET_FX_RETURN];
  if (shown(send) !== preset.fxLoopSend || shown(back) !== preset.fxLoopReturn) return;
  gen.writeUint8(OFFSET_FX_SEND, send);
  gen.writeUint8(OFFSET_FX_RETURN, back);
}

export class PRSTEncoder {
  encode(preset: GP200Preset): ArrayBuffer {
    GP200PresetSchema.parse(preset);

    const gen = new BufferGenerator(TOTAL_SIZE);

    // If this preset was decoded from a real .prst, start from those bytes
    // so any region the editor doesn't model (controller/EXP mappings,
    // header padding, routing-section extras) round-trips byte-exact.
    //
    // A rawSource SHORTER than a full file (factory 1176-byte .prst files) is
    // not usable as a base: it has no controls tail to patch and no header to
    // preserve. Every later branch keys off this one flag rather than
    // `preset.rawSource` truthiness , when they disagreed, a short rawSource
    // skipped header seeding AND block padding while still taking the
    // patch-in-place tail branch, so the export lost its TSRP magic, its MRAP
    // pointer and its whole EXP/CTRL tail.
    const rawSource =
      preset.rawSource && preset.rawSource.byteLength >= TOTAL_SIZE
        ? preset.rawSource
        : undefined;
    const hasRaw = rawSource !== undefined;
    if (rawSource) {
      gen.writeBytes(0, rawSource.subarray(0, TOTAL_SIZE));
    }

    // ── File header (0x00-0x2F) ──────────────────────────────────────────
    // When a rawSource is present, all file-header and pre-name-metadata
    // bytes are already correct, so skip re-seeding them so we don't change
    // values the editor doesn't own (timestamp, pre-meta constants).
    if (!hasRaw) {
      gen.writeAscii(OFFSET_MAGIC, PRST_MAGIC, 4);
      gen.writeUint8(0x0B, 0x06);
      gen.writeAscii(OFFSET_DEVICE_ID, DEVICE_ID, 4);
      const verNum = Number.parseInt(preset.version, 10);
      gen.writeUint8(OFFSET_FW_VERSION, 0x00);
      gen.writeUint8(OFFSET_FW_VERSION + 1, Number.isFinite(verNum) ? verNum & 0xFF : 0x01);
      gen.writeUint8(OFFSET_FW_VERSION + 2, 0x01);
      gen.writeUint8(OFFSET_FW_VERSION + 3, 0x00);
      gen.writeUint32LE(OFFSET_TIMESTAMP, Math.floor(Date.now() / 1000) & 0xFFFFFFFF);
      gen.writeUint16LE(0x24, 0x0494);
      gen.writeAscii(OFFSET_MRAP, 'MRAP', 4);
      gen.writeUint32LE(OFFSET_MRAP_SIZE, MRAP_CONTENT_SIZE);

      gen.writeUint8(OFFSET_PRE_META, 0x02);
      gen.writeUint8(OFFSET_PRE_META + 2, 0x58);
    } else {
      // Even with rawSource, write the version byte so an edit flow that
      // changes preset.version propagates through a round-trip.
      const verNum = Number.parseInt(preset.version, 10);
      gen.writeUint8(OFFSET_FW_VERSION + 1, Number.isFinite(verNum) ? verNum & 0xFF : 0x01);
    }

    // Pointer to the MRAP block. Real files store the block's offset here and
    // the Valeton editor follows it to locate the preset payload, so an export
    // that leaves it 0 fails to load even though every other byte is valid.
    // (The decoder ignores it, which is why this went unnoticed.) Written
    // unconditionally: it is invariant across all valid files, so it is a no-op
    // for real-file round-trips and repairs a previously-broken re-import.
    gen.writeUint32LE(OFFSET_MRAP_PTR, OFFSET_MRAP);

    // ── Patch name (0x44-0x53) ───────────────────────────────────────────
    gen.writeAscii(OFFSET_PATCH_NAME, preset.patchName, PATCH_NAME_MAX);

    // ── Author (0x54-0x63) ────────────────────────────────────────────
    // Always write the full field (zero-filled when author is cleared) so
    // that removing an author on a rawSource-based preset actually clears
    // the old bytes in the round-tripped buffer.
    gen.writeAscii(OFFSET_AUTHOR, preset.author ?? '', AUTHOR_MAX);

    // ── Note (0x64-0x8B) ─────────────────────────────────────────────────
    // Same full-field write as the author: clearing a note has to zero the old
    // bytes on a rawSource-based preset, not just shorten the string.
    gen.writeAscii(OFFSET_NOTE, preset.patchNote ?? '', NOTE_MAX);

    // ── Routing section (0x8C-0x9F) ──────────────────────────────────────
    // Header constants only seeded for synthetic presets; rawSource already
    // carries the correct ones. Routing-order bytes (OFFSET_ROUTING+8..+18)
    // always reflect the current effects[] playback order.
    if (!hasRaw) {
      gen.writeUint8(OFFSET_ROUTING, 0x08);
      gen.writeUint8(OFFSET_ROUTING + 1, 0x00);
      gen.writeUint8(OFFSET_ROUTING + 2, 0x10);
      gen.writeUint8(OFFSET_ROUTING + 3, 0x00);
    }
    for (let i = 0; i < EFFECT_BLOCK_COUNT; i++) {
      const slot = preset.effects[i];
      gen.writeUint8(OFFSET_ROUTING + 8 + i, slot ? slot.slotIndex : i);
    }
    // FX-loop SEND/RETURN positions (1..10). Always written, regardless of
    // rawSource, because the editor owns these bytes.
    gen.writeUint8(OFFSET_FX_SEND, preset.fxLoopSend);
    gen.writeUint8(OFFSET_FX_RETURN, preset.fxLoopReturn);
    if (rawSource) keepUnmodeledLoopPosition(gen, rawSource, preset);

    // Per-patch VOL/PAN/TEMPO, likewise always written (editor-owned). For a
    // rawSource preset these equal the decoded bytes unless the user edited
    // them, so a straight round-trip stays byte-exact.
    gen.writeUint16LE(OFFSET_PATCH_TEMPO, preset.patchTempo);
    gen.writeUint8(OFFSET_PATCH_VOLUME, preset.patchVolume);
    const rawPan = rawSource ? readInt16LE(rawSource, OFFSET_PATCH_PAN) : 0;
    const keepPan = preset.patchPan === 0 && Math.abs(rawPan) > 50;
    if (!keepPan) gen.writeUint16LE(OFFSET_PATCH_PAN, preset.patchPan & 0xFFFF);
    gen.writeUint16LE(OFFSET_PATCH_STYLE, preset.patchStyle);
    gen.writeUint16LE(OFFSET_FX_MODE, preset.fxLoopMode);

    // Target slot at 0x34. Only written when known: a genuine file decoded via
    // rawSource already carries its slot, and a synthetic preset stays 0 until
    // the user picks a slot at export. Writing it lets the Valeton editor land
    // the patch on the intended slot instead of 01-A.
    //
    // 0x90 mirrors the slot in synthetic exports (matching genuine PC-software
    // exports, e.g. 01-C where 0x34==0x90). For a rawSource round-trip we leave
    // 0x90 as the original bytes: it is not reliably equal to 0x34 in the wild
    // (some files store slot+1 there), so preserving it keeps real-file exports
    // byte-exact rather than guessing.
    if (preset.slotIndex !== undefined) {
      gen.writeUint8(OFFSET_PATCH_SLOT, preset.slotIndex & 0xFF);
      if (!hasRaw) {
        gen.writeUint8(OFFSET_ROUTING_SLOT, preset.slotIndex & 0xFF);
      }
    }

    // ── Effect blocks (0xA0-0x3AF, 11 × 72 bytes) ───────────────────────
    // Each slot's physical byte position is determined by its slotIndex
    // (PRST block identity 0..10 = PRE..VOL). Array order captures routing
    // order and is written separately in the routing section above.
    //
    // Besides the editor-modeled fields (slotIndex, enabled, effectId, 15×f32
    // params), the four invariant block-header bytes (0x14 .. 0x44 .. 0x0F 0x00)
    // are (re)written unconditionally. They are identical in every valid file,
    // so this is a no-op for a real-file round-trip but heals a re-import whose
    // header was mis-encoded by an older build (the 0x0F marker used to land at
    // +7 instead of +6). Remaining padding constants stay whatever rawSource
    // had (or are zero-init when rawSource is absent).
    const written = new Set<number>();
    for (const slot of preset.effects) {
      const base = EFFECT_BLOCK_START + slot.slotIndex * EFFECT_BLOCK_SIZE;
      gen.writeUint8(base + 0, 0x14);
      gen.writeUint8(base + 2, 0x44);
      gen.writeUint8(base + 6, 0x0F);
      gen.writeUint8(base + 7, 0x00);
      gen.writeUint8(base + 4, slot.slotIndex);
      gen.writeUint8(base + 5, slot.enabled ? 1 : 0);
      gen.writeUint32LE(base + 8, slot.effectId);
      // Another effect may use a param this one didn't, and mean its 0.
      const sameEffect = rawSource && readUint32LE(rawSource, base + 8) === slot.effectId;
      for (let p = 0; p < PARAMS_COUNT && p < slot.params.length; p++) {
        const val = slot.params[p];
        const offset = base + PARAMS_OFFSET + p * 4;
        if (val === 0 && sameEffect && isNonFiniteFloat(rawSource, offset)) continue;
        gen.writeFloat32LE(offset, Number.isFinite(val) ? val : 0);
      }
      written.add(slot.slotIndex);
    }
    if (!hasRaw) {
      for (let i = 0; i < EFFECT_BLOCK_COUNT; i++) {
        if (written.has(i)) continue;
        const base = EFFECT_BLOCK_START + i * EFFECT_BLOCK_SIZE;
        gen.writeUint8(base + 0, 0x14);
        gen.writeUint8(base + 2, 0x44);
        gen.writeUint8(base + 4, i);
        gen.writeUint8(base + 6, 0x0F);
      }
    }


    // ── Controls tail (0x3B0-0x4C5): EXP + CTRL assignment records ──────
    const buf = gen.toArrayBuffer();
    const bytes = new Uint8Array(buf);
    if (hasRaw) {
      // Overwrite modeled assignment fields inside the round-tripped records;
      // headers, unknown records, and footer keep the original bytes. Skipped
      // (with a warning) when the tail layout is unrecognized.
      const applied = applyControlRecords(
        bytes,
        CONTROL_RECORDS_FILE_OFFSET,
        preset.expAssignments,
        preset.ctrlAssignments,
      );
      if (!applied && (preset.expAssignments || preset.ctrlAssignments)) {
        console.warn(
          '[PRSTEncoder] control-record tail not recognized; ' +
          'EXP/CTRL assignments passed through from rawSource unchanged',
        );
      }
    } else {
      // Synthetic preset: emit the full canonical tail (matches a factory-
      // fresh fw 1.8.0 export byte-for-byte when assignments are defaults).
      bytes.set(
        buildDefaultTail(preset.expAssignments, preset.ctrlAssignments),
        CONTROL_RECORDS_FILE_OFFSET,
      );
    }

    // ── Checksum (0x4C6-0x4C7) ───────────────────────────────────────────
    let sum = 0;
    for (let i = 0; i < OFFSET_CHECKSUM; i++) {
      sum += bytes[i];
    }
    const checksum = sum & 0xFFFF;
    bytes[OFFSET_CHECKSUM]     = (checksum >> 8) & 0xFF;
    bytes[OFFSET_CHECKSUM + 1] = checksum & 0xFF;

    return buf;
  }
}
