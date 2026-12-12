// Simulated GP-150 / GP-180 for tests and offline development. Pure TypeScript, no DOM.
//
// Ported, with thanks, from VLTN-Tone-Studio's gp150/lib/mock-device.mjs (GPL-3.0). It answers like the pedal in the
// USB captures of majabojarska/Valeton-GP180-Rev-Eng (GPL-3.0): hello reply, an ACK for every message, replies with the
// same command, P=09 after a preset write, the edit buffer pushed when a preset is selected. Unlike VLTN's, its 200
// presets are made by our own code (a seeded pseudo-random generator: names "Sim 001"..., invented effect ids and
// parameter values), not from any effect catalog. It has never been compared with a real GP-150 or GP-180; it only
// shows that our code agrees with itself and with those captures.

import {
  CMD,
  CONTROL,
  EDIT_BUFFER,
  P,
  PARAM_COUNT,
  SLOTS,
  type ByteSource,
  type Bytes,
  type DecodedMessage,
  decodeFrame,
  decodeMessage,
  encodeControl,
  encodeMessage,
  nameField,
  nextSeq,
  packetize,
  readF32,
  readU16,
  readU32,
  Reassembler,
  toBytes,
  u16le,
  u32le,
} from './protocol';
import {
  type ChecksumSeeds,
  type Gp1x0Model,
  OFFSET,
  PRST_CHECKSUM_SEEDS,
  applyPatchEdits,
  blankPrst,
  forImport,
  normalize,
  parsePrst,
} from './prst';
import type { Gp1x0Transport } from './session';

export interface MockPedalOptions {
  model?: Gp1x0Model;
  /** Pause before each frame the pedal sends. */
  latencyMs?: number;
  /** Seed of the pseudo-random generator that builds the bank. */
  seed?: number;
  /** Checksum seeds; the generated presets carry a checksum stamped for the model. */
  seeds?: ChecksumSeeds;
}

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Small seeded generator (mulberry32): the same seed always gives the same bank. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Invented model id of the simulator: a class byte per module, then a counter. Not a real Valeton id. */
const simFxid = (block: number, n: number): number => (((0x40 + block) << 24) | (n & 0xffff)) >>> 0;

export class MockPedal {
  readonly model: Gp1x0Model;
  /** 200 preset files, by slot */
  presets: Bytes[] = [];
  editBuffer: Bytes;
  activeSlot = 0;
  modified = false;
  /** Every logical message the host sent, decoded */
  received: DecodedMessage[] = [];
  /** Host messages not to ACK (fault injection): count */
  dropAcks = 0;
  /** When true a preset write is ACKed and answered with "done" but does not stick (a read-back shows the old preset). */
  failWrites = false;
  firmwareField: Bytes;
  #seeds: ChecksumSeeds;
  #latencyMs: number;
  #rx = new Reassembler();
  #seq = 1;
  #listener: (bytes: Uint8Array) => void = () => {};

  constructor(opts: MockPedalOptions = {}) {
    this.model = opts.model ?? 'gp150';
    this.#latencyMs = opts.latencyMs ?? 0;
    this.#seeds = opts.seeds ?? PRST_CHECKSUM_SEEDS;
    this.firmwareField = Uint8Array.from([0x56, 0x73, 0x69, 0x6d, 0, 0, 0, 0]); // "Vsim"
    const rand = seededRandom((opts.seed ?? 1) + (this.model === 'gp180' ? 180 : 150));
    for (let slot = 0; slot < SLOTS.PRESETS; slot++) this.presets.push(this.#generate(slot, rand));
    this.editBuffer = this.presets[0]?.slice() ?? blankPrst();
  }

  /** The name the port would have (the host's port name), without the simulated suffix. */
  get portName(): string {
    return this.model === 'gp180' ? 'GP-180' : 'GP-150';
  }

  /** A preset of invented content: some modules switched on, with invented model ids and parameter values. */
  #generate(slot: number, rand: () => number): Bytes {
    const blocks: Record<number, { enabled: boolean; fxid: number; params: Record<number, number> }> = {};
    for (const index of [0, 2, 4, 5, 6, 8, 9, 10]) {
      const params: Record<number, number> = {};
      for (let p = 0; p < 6; p++) params[p] = Math.round(rand() * 1000) / 10;
      blocks[index] = { enabled: rand() < 0.6, fxid: simFxid(index, Math.floor(rand() * 20)), params };
    }
    return applyPatchEdits(
      blankPrst(slot, `Sim ${String(slot + 1).padStart(3, '0')}`),
      { blocks, tempo: 60 + Math.floor(rand() * 120), volume: 30 + Math.floor(rand() * 40), footswitches: [[2], [9], [10]] },
      this.model,
      this.#seeds,
    );
  }

