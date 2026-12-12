import { SysExCodec } from '@/core/SysExCodec';
import { PRSTEncoder } from '@/core/PRSTEncoder';
import { createDefaultPreset } from '@/core/defaultPreset';
import type { GP200Preset } from '@/core/types';

/**
 * A GP-200 made of the protocol rules this app depends on, for driving
 * useMidiDevice end to end without hardware.
 *
 * It is strict where the real pedal is strict, so a malformed frame fails here
 * the way it fails there: silently. The rules, and who established them:
 *  - wire[9..10] is the length of the whole message. A message that never
 *    reaches its declared length is never acted on.
 *  - A frame over 256 bytes is as good as lost: Chromium on Linux sends it in two
 *    pieces, and the pedal ignores the message (seen on a GP-200).
 *  - A whole-patch write names its slot in the payload's first two records
 *    (donpark2000/GP-200-Patch-Manager, verified on hardware).
 *  - A save whose u16 after the slot is zero is ignored (klynam, issue #9,
 *    verified on hardware against a capture of the official editor).
 *  - While it writes an upload to flash it hears nothing (hardware notes in
 *    useMidiDevice's pushPreset).
 *  - Every read of a stored patch fills two unused bytes in each CTRL record
 *    with leftovers (256 patches of a GP-200 read twice over USB).
 *  - The three footswitch tables and the active mode are in the state dump
 *    (0x100e x3, 0x1007), written one code per 0x100f frame, which the pedal
 *    echoes verbatim (all verified on a GP-200). A write it drops is not echoed.
 *  - The 20 User IR slots answer a single-frame name query (cmd 0x11, record
 *    0x1009, slot in the data) with one frame (cmd 0x12, [9]=0x1C) holding
 *    {u16 slot, u16 flag, u32 sum, 16 byte name}; slots 20 and up stay silent.
 *    A never-loaded slot reads "User IR" with flag 1; after an upload it reads
 *    the uploaded name with flag 0 (verified on a GP-200, 2026-12). The
 *    editor's connect sweep (same record, reference payload) is not answered.
 *  - A User IR upload is one 4124 byte message (record 0x100a, 4120 bytes: u16
 *    slot, u16 0, u32 sum of the 4096 PCM bytes, 16 byte name, 1024 x int32) in
 *    35 frames. Wrong slot, length or sum and it is ignored silently. About
 *    200 ms after the last frame the pedal sends one frame ([9]=0x0C) with
 *    record 0x100b {u16 slot, u16 status}, status 1 = stored (verified on a
 *    GP-200, 2026-12).
 *  - When an upload's frames stop short of its length, nothing is stored and
 *    the pedal answers no query for about 1.5 s after the last frame (it was 1
 *    to 2 s on a GP-200, 2026-12). A new message starting at offset 0 restarts
 *    the assembly; a full upload right after a partial one worked.
 *  - The 10 SnapTone slots work like the User IRs with other records: a 0x1012
 *    name query (same payload shape, same reply layout, name "SnapTone" and flag
 *    1 when never loaded), an 8220 byte 0x1013 upload (u16 slot, u16 0, u32 sum
 *    of the 8192 byte blob field, 16 byte name, blob field) in 69 frames of 254
 *    bytes, and a 0x1014 {u16 slot, u16 status} confirmation, status 1 = stored.
 *    These layouts come from VLTN-Tone-Studio's notes; not yet confirmed on a
 *    real pedal.
 *  - The Global EQ is 31 float32 in the state dump (record 0x1004) and its master
 *    ON/OFF the u16 at offset 0x3A of record 0x1007. One float is written by a
 *    0x1005 frame (index, float32), the master by 0x1008 id 0x1E; both are echoed
 *    verbatim and a turned knob on the pedal sends the same frame unasked. The
 *    layout and frames come from VLTN-Tone-Studio and have not been seen on this
 *    pedal yet.
 *  - The 10 SnapTone slots answer the same query with record 0x1012 and the same
 *    reply layout (default name "SnapTone", flag 1 = never loaded; the flag rule is
 *    only confirmed for User IRs). Preset them through `snapToneSlots`.
 *  - Renaming a User IR (record 0x100c) or SnapTone (0x1015) is one cmd 0x12 frame
 *    {u16 slot, 2 zero bytes, 16 byte name}. The fake changes only the name (the
 *    flag too, to 0, if the slot was filled; an empty slot keeps its flag) and
 *    and never answers the rename itself. THIS RENAME
 *    BEHAVIOUR IS FROM VLTN-Tone-Studio's protocol notes and is NOT yet confirmed
 *    on a real pedal.
 *  - Selecting the slot the pedal is already on does not reload it, and
 *    writing the active slot leaves the edit buffer stale.
 */

