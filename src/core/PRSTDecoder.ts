import { BinaryParser } from './BinaryParser';
import { GP200PresetSchema, type GP200Preset } from './types';
import { CONTROL_RECORDS_FILE_OFFSET, parseControlRecords } from './controlRecords';

// Confirmed offsets from reverse engineering real .prst files (2026-03-16)
export const PRST_MAGIC = 'TSRP';
const OFFSET_MAGIC       = 0x00;  // 4 bytes: "TSRP"
const OFFSET_VERSION     = 0x15;  // 1 byte: version minor (e.g. 1)
// Per-patch settings live in the pre-name metadata block (confirmed against
// the encoder's own synthetic seeds and the committed fixtures).
const OFFSET_PATCH_SLOT  = 0x34;  // u8, target slot 0..255 (mirrored at 0x90)
// 0x36..0x43 is a run of seven u16 LE fields. Confirmed against real device
// exports, where every high byte reads 0 and each value lands in range:
//   0x36 tempo · 0x38 volume · 0x3A pan · 0x3C style
//   0x3E send level · 0x40 return level · 0x42 loop mode
const OFFSET_PATCH_TEMPO = 0x36;  // u16 LE, BPM (default 120)
const OFFSET_PATCH_VOLUME = 0x38; // u16 LE, 0..100 (default 50); low byte is enough
const OFFSET_PATCH_PAN   = 0x3A;  // s16 LE, 0 = center, - = L, + = R
const OFFSET_PATCH_STYLE = 0x3C;  // u16 LE, index into PATCH_STYLES
const OFFSET_FX_MODE     = 0x42;  // u16 LE, 0 = parallel, 1 = serial
const OFFSET_PATCH_NAME  = 0x44;  // null-terminated, max 16 bytes (not 32; author follows)
const PATCH_NAME_MAX     = 16;
const OFFSET_AUTHOR      = 0x54;  // null-terminated, max 16 bytes
const AUTHOR_MAX         = 16;
const OFFSET_NOTE        = 0x64;  // null-terminated free text, max 40 bytes
const NOTE_MAX           = 40;
const OFFSET_CHECKSUM    = 0x4C6; // BE uint16 (last 2 bytes of 1224-byte file)

const EFFECT_BLOCK_COUNT  = 11;    // GP-200 has 11 effect slots
const EFFECT_BLOCK_START  = 0xa0;  // first block offset
const EFFECT_BLOCK_SIZE   = 0x48;  // 72 bytes per block
// FX-loop insertion points live inside the routing section header (0x8C..0x9F).
const OFFSET_FX_SEND       = 0x92;  // 1 byte: FX-loop SEND position (1..10)
const OFFSET_FX_RETURN     = 0x93;  // 1 byte: FX-loop RETURN position (1..10)
// Routing section: 11 playback-order bytes at 0x94..0x9E inside the
// 0x8C header block. Each byte is the slotIndex (block type) that runs
// at playback position i.
const OFFSET_ROUTING_ORDER = 0x94;
// Within each block:
const SLOT_OFFSET         = 4;     // slot index (0–10)
const ACTIVE_OFFSET       = 5;     // 0 = bypassed, 1 = active
const MODEL_OFFSET        = 8;     // LE uint32: effect model code (high byte = module type)
const PARAMS_OFFSET       = 0x0c;  // 15 x float32 LE (60 bytes total)
const PARAMS_COUNT        = 15;

export class PRSTDecoder {
  private parser: BinaryParser;
  private buffer: Uint8Array;

  constructor(buffer: Uint8Array) {
    this.parser = new BinaryParser(buffer);
    this.buffer = buffer;
  }

  hasMagic(): boolean {
    return this.parser.readAscii(OFFSET_MAGIC, 4) === PRST_MAGIC;
  }