  /** The host side of the connection. */
  transport(): Gp1x0Transport {
    return {
      name: `${this.portName} (simulated)`,
      send: (bytes) => void this.#receive(toBytes(bytes)),
      onMessage: (cb) => {
        this.#listener = cb;
      },
      close: () => {},
    };
  }

  async #out(bytes: Bytes): Promise<void> {
    if (this.#latencyMs) await delay(this.#latencyMs);
    this.#listener(bytes);
  }

  /** Send one message to the host (packets numbered from 1). */
  async #push(msg: Bytes): Promise<void> {
    const seq = this.#seq;
    this.#seq = nextSeq(seq);
    for (const p of packetize(msg, seq, false)) await this.#out(p);
  }

  /** Reply / report: [cmd][len][data] (`len` = data length unless given). */
  #record(cmd: number, data: ByteSource, len: number = data.length, p: number = P.QUERY): Bytes {
    return encodeMessage({ p, cmd, payload: [...u16le(cmd), ...u16le(len), ...Array.from(data)] });
  }

  async #receive(bytes: Bytes): Promise<void> {
    const f = decodeFrame(bytes);
    if (!f) return;
    if (f.kind === 'control') {
      if (f.type === CONTROL.HELLO) await this.#out(encodeControl({ type: CONTROL.HELLO_REPLY, arg: f.arg }));
      return;
    }
    const done = this.#rx.push(f);
    if (!done) return;
    const msg = decodeMessage(done.bytes);
    if (!msg || !msg.crcOk) return;
    this.received.push(msg);
    if (this.dropAcks > 0) {
      this.dropAcks--;
      return;
    }
    await this.#out(encodeControl({ type: CONTROL.ACK, seq: done.seq }));
    await this.#handle(msg);
  }

  async #handle(msg: DecodedMessage): Promise<void> {
    const d = msg.payload.subarray(4);
    if (msg.p === P.QUERY) return this.#answer(msg.cmd, d);
    if (msg.p === P.UPLOAD) return this.#upload(msg);
    if (msg.p !== P.SET) return;
    switch (msg.cmd) {
      case CMD.PARAM: {
        this.editBuffer = applyPatchEdits(this.editBuffer, { blocks: { [d[8] ?? 0]: { params: { [d[9] ?? 0]: readF32(d, 4) } } } });
        return this.#edited();
      }
      case CMD.BLOCK_ON:
        this.editBuffer = applyPatchEdits(this.editBuffer, { blocks: { [d[0] ?? 0]: { enabled: d[1] === 1 } } });
        return this.#edited();
      case CMD.MODEL: {
        const fxid = readU32(d, 0);
        const block = readU32(d, 4);
        const params: Record<number, number> = {};
        for (let p = 0; p < PARAM_COUNT; p++) params[p] = p === 0 ? 50 : 0;
        this.editBuffer = applyPatchEdits(this.editBuffer, { blocks: { [block]: { fxid, params } } });
        return this.#edited();
      }
      case CMD.PATCH_SETTINGS: {
        const b = this.editBuffer.slice();
        b.set(d.subarray(0, 80), OFFSET.SETTINGS + 4);
        this.editBuffer = b;
        return this.#edited();
      }
      case CMD.KNOBS:
        this.editBuffer = applyPatchEdits(this.editBuffer, {
          knobs: Object.fromEntries([0, 1, 2].map((k) => [k, { target: readU32(d, 4 * k), param: 0 }])),
        });
        return this.#edited();
      case CMD.CTRL: {
        const b = this.editBuffer.slice();
        b.set(d.subarray(0, 36), OFFSET.CTRL + 4);
        this.editBuffer = b;
        return this.#edited();
      }
      default:
    }
  }

  async #edited(): Promise<void> {
    if (this.modified) return;
    this.modified = true;
    await this.#push(this.#record(CMD.PATCH_STATE, u32le(1)));
  }

  async #answer(cmd: number, args: Bytes): Promise<void> {
    switch (cmd) {
      case CMD.STATE:
        return this.#push(this.#record(cmd, u32le(1), 8));
      case CMD.DEVICE_ID:
        return this.#push(this.#record(cmd, new Array<number>(132).fill(0)));
      case CMD.GLOBALS: {
        const data = [...this.firmwareField];
        while (data.length < 396) data.push(0);
        return this.#push(this.#record(cmd, data));
      }
      case CMD.PRESET_NAMES:
        return this.#push(this.#record(cmd, this.presets.flatMap((p, slot) => [...u32le(slot), ...nameField(parsePrst(p).name)])));
      case CMD.PATCH: {
        const slot = readU16(args, 0);
        const select = args[2] === 0;
        if (slot === EDIT_BUFFER) return this.#push(this.#patch(this.editBuffer));
        const stored = this.presets[slot];
        if (!stored) return;
        if (!select) return this.#push(this.#patch(stored));
        this.#select(slot);
        await this.#push(this.#patch(this.editBuffer));
        return;
      }
      default:
    }
  }

  #patch(prst: Bytes): Bytes {
    return encodeMessage({ p: P.QUERY, cmd: CMD.PATCH, payload: prst });
  }

  #select(slot: number): void {
    this.activeSlot = slot;
    this.editBuffer = (this.presets[slot] ?? this.editBuffer).slice();
    this.modified = false;
  }

  async #upload(msg: DecodedMessage): Promise<void> {
    if (msg.cmd !== CMD.PATCH) return;
    const prst = normalize(msg.payload);
    const slot = parsePrst(prst).slot;
    if (slot < SLOTS.PRESETS && !this.failWrites) this.presets[slot] = prst;
    await this.#push(this.#record(CMD.PATCH, [0, 0, 0, 0], 4, P.DONE));
  }

  // ----------------------------------------------------------------------------------------- pedal-side actions

  /** Turn a knob on the pedal: the param report the pedal sends. */
  async turnKnob(block: number, param: number, value: number): Promise<void> {
    const fxid = parsePrst(this.editBuffer).blocks[block]?.fxid ?? 0;
    this.editBuffer = applyPatchEdits(this.editBuffer, { blocks: { [block]: { params: { [param]: value } } } });
    const data = new Uint8Array(12);
    const view = new DataView(data.buffer);
    view.setUint32(0, fxid, true);
    view.setFloat32(4, value, true);
    data[8] = block;
    data[9] = param;
    await this.#push(this.#record(CMD.PARAM, data));
    await this.#edited();
  }

  /** Switch a module with its footswitch. */
  async switchBlock(block: number, on: boolean): Promise<void> {
    this.editBuffer = applyPatchEdits(this.editBuffer, { blocks: { [block]: { enabled: on } } });
    await this.#push(this.#record(CMD.BLOCK_ON, [block, on ? 1 : 0, 0, 0]));
    await this.#edited();
  }

  /** Select a preset on the pedal: the edited flag and the new edit buffer. */
  async selectOnPedal(slot: number): Promise<void> {
    this.#select(slot);
    await this.#push(this.#record(CMD.PATCH_STATE, u32le(0)));
    await this.#push(this.#patch(this.editBuffer));
  }

  /** Save the edit buffer into `slot` on the pedal: the saved event and the name list. */
  async saveOnPedal(slot: number = this.activeSlot): Promise<void> {
    this.presets[slot] = applyPatchEdits(this.editBuffer, { slot });
    this.modified = false;
    const name = parsePrst(this.presets[slot] ?? this.editBuffer).name;
    await this.#push(this.#record(CMD.PATCH_STATE, u32le(0)));
    await this.#push(encodeMessage({ p: P.EVENT, t: 0x10, cmd: CMD.SAVED, payload: [...u32le(slot), ...nameField(name), 0, 0, 0, 0] }));
    await this.#answer(CMD.PRESET_NAMES, new Uint8Array(0));
  }

  /** Stored preset with the import's length field, as Suite would send it (tests). */
  importFile(slot: number): Bytes {
    return forImport(this.presets[slot] ?? blankPrst(slot), slot);
  }
}