const HEADER = [0xF0, 0x21, 0x25, 0x7E, 0x47, 0x50, 0x2D, 0x32];
const DEVICE_CHUNK = 185;
/** A stored read is two 8-byte records of preamble short of an upload image. */
const DUMP_LENGTH = 1176;
const UPLOAD_LENGTH = 1184;
/** The first CTRL record's unused bytes in a dump; the next record's are 12 on. */
const NOISE_OFFSET = 1086;

type MidiHandler = ((event: { data: unknown }) => void) | null;

/** The bytes the pedal would return for `preset` stored in `slot`. */
export function dumpOf(preset: GP200Preset, slot: number): Uint8Array {
  const file = new Uint8Array(new PRSTEncoder().encode(preset));
  const dump = new Uint8Array(DUMP_LENGTH);
  dump.set([0x00, 0x00, 0x04, 0x00, 0x01, 0x00, slot, 0x00]);
  dump.set(file.subarray(0x30, 0x30 + DUMP_LENGTH - 8), 8);
  dump[12] = slot;
  return dump;
}

/** A dump without the bytes that are different on every read. */
export function withoutNoise(dump: Uint8Array): Uint8Array {
  const copy = dump.slice();
  for (let i = 0; i < 8; i++) copy.fill(0, NOISE_OFFSET + i * 12, NOISE_OFFSET + i * 12 + 2);
  return copy;
}

/** The footswitch tables a GP-200 was read with, 2026-12: FS1..FS8 tap/hold, then four combos. */
export const SEED_FS_TABLES: Record<0 | 1 | 2, number[]> = {
  0: [10, 10, 9, 9, 1, 5, 8, 7, 13, 0, 14, 0, 15, 0, 16, 0, 0, 0, 0, 21],
  1: [12, 10, 11, 9, 1, 5, 2, 7, 3, 20, 4, 0, 23, 10, 24, 9, 0, 0, 0, 0],
  2: new Array(20).fill(0),
};

const SNAPTONE_FIELD = 0x2000;

/** The manual's defaults in this app's map of the 31 floats (see src/core/globalEq.ts). */
export function seedGlobalEq(): number[] {
  const f = new Array<number>(31).fill(0);
  for (const i of [0, 7, 11, 15, 19, 27]) f[i] = 1;
  f[1] = 19;
  [8, 12, 16, 20].forEach((i, n) => { f[i] = [100, 500, 1000, 5000][n]; });
  for (const i of [2, 9, 13, 17, 21, 29]) f[i] = 0.71;
  f[3] = 1; f[4] = 20; f[5] = 0.71; f[6] = 0;
  f[23] = 1; f[24] = 20000; f[25] = 0.71; f[26] = 0;
  f[28] = 20000;
  f[30] = 50;
  return f.map((v) => Math.fround(v));
}

const IR_SLOTS = 20;
const SNAPTONE_SLOTS = 10;
const IR_SAMPLES = 1024;
/** Decoded bytes per frame of an IR upload. */
const IR_FRAME_BYTES = 120;
/** How long a half-received IR upload keeps the pedal from answering queries. */
const IR_DEAF_MS = 1500;
/** The pedal's confirmation of an upload comes about this long after the last frame. */
const IR_RESULT_DELAY_MS = 150;