  decode(): GP200Preset {
    const len = this.parser.byteLength;
    if (len !== 1224 && len !== 1176) {
      throw new Error(`Invalid .prst file: expected 1224 or 1176 bytes, got ${len}`);
    }
    if (!this.hasMagic()) {
      throw new Error('Invalid .prst file: magic header not found');
    }

    const version = String(this.parser.readUint8(OFFSET_VERSION));
    const patchName = this.parser.readAscii(OFFSET_PATCH_NAME, PATCH_NAME_MAX).trim();
    const author = this.parser.readAscii(OFFSET_AUTHOR, AUTHOR_MAX);

    // Read all 11 blocks in physical (slotIndex) order first.
    const byBlock: GP200Preset['effects'] = [];
    for (let i = 0; i < EFFECT_BLOCK_COUNT; i++) {
      const base = EFFECT_BLOCK_START + i * EFFECT_BLOCK_SIZE;
      const slotIndex = this.parser.readUint8(base + SLOT_OFFSET);
      const enabled   = this.parser.readUint8(base + ACTIVE_OFFSET) === 1;
      const effectId  = this.parser.readUint32LE(base + MODEL_OFFSET);
      const params: number[] = [];
      for (let p = 0; p < PARAMS_COUNT; p++) {
        // Substitute 0 for NaN/Infinity; real .prst files in the wild
        // (e.g. guitarpatches.com uploads) sometimes store NaN bytes for
        // unused slots. Zod rejects NaN, so the whole decode would fail.
        // Clamping to 0 is lossless for downloads (we always serve the
        // original S3 bytes) and only affects the derived JSON view.
        const raw = this.parser.readFloat32LE(base + PARAMS_OFFSET + p * 4);
        params.push(Number.isFinite(raw) ? raw : 0);
      }
      byBlock.push({ slotIndex, enabled, effectId, params });
    }

    // Re-order the array by playback order (routing bytes). Each byte is the
    // slotIndex that plays at position i. When the routing is identity (0..10)
    // this is a no-op; when the user reordered the chain it reflects their
    // chosen sequence.
    //
    // Defensive reconstruction: keep every valid, in-range, non-duplicate byte
    // in file order, then append any slots the routing left out (from
    // out-of-range or duplicated bytes) in canonical order. The result is
    // ALWAYS a complete 0..10 permutation, with no block dropped or duplicated.
    // Previously a single corrupt byte failed the strict all-11 check and
    // collapsed the WHOLE reorder back to default order, silently losing a
    // real reordering for atypical files (#90). Recovering the valid portion
    // preserves as much of the stored order as possible instead.
    const routing: number[] = [];
    const seen = new Set<number>();
    for (let i = 0; i < EFFECT_BLOCK_COUNT; i++) {
      const v = this.parser.readUint8(OFFSET_ROUTING_ORDER + i);
      if (v < EFFECT_BLOCK_COUNT && !seen.has(v)) {
        routing.push(v);
        seen.add(v);
      }
    }
    for (let si = 0; si < EFFECT_BLOCK_COUNT; si++) {
      if (!seen.has(si)) routing.push(si);
    }
    const effects: GP200Preset['effects'] = routing.map((si) => byBlock[si]);

    const rawSend = this.parser.readUint8(OFFSET_FX_SEND);
    const rawReturn = this.parser.readUint8(OFFSET_FX_RETURN);
    const fxLoopSend = rawSend >= 1 && rawSend <= 11 ? rawSend : 4;
    const fxLoopReturn = rawReturn >= 1 && rawReturn <= 11 ? rawReturn : 4;

    // Per-patch VOL/PAN/TEMPO/STYLE, defensively clamped like the FX-loop bytes
    // so an unexpected value can't fail the whole decode.
    const rawVol = this.parser.readUint8(OFFSET_PATCH_VOLUME);
    const patchVolume = rawVol <= 100 ? rawVol : 50;
    const patchTempo = this.parser.readUint16LE(OFFSET_PATCH_TEMPO);
    const rawPan = this.parser.readUint16LE(OFFSET_PATCH_PAN);
    const panSigned = rawPan > 0x7FFF ? rawPan - 0x10000 : rawPan;
    const patchPan = panSigned >= -50 && panSigned <= 50 ? panSigned : 0;
    const patchStyle = this.parser.readUint16LE(OFFSET_PATCH_STYLE);
    // Only 0/1 are known; anything else is left at parallel rather than failing.
    // The byte after it is padding, which now and then holds leftovers.
    const rawFxMode = this.parser.readUint8(OFFSET_FX_MODE);
    const fxLoopMode = rawFxMode === 1 ? 1 : 0;
    const patchNote = this.parser.readAscii(OFFSET_NOTE, NOTE_MAX);

    // Target slot the patch belongs to (0..255). Preserved so a decode → edit →
    // re-export keeps landing on the same slot; the export dialog can override.
    const slotIndex = this.parser.readUint8(OFFSET_PATCH_SLOT);

    // User presets (1224 bytes) carry a BE16 checksum at 0x4C6. Factory
    // presets (1176 bytes) don't have room for that footer; the checksum
    // offset (1222) is past the end of the buffer. Skip the read and use 0
    // as a placeholder for factory files; downloads still serve the exact
    // original S3 bytes, and the hardware regenerates its own checksum
    // whenever it re-saves a preset anyway.
    const checksum = len === 1224 ? this.parser.readUint16BE(OFFSET_CHECKSUM) : 0;

    // Hand the full original buffer back so the encoder can round-trip any
    // regions the editor doesn't model (controller/EXP assignments, pre-name
    // metadata, routing header extras). Force a true Uint8Array (Node's
    // Buffer is a subclass that Zod's instanceof check rejects in v4).
    const rawSource = new Uint8Array(this.buffer.buffer.slice(
      this.buffer.byteOffset,
      this.buffer.byteOffset + this.buffer.byteLength,
    ));

    // Controller/EXP assignment records in the tail after the effect blocks.
    // Defensive like the routing recovery above: an unknown tail layout
    // (factory 1176-byte files, future firmware) yields undefined and the
    // bytes still round-trip via rawSource.
    const controls = parseControlRecords(this.buffer, CONTROL_RECORDS_FILE_OFFSET);

    return GP200PresetSchema.parse({
      version, patchName, author: author || undefined, effects,
      fxLoopSend, fxLoopReturn, fxLoopMode,
      patchVolume, patchPan, patchStyle, patchTempo, slotIndex,
      patchNote: patchNote || undefined,
      checksum, rawSource,
      expAssignments: controls?.exp,
      ctrlAssignments: controls?.ctrl,
    });
  }
}
