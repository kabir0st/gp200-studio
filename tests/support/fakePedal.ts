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

export interface FakePedalOptions {
  /** Upload bursts to drop before accepting one, to exercise the retry. */
  dropUploads?: number;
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
  /** State dump requests received, answered or not. */
  stateDumpRequests = 0;
  /** Answer this many state dump requests, then go silent; null = always answer. */
  answerStateDumps: number | null = null;

  private deafUntil = 0;
  private partial: { length: number; bytes: number[] } | null = null;
  private replying = false;
  private noise = 1;

  constructor(options: FakePedalOptions = {}) {
    this.dropUploads = options.dropUploads ?? 0;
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

    const length = frame[9] | (frame[10] << 7);
    const offset = frame[11] | (frame[12] << 7);
    const data = SysExCodec.nibbleDecode(frame.slice(13, frame.length - 1));
    if (offset === 0 && !this.partial) this.partial = { length, bytes: [] };
    if (!this.partial) return;
    this.partial.bytes.push(...data);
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
    record(0x1007, general);
    for (const [index, name] of [[1, 'Rock'], [2, 'Pop']] as const) {
      const style = new Uint8Array(20);
      style[0] = index;
      style.set([...name].map((char) => char.charCodeAt(0)), 4);
      record(0x000a, style);
    }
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
    if (type === 0x2003) {
      this.save(message);
      return;
    }
    if (message.length === UPLOAD_LENGTH && message[4] === 1) {
      this.upload(message);
      return;
    }
    if (this.footswitchWrite(message, frame)) return;
    if (type === 0x1008 && message[4] === 0) {
      this.select(message[6]);
      return;
    }
    this.liveEdit(message);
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