export interface FakePedalOptions {
  /** Upload bursts to drop before accepting one, to exercise the retry. */
  dropUploads?: number;
  /** Status the pedal answers an IR upload with; anything but 1 stores nothing. */
  irStatus?: number;
  /** Store a User IR but never confirm it. */
  silentIrResult?: boolean;
  /** Never answer a User IR name query. */
  silentIrNameReads?: boolean;
  /** 1-based numbers of the frames of a User IR upload to lose. */
  dropIrFrames?: Iterable<number>;
  /** User IR slots whose uploads are ignored. */
  irFailSlots?: Iterable<number>;
  /** Status the pedal answers a SnapTone upload with; anything but 1 stores nothing. */
  snapToneStatus?: number;
  /** Store a SnapTone but never confirm it. */
  silentSnapToneResult?: boolean;
  /** Never answer a SnapTone name query. */
  silentSnapToneNameReads?: boolean;
  /** SnapTone slots whose uploads are ignored. */
  snapToneFailSlots?: Iterable<number>;
  /** Ignore every rename (the name stays as it was). */
  ignoreRenames?: boolean;
  /** Never answer a name read once a rename has been received. */
  silentReadsAfterRename?: boolean;
  /** The name the pedal stores for a rename (e.g. upper-cased or truncated). */
  renameStoresAs?: (name: string) => string;
}

export class FakePedal {
  readonly input: { name: string; onmidimessage: MidiHandler } = {
    name: 'GP-200 MIDI 1',
    onmidimessage: null,
  };
  readonly output = {
    name: 'GP-200 MIDI 1',
    send: (data: Uint8Array | number[]) => this.receive(new Uint8Array(data)),
  };
  readonly slots: Uint8Array[];
  current = 0;
  editBuffer: Uint8Array;
  /** Slots the pedal has been asked to read, in order. */
  readonly reads: number[] = [];
  /** Slots that never answer a read. */
  readonly deadSlots = new Set<number>();
  /** Save-commits received, accepted or not. */
  readonly saves: { slot: number; name: string; accepted: boolean }[] = [];
  dropUploads: number;
  /** Slots whose uploads the pedal always ignores, so a write there never lands. */
  readonly failUploadsTo = new Set<number>();

  /** Each mode's 20 action codes, as the pedal holds them. */
  readonly fsTables: Record<0 | 1 | 2, number[]> = {
    0: [...SEED_FS_TABLES[0]], 1: [...SEED_FS_TABLES[1]], 2: [...SEED_FS_TABLES[2]],
  };
  /** The mode the footswitches work in (0 Patch, 1 Stomp, 2 User). */
  activeFsMode: 0 | 1 | 2 = 1;
  /** Every footswitch-code write received, in order; applied=false if dropped. */
  readonly fsWrites: { mode: number; record: number; func: number; applied: boolean }[] = [];
  /** Footswitch-mode writes received. */
  readonly fsModeWrites: { mode: number; applied: boolean }[] = [];
  /** 1-based numbers of the footswitch-code writes to ignore (no change, no echo). */
  readonly dropFsWrites = new Set<number>();
  /** Footswitch-code write number -> the code stored instead of the one sent. */
  readonly garbleFsWrites = new Map<number, number>();
  /** 1-based numbers of the footswitch-mode writes to ignore. */
  readonly dropFsModeWrites = new Set<number>();
  /** The Global EQ as the pedal holds it: 31 floats (float32 values) and the master switch. */
  readonly globalEq: number[] = seedGlobalEq();
  globalEqMaster = true;
  /** Every Global EQ float write received, in order; applied=false if dropped. */
  readonly globalEqWrites: { index: number; value: number; applied: boolean }[] = [];
  /** Every Global EQ master write received (the value sent), in order. */
  readonly globalEqMasterWrites: { on: boolean; applied: boolean }[] = [];
  /** 1-based numbers of the Global EQ float writes to ignore (no change, no echo). */
  readonly dropGlobalEqWrites = new Set<number>();
  /** Global EQ float write number -> the value stored instead of the one sent. */
  readonly garbleGlobalEqWrites = new Map<number, number>();
  /** Ignore every Global EQ master write. */
  dropGlobalEqMaster = false;
  /** State dump requests received, answered or not. */
  stateDumpRequests = 0;
  /** Answer this many state dump requests, then go silent; null = always answer. */
  answerStateDumps: number | null = null;

  /** The 20 User IR slots as the pedal holds them: name, and the flag (1 = never loaded). */
  readonly irSlots: { name: string; flag: number }[] = Array.from(
    { length: IR_SLOTS }, () => ({ name: 'User IR', flag: 1 }),
  );
  /** The samples last stored in each User IR slot. */
  readonly irSamples: Int32Array[] = Array.from({ length: IR_SLOTS }, () => new Int32Array(IR_SAMPLES));
  /** The 10 SnapTone slots: name, flag (1 = never loaded) and the data sum of the slot. */
  readonly snapToneSlots: { name: string; flag: number; sum: number }[] = Array.from(
    { length: SNAPTONE_SLOTS }, () => ({ name: '', flag: 1, sum: 0 }),
  );
  /** The data sum each User IR slot reports (set by an upload; presettable in tests). */
  readonly irSums: number[] = Array.from({ length: IR_SLOTS }, () => 0);
  /** SnapTone slots asked for their name, in order, answered or not. */
  readonly snapToneNameQueries: number[] = [];
  /** Renames received, in order, applied or not. */
  readonly toneRenames: { kind: 'ir' | 'snaptone'; slot: number; name: string }[] = [];
  ignoreRenames: boolean;
  silentReadsAfterRename: boolean;
  renameStoresAs?: (name: string) => string;
  /** Slots asked for their name, in order, answered or not. */
  readonly irNameQueries: number[] = [];
  /** Completed User IR uploads received, accepted or not. */
  readonly irUploads: { slot: number; name: string; accepted: boolean }[] = [];
  /** The blob last stored in each SnapTone slot (8192 byte field). */
  readonly snapToneBlobs: Uint8Array[] = Array.from({ length: SNAPTONE_SLOTS }, () => new Uint8Array(SNAPTONE_FIELD));
  /** Slots asked for their SnapTone name, in order, answered or not. */
  readonly snapToneNameQueries: number[] = [];
  /** Completed SnapTone uploads received, accepted or not. */
  readonly snapToneUploads: { slot: number; name: string; accepted: boolean }[] = [];
  snapToneStatus: number;
  silentSnapToneResult: boolean;
  silentSnapToneNameReads: boolean;
  readonly snapToneFailSlots: Set<number>;
  irStatus: number;
  silentIrResult: boolean;
  silentIrNameReads: boolean;
  readonly dropIrFrames: Set<number>;
  readonly irFailSlots: Set<number>;

  private deafUntil = 0;
  private partial: { length: number; bytes: number[]; ir: boolean; lastAt: number } | null = null;
  private replying = false;
  private noise = 1;

  constructor(options: FakePedalOptions = {}) {
    this.dropUploads = options.dropUploads ?? 0;
    this.irStatus = options.irStatus ?? 1;
    this.silentIrResult = options.silentIrResult ?? false;
    this.silentIrNameReads = options.silentIrNameReads ?? false;
    this.dropIrFrames = new Set(options.dropIrFrames ?? []);
    this.irFailSlots = new Set(options.irFailSlots ?? []);
    this.snapToneStatus = options.snapToneStatus ?? 1;
    this.silentSnapToneResult = options.silentSnapToneResult ?? false;
    this.silentSnapToneNameReads = options.silentSnapToneNameReads ?? false;
    this.snapToneFailSlots = new Set(options.snapToneFailSlots ?? []);
    this.ignoreRenames = options.ignoreRenames ?? false;
    this.silentReadsAfterRename = options.silentReadsAfterRename ?? false;
    this.renameStoresAs = options.renameStoresAs;
    this.slots = Array.from({ length: 256 }, (_, slot) => (
      dumpOf({ ...createDefaultPreset(), patchName: `Patch ${slot}` }, slot)
    ));
    this.editBuffer = this.slots[0].slice();
  }

  /** What `requestMIDIAccess` resolves to with this pedal plugged in. */
  access() {
    return {
      sysexEnabled: true,
      inputs: new Map([['in', this.input]]),
      outputs: new Map([['out', this.output]]),
    };
  }

  nameOf(slot: number): string {
    return SysExCodec.parsePresetFromDecoded(this.slots[slot]).patchName;
  }

  /** Put a patch in a slot, as if it had been saved there earlier. */
  place(slot: number, preset: GP200Preset) {
    this.slots[slot] = dumpOf(preset, slot);
  }

  stored(slot: number): GP200Preset {
    return SysExCodec.parsePresetFromDecoded(this.slots[slot]);
  }

  private emit(frames: Uint8Array[], done?: () => void) {
    frames.forEach((frame, i) => {
      setTimeout(() => {
        this.input.onmidimessage?.({ data: frame });
        if (i === frames.length - 1) done?.();
      }, 2 + i * 2);
    });
  }

  private frames(payload: Uint8Array): Uint8Array[] {
    const out: Uint8Array[] = [];
    for (let off = 0; off < payload.length; off += DEVICE_CHUNK) {
      const part = payload.subarray(off, off + DEVICE_CHUNK);
      const nibbles = SysExCodec.nibbleEncode(part);
      out.push(new Uint8Array([
        ...HEADER, 0x12,
        payload.length & 0x7F, (payload.length >> 7) & 0x7F,
        off & 0x7F, (off >> 7) & 0x7F,
        ...nibbles, 0xF7,
      ]));
    }
    return out;
  }

  private receive(frame: Uint8Array) {
    if (Date.now() < this.deafUntil || frame.length > 256) return;
    const cmd = frame[8];
    const sub = frame[9];
    const length = frame[9] | (frame[10] << 7);
    const offset = frame[11] | (frame[12] << 7);
    const data = SysExCodec.nibbleDecode(frame.slice(13, frame.length - 1));
    const type = data.length >= 2 ? data[0] | (data[1] << 8) : -1;
    // A User IR upload that stopped short leaves the pedal deaf to queries for a while.
    const single = offset === 0 && data.length === length;
    if (single && this.partial?.ir && Date.now() < this.partial.lastAt + IR_DEAF_MS) return;
    // The editor's connect sweep is the same record with a reference payload after the
    // slot and flag; this fake plays a pedal with no User IRs there, so only a query
    // whose payload is all zero past those four bytes is answered.
    if (cmd === 0x11 && single && type === 0x1009 && data.subarray(8, 28).every((byte) => byte === 0)) {
      this.irNameQuery(data);
      return;
    }
    if (cmd === 0x11 && single && type === 0x1012 && data.subarray(8, 28).every((byte) => byte === 0)) {
      this.snapToneNameQuery(data);
      return;
    }
    if (cmd === 0x12 && single && (type === 0x100C || type === 0x1015)) {
      this.rename(type === 0x100C ? 'ir' : 'snaptone', data);
      return;
    }
    const irFrame = cmd === 0x12 && (this.partial?.ir || (offset === 0 && (type === 0x100A || type === 0x1013)));
    if (irFrame && this.dropIrFrames.has(Math.floor(offset / IR_FRAME_BYTES) + 1)) return;
    // Handshake requests, answered by shape rather than content.
    if (cmd === 0x11 && sub === 0x12) return; // enter editor mode: no reply
    if (cmd === 0x11 && sub === 0x0A) {
      this.emit([new Uint8Array([...HEADER, 0x12, 0x0A, ...new Array(23).fill(0), 0xF7])]);
      return;
    }
    if (cmd === 0x11 && sub === 0x1C) return; // no User IRs
    if (cmd === 0x11 && sub === 0x04) {
      if (frame[14] === 0x06) {
        this.stateDumpRequests += 1;
        if (this.answerStateDumps === null || this.stateDumpRequests <= this.answerStateDumps) {
          this.replyStateDump();
        }
      }
      else this.emit([new Uint8Array([...HEADER, 0x12, 0x08, ...new Array(19).fill(0), 0xF7])]);
      return;
    }

    // A message starting at offset 0 replaces any half-received one.
    if (offset === 0) this.partial = { length, bytes: [], ir: irFrame, lastAt: 0 };
    if (!this.partial) return;
    this.partial.bytes.push(...data);
    this.partial.lastAt = Date.now();
    if (this.partial.bytes.length < this.partial.length) return; // still waiting
    const message = new Uint8Array(this.partial.bytes);
    this.partial = null;
    this.act(cmd, message, frame);
  }

  /** The player picks another patch on the pedal itself. */
  stomp(slot: number) {
    this.select(slot);
  }

  /** Forget an unfinished message, as the pedal does after a pause. */
  forgetPartial() {
    this.partial = null;
  }

  /** The decoded state dump: TLV records, zero-padded to the length of a real one. */
  private stateDumpPayload(): Uint8Array {
    const payload = new Uint8Array(846);
    let at = 0;
    const record = (type: number, data: Uint8Array) => {
      payload.set([type & 0xFF, type >> 8, data.length & 0xFF, data.length >> 8], at);
      payload.set(data, at + 4);
      at += 4 + data.length;
    };
    const general = new Uint8Array(72);
    general[4] = this.current;
    general[0x30] = this.activeFsMode;
    general[0x3A] = this.globalEqMaster ? 1 : 0;
    record(0x1007, general);
    for (const [index, name] of [[1, 'Rock'], [2, 'Pop']] as const) {
      const style = new Uint8Array(20);
      style[0] = index;
      style.set([...name].map((char) => char.charCodeAt(0)), 4);
      record(0x000a, style);
    }
    const eq = new Uint8Array(124);
    const eqView = new DataView(eq.buffer);
    this.globalEq.forEach((value, i) => eqView.setFloat32(4 * i, value, true));
    record(0x1004, eq);
    for (const mode of [0, 1, 2] as const) {
      const table = new Uint8Array(40);
      table[0] = mode;
      table.set(this.fsTables[mode], 20);
      record(0x100e, table);
    }
    return payload;
  }

  private replyStateDump() {
    this.emit(this.frames(this.stateDumpPayload()));
  }

  /** A footswitch-code write (0x100f) or footswitch-mode write (0x1008 at word 0x18). */
  private footswitchWrite(message: Uint8Array, frame: Uint8Array): boolean {
    const type = message[0] | (message[1] << 8);
    if (type === 0x100f && message.length === 8) {
      const mode = message[4] | (message[5] << 8);
      const record = message[6];
      const func = message[7];
      const nth = this.fsWrites.length + 1;
      const applied = mode <= 2 && record < 20 && !this.dropFsWrites.has(nth);
      this.fsWrites.push({ mode, record, func, applied });
      if (!applied) return true;
      this.fsTables[mode as 0 | 1 | 2][record] = this.garbleFsWrites.get(nth) ?? func;
      this.emit([frame]);
      return true;
    }
    if (type === 0x1008 && message[4] === 0x18 && message[5] === 0) {
      const mode = message[6];
      const applied = mode <= 2 && !this.dropFsModeWrites.has(this.fsModeWrites.length + 1);
      this.fsModeWrites.push({ mode, applied });
      if (!applied) return true;
      this.activeFsMode = mode as 0 | 1 | 2;
      this.emit([frame]);
      return true;
    }
    return false;
  }

  /** A Global EQ float write (0x1005) or master write (0x1008 at word 0x1E). */
  private globalEqWrite(message: Uint8Array, frame: Uint8Array): boolean {
    const type = message[0] | (message[1] << 8);
    if (type === 0x1005 && message.length === 12) {
      const index = message[4] | (message[5] << 8);
      const value = new DataView(message.buffer, message.byteOffset, message.byteLength).getFloat32(8, true);
      const nth = this.globalEqWrites.length + 1;
      const applied = index < 31 && !this.dropGlobalEqWrites.has(nth);
      this.globalEqWrites.push({ index, value, applied });
      if (!applied) return true;
      this.globalEq[index] = Math.fround(this.garbleGlobalEqWrites.get(nth) ?? value);
      this.emit([frame]);
      return true;
    }
    if (type === 0x1008 && message[4] === 0x1E && message[5] === 0) {
      const on = (message[6] | (message[7] << 8)) !== 0;
      const applied = !this.dropGlobalEqMaster;
      this.globalEqMasterWrites.push({ on, applied });
      if (!applied) return true;
      this.globalEqMaster = on;
      this.emit([frame]);
      return true;
    }
    return false;
  }

  /** The player turns a Global EQ knob on the pedal: the value changes and the pedal tells the app. */
  setGlobalEqOnPedal(index: number, value: number) {
    this.globalEq[index] = Math.fround(value);
    this.emit([SysExCodec.buildGlobalEqWrite(index, value)]);
  }

  private act(cmd: number, message: Uint8Array, frame: Uint8Array) {
    const type = message[0] | (message[1] << 8);
    if (cmd === 0x11) {
      this.reads.push(message[6]);
      // Asked again mid-reply, the pedal drops the second request.
      if (this.replying || this.deadSlots.has(message[6])) return;
      this.replying = true;
      const reply = this.slots[message[6]].slice();
      for (let i = 0; i < 8; i++) {
        this.noise = (this.noise * 73 + 41) & 0xFFFF;
        reply.set([this.noise & 0xFF, this.noise >> 8], NOISE_OFFSET + i * 12);
      }
      this.emit(this.frames(reply), () => { this.replying = false; });
      return;
    }
    if (cmd === 0x12 && type === 0x100A) {
      this.irUpload(message);
      return;
    }
    if (cmd === 0x12 && type === 0x1013) {
      this.snapToneUpload(message);
      return;
    }
    if (type === 0x2003) {
      this.save(message);
      return;
    }
    if (message.length === UPLOAD_LENGTH && message[4] === 1) {
      this.upload(message);
      return;
    }
    if (this.footswitchWrite(message, frame)) return;
    if (this.globalEqWrite(message, frame)) return;
    if (type === 0x1008 && message[4] === 0) {
      this.select(message[6]);
      return;
    }
    this.liveEdit(message);
  }

  private irNameQuery(message: Uint8Array) {
    const slot = message[4] | (message[5] << 8);
    this.irNameQueries.push(slot);
    if (this.silentIrNameReads || slot >= IR_SLOTS) return;
    if (this.silentReadsAfterRename && this.toneRenames.length > 0) return;
    const { name, flag } = this.irSlots[slot];
    this.emit([this.nameReply(0x1009, slot, flag, this.irSums[slot], name)]);
  }

  private snapToneNameQuery(message: Uint8Array) {
    const slot = message[4] | (message[5] << 8);
    this.snapToneNameQueries.push(slot);
    if (this.silentIrNameReads || this.silentSnapToneNameReads || slot >= SNAPTONE_SLOTS) return;
    if (this.silentReadsAfterRename && this.toneRenames.length > 0) return;
    const { name, flag, sum } = this.snapToneSlots[slot];
    this.emit([this.nameReply(0x1012, slot, flag, sum, name)]);
  }

  private nameReply(type: number, slot: number, flag: number, sum: number, name: string): Uint8Array {
    const body = new Uint8Array(24);
    const view = new DataView(body.buffer);
    view.setUint16(0, slot, true);
    view.setUint16(2, flag, true);
    view.setUint32(4, sum >>> 0, true);
    body.set([...name].slice(0, 15).map((char) => char.charCodeAt(0)), 8);
    return this.irRecord(type, body);
  }

  /** A rename record {u16 slot, 2 zero bytes, 16 byte name}: only the name changes, and it is never answered. */
  private rename(kind: 'ir' | 'snaptone', message: Uint8Array) {
    const slot = message[4] | (message[5] << 8);
    let name = '';
    for (let i = 8; i < 24 && message[i] !== 0; i++) name += String.fromCharCode(message[i]);
    this.toneRenames.push({ kind, slot, name });
    const table = kind === 'ir' ? this.irSlots : this.snapToneSlots;
    const entry = table[slot];
    if (this.ignoreRenames || !entry) return;
    entry.name = (this.renameStoresAs ? this.renameStoresAs(name) : name).slice(0, 15);
    if (entry.flag !== 1) entry.flag = 0; // a filled slot stays filled; an empty one keeps its flag
  }

  /** A whole 0x1013 message: checked like the real one, then stored and confirmed. */
  private snapToneUpload(message: Uint8Array) {
    const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
    const slot = view.getUint16(4, true);
    let name = '';
    for (let i = 12; i < 28 && message[i] !== 0; i++) name += String.fromCharCode(message[i]);
    const field = message.subarray(28);
    let sum = 0;
    for (const byte of field) sum += byte;
    const accepted = message.length === 8220 && view.getUint16(2, true) === 8216
      && slot < SNAPTONE_SLOTS && !this.snapToneFailSlots.has(slot) && view.getUint32(8, true) === sum >>> 0;
    this.snapToneUploads.push({ slot, name, accepted });
    if (!accepted) return;
    if (this.snapToneStatus === 1) {
      this.snapToneSlots[slot] = { name, flag: 0, sum: sum >>> 0 };
      this.snapToneBlobs[slot] = field.slice();
    }
    if (this.silentSnapToneResult) return;
    const body = new Uint8Array(8);
    body.set([slot & 0xFF, slot >> 8, this.snapToneStatus & 0xFF, this.snapToneStatus >> 8]);
    setTimeout(() => this.emit([this.irRecord(0x1014, body)]), IR_RESULT_DELAY_MS);
  }

  private irRecord(type: number, body: Uint8Array): Uint8Array {
    const record = new Uint8Array(4 + body.length);
    record.set([type & 0xFF, type >> 8, body.length & 0xFF, body.length >> 8]);
    record.set(body, 4);
    return SysExCodec.buildFrame(0x12, record);
  }

  /** A whole 0x100a message: checked like the real one, then stored and confirmed. */
  private irUpload(message: Uint8Array) {
    const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
    const slot = view.getUint16(4, true);
    let name = '';
    for (let i = 12; i < 28 && message[i] !== 0; i++) name += String.fromCharCode(message[i]);
    const pcm = message.subarray(28);
    let sum = 0;
    for (const byte of pcm) sum += byte;
    const accepted = message.length === 4124 && view.getUint16(2, true) === 4120
      && slot < IR_SLOTS && !this.irFailSlots.has(slot) && view.getUint32(8, true) === sum >>> 0;
    this.irUploads.push({ slot, name, accepted });
    if (!accepted) return;
    const stored = this.irStatus === 1;
    if (stored) {
      this.irSlots[slot] = { name, flag: 0 };
      this.irSums[slot] = sum >>> 0;
      this.irSamples[slot] = new Int32Array(IR_SAMPLES).map((_, i) => view.getInt32(28 + 4 * i, true));
    }
    if (this.silentIrResult) return;
    const body = new Uint8Array(8);
    body.set([slot & 0xFF, slot >> 8, this.irStatus & 0xFF, this.irStatus >> 8]);
    setTimeout(() => this.emit([this.irRecord(0x100B, body)]), IR_RESULT_DELAY_MS);
  }

  private save(message: Uint8Array) {
    const slot = message[4];
    let name = '';
    for (let i = 8; i < 24 && message[i] !== 0; i++) name += String.fromCharCode(message[i]);
    const accepted = (message[6] | (message[7] << 8)) !== 0;
    this.saves.push({ slot, name, accepted });
    if (!accepted) return;
    const stored = this.editBuffer.slice();
    stored.fill(0, 28, 44);
    stored.set(message.subarray(8, 24), 28);
    this.store(slot, stored);
    if (slot === this.current) this.editBuffer = this.slots[slot].slice();
  }

  private upload(message: Uint8Array) {
    this.deafUntil = Date.now() + 700;
    if (this.dropUploads > 0) {
      this.dropUploads -= 1;
      return;
    }
    const slot = message[6];
    if (message[12] !== slot || this.failUploadsTo.has(slot)) return;
    this.store(slot, message.slice(8));
  }

  private store(slot: number, dump: Uint8Array) {
    const stored = dump.slice();
    stored.set([0x00, 0x00, 0x04, 0x00, 0x01, 0x00, slot, 0x00]);
    stored[12] = slot;
    stored[104] = slot;
    this.slots[slot] = stored;
  }

  private select(slot: number) {
    if (slot !== this.current) {
      this.current = slot;
      this.editBuffer = this.slots[slot].slice();
    }
    // The pedal echoes the change, then re-reports the blocks' states.
    this.emit([SysExCodec.buildPresetChange(slot)]);
  }

  private liveEdit(message: Uint8Array) {
    const type = message[8] | (message[9] << 8);
    if (type === 0x0006 && message[12] === 0) this.editBuffer[16] = message[14];
    if (type === 0x000F) {
      const record = 0x460 - 0x28 + message[12] * 12 + 4;
      this.editBuffer[record + 4] = message[16];
      this.editBuffer[record + 5] = message[17];
    }
  }
}
