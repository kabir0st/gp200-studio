// GP-150 / GP-180 session over any MIDI transport ({ name, send, onMessage, close }). Pure TypeScript, no DOM.
//
// Ported, with thanks, from VLTN-Tone-Studio's gp150/lib/session.mjs (GPL-3.0), which follows the flow in the USB
// captures of majabojarska/Valeton-GP180-Rev-Eng (GPL-3.0): hello, then one request at a time; the pedal ACKs every
// message we send (ACK seq = our message number) and we ACK every message it completes. A query is answered with the
// same command, an upload with P=09. Lost packets are asked for again with a resend request. Checked only against
// those captures and our simulator (mockPedal.ts), NOT on a real GP-150 or GP-180.
//
// Safety: requests are serialized; the codec refuses the factory reset; memory writes need { confirm: true }, are
// checked to fit the model the session was made for, and are verified by reading back. User IR / SnapTone uploads,
// global settings and the Global EQ are not part of this port.

import {
  CHUNK,
  CMD,
  CONTROL,
  EDIT_BUFFER,
  P,
  SLOTS,
  ack,
  type Bytes,
  type ByteSource,
  decodeBlockOn,
  decodeChain,
  decodeFirmware,
  decodeFrame,
  decodeMessage,
  decodeModel,
  decodeParam,
  decodePresetNames,
  decodeSaved,
  type DecodedMessage,
  hello,
  importPatch,
  nextSeq,
  packetize,
  query,
  readPatch,
  readU32,
  Reassembler,
  resendRequest,
  setBlockOn,
  setModel,
  setParam,
  toBytes,
} from './protocol';
import {
  type ChecksumSeeds,
  type Gp1x0Model,
  PRST_CHECKSUM_SEEDS,
  applyPatchEdits,
  forImport,
  imagesMatch,
  isGp1x0Prst,
  misfit,
  normalize,
  parsePrst,
} from './prst';

export interface Gp1x0Transport {
  name: string;
  send(bytes: Uint8Array): void;
  onMessage(cb: (bytes: Uint8Array) => void): void;
  close(): void | Promise<void>;
}

export interface Gp1x0Timing {
  /** Pause between the packets of one message */
  frameGapMs: number;
  /** Wait for the pedal's hello reply */
  helloTimeoutMs: number;
  /** Wait for the ACK of a message */
  ackTimeoutMs: number;
  /** Wait for a reply after the ACK */
  replyTimeoutMs: number;
  /** Wait for the P=09 result of a preset write */
  uploadTimeoutMs: number;
  /** Times a message is sent again when no ACK comes */
  resends: number;
}

export const DEFAULT_TIMING: Readonly<Gp1x0Timing> = Object.freeze({
  frameGapMs: 2,
  helloTimeoutMs: 1500,
  ackTimeoutMs: 1000,
  replyTimeoutMs: 3000,
  uploadTimeoutMs: 10000,
  resends: 2,
});

export type Gp1x0ErrorCode = 'timeout' | 'closed' | 'unsafe' | 'verify';

export class Gp1x0Error extends Error {
  readonly code: Gp1x0ErrorCode;
  constructor(code: Gp1x0ErrorCode, message: string) {
    super(message);
    this.name = 'Gp1x0Error';
    this.code = code;
  }
}

export type Gp1x0Event =
  | { kind: 'saved'; slot: number; name: string }
  | { kind: 'param'; fxid: number; value: number; block: number; param: number }
  | { kind: 'block'; block: number; enabled: boolean }
  | { kind: 'model'; fxid: number; block: number }
  | { kind: 'chain'; chain: number[] }
  | { kind: 'modified'; modified: boolean }
  | { kind: 'patchSettings'; tempo: number; volume: number; namMode: number }
  | { kind: 'patch'; prst: Bytes }
  | { kind: 'patchRecord'; cmd: number }
  | { kind: 'names'; names: { slot: number; name: string }[] }
  /** A frame that failed its check, or a non-SysEx MIDI message */
  | { kind: 'badframe'; data: Bytes }
  | { kind: 'midi'; data: Bytes };

export interface WriteOptions {
  confirm?: boolean;
  /** false skips reading the slot back (verified is then false). */
  verify?: boolean;
  onProgress?: (done: number, total: number) => void;
}

export interface Gp1x0SessionOptions {
  /** The pedal this session talks to; a patch image that doesn't fit it is never written. */
  model: Gp1x0Model;
  timing?: Partial<Gp1x0Timing>;
  log?: (dir: 'tx' | 'rx', bytes: Uint8Array, info?: unknown) => void;
  /** Checksum seeds (see prst.ts); the default table holds the real ones. */
  seeds?: ChecksumSeeds;
}

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const needConfirm = (opts: WriteOptions | undefined, what: string): void => {
  if (opts?.confirm !== true) throw new Gp1x0Error('unsafe', `${what} changes the pedal's memory and needs { confirm: true }`);
};
const checkSlot = (slot: number, count: number, what: string): void => {
  if (!Number.isInteger(slot) || slot < 0 || slot >= count) throw new RangeError(`${what} ${slot} is outside 0..${count - 1}`);
};

interface Waiter {
  match: (m: DecodedMessage) => boolean;
  resolve: (m: DecodedMessage) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
  arm: () => void;
  cancel: () => void;
}

export class Gp1x0Session {
  readonly model: Gp1x0Model;
  #transport: Gp1x0Transport;
  #timing: Gp1x0Timing;
  #seeds: ChecksumSeeds;
  #log: NonNullable<Gp1x0SessionOptions['log']>;
  #seq = 0;
  #rx = new Reassembler();
  /** our messages by seq, kept for the pedal's resend requests */
  #sent = new Map<number, ByteSource>();
  #acks = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();
  #waiters: Waiter[] = [];
  #helloWaiter: (() => void) | null = null;
  #queue: Promise<unknown> = Promise.resolve();
  #closed = false;
  #firmware: string | null = null;
  #currentSlot: number | null = null;
  #modified = false;
  #listeners = new Set<(e: Gp1x0Event) => void>();

  constructor(transport: Gp1x0Transport, opts: Gp1x0SessionOptions) {
    this.model = opts.model;
    this.#transport = transport;
    this.#timing = { ...DEFAULT_TIMING, ...opts.timing };
    this.#seeds = opts.seeds ?? PRST_CHECKSUM_SEEDS;
    this.#log = opts.log ?? (() => {});
    transport.onMessage((bytes) => this.#receive(toBytes(bytes)));
  }

  get transportName(): string {
    return this.#transport.name;
  }
  get firmware(): string | null {
    return this.#firmware;
  }
  get currentSlot(): number | null {
    return this.#currentSlot;
  }
  /** The pedal's "edited" flag of the active preset (0x3070). */
  get modified(): boolean {
    return this.#modified;
  }
  get slotCount(): number {
    return SLOTS.PRESETS;
  }

  /** Listen to what the pedal reports on its own (knob turns, footswitches, saves). Returns the way to stop. */
  subscribe(cb: (e: Gp1x0Event) => void): () => void {
    this.#listeners.add(cb);
    return () => void this.#listeners.delete(cb);
  }

  /** Run `fn` with the session to itself (requests never interleave). */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(fn, fn);
    this.#queue = run.catch(() => {});
    return run;
  }

  async close(): Promise<void> {
    this.#closed = true;
    for (const w of this.#waiters.splice(0)) w.reject(new Gp1x0Error('closed', 'The connection was closed'));
    for (const a of this.#acks.values()) a.reject(new Gp1x0Error('closed', 'The connection was closed'));
    this.#acks.clear();
    await this.#transport.close();
  }

  // ----------------------------------------------------------------------------------------- receive

  #emit(e: Gp1x0Event): void {
    for (const cb of [...this.#listeners]) cb(e);
  }

  #raw(bytes: Bytes): void {
    this.#log('tx', bytes);
    this.#transport.send(bytes);
  }

  #receive(bytes: Bytes): void {
    if (bytes[0] !== 0xf0) {
      this.#emit({ kind: 'midi', data: bytes });
      return;
    }
    const f = decodeFrame(bytes);
    if (!f) {
      this.#log('rx', bytes);
      this.#emit({ kind: 'badframe', data: bytes });
      return;
    }
    if (f.kind === 'control') {
      this.#log('rx', bytes, { control: f.type, seq: f.seq });
      if (f.type === CONTROL.ACK) this.#acks.get(f.seq)?.resolve();
      else if (f.type === CONTROL.HELLO_REPLY) this.#helloWaiter?.();
      else if (f.type === CONTROL.RESEND) this.#resend(f.seq, f.extra);
      return;
    }
    const before = this.#rx.pending(f.seq);
    if (before && f.offset > before.offset) {
      // A packet went missing: ask for it again (the pedal sends the rest after it).
      this.#raw(resendRequest(f.seq, f.index - 1, before.offset, Math.min(CHUNK, before.total - before.offset)));
    }
    const done = this.#rx.push(f);
    if (!done) {
      this.#log('rx', bytes);
      return;
    }
    const msg = decodeMessage(done.bytes);
    this.#log('rx', bytes, msg ?? undefined);
    this.#raw(ack(done.seq));
    if (!msg || !msg.crcOk) return;
    const i = this.#waiters.findIndex((w) => w.match(msg));
    if (i >= 0) {
      const [w] = this.#waiters.splice(i, 1);
      if (w) {
        if (w.timer) clearTimeout(w.timer);
        this.#track(msg);
        w.resolve(msg);
      }
      return;
    }
    this.#track(msg);
    const event = this.#toEvent(msg);
    if (event) this.#emit(event);
  }

  /** Keep the state the session reports (edited flag, firmware). */
  #track(msg: DecodedMessage): void {
    const d = msg.payload.subarray(4);
    if (msg.cmd === CMD.PATCH_STATE && msg.p === P.QUERY && d.length >= 4) this.#modified = readU32(d, 0) === 1;
    else if (msg.cmd === CMD.GLOBALS && msg.p === P.QUERY) this.#firmware = decodeFirmware(msg.payload) || this.#firmware;
  }

  #toEvent(msg: DecodedMessage): Gp1x0Event | null {
    if (msg.p === P.EVENT && msg.cmd === CMD.SAVED) return { kind: 'saved', ...decodeSaved(msg.payload) };
    if (msg.p !== P.QUERY) return null;
    const d = msg.payload.subarray(4);
    switch (msg.cmd) {
      case CMD.PARAM:
        return { kind: 'param', ...decodeParam(msg.payload) };
      case CMD.BLOCK_ON:
        return { kind: 'block', ...decodeBlockOn(msg.payload) };
      case CMD.MODEL:
        return { kind: 'model', ...decodeModel(msg.payload) };
      case CMD.CHAIN:
        return { kind: 'chain', chain: decodeChain(msg.payload) };
      case CMD.PATCH_STATE:
        return { kind: 'modified', modified: this.#modified };
      case CMD.PATCH_SETTINGS:
        return {
          kind: 'patchSettings',
          tempo: (d[0] ?? 0) | ((d[1] ?? 0) << 8),
          volume: (d[2] ?? 0) | ((d[3] ?? 0) << 8),
          namMode: (d[6] ?? 0) | ((d[7] ?? 0) << 8),
        };
      case CMD.PATCH: {
        // The pedal pushes the edit buffer when another preset becomes active.
        if (!isGp1x0Prst(msg.payload)) return null;
        const prst = normalize(msg.payload);
        const slot = readU32(prst, 4);
        if (slot < SLOTS.PRESETS) this.#currentSlot = slot;
        return { kind: 'patch', prst };
      }
      case CMD.KNOBS:
      case CMD.EXP:
      case CMD.CTRL:
        return { kind: 'patchRecord', cmd: msg.cmd };
      case CMD.PRESET_NAMES:
        return { kind: 'names', names: decodePresetNames(msg.payload).map((e) => ({ slot: e.slot, name: e.name })) };
      default:
        return null;
    }
  }

  /** The pedal lost part of one of our messages: send that part again. */
  #resend(seq: number, extra: Bytes): void {
    const msg = this.#sent.get(seq);
    if (!msg || extra.length < 6) return;
    const offset = (extra[2] ?? 0) | ((extra[3] ?? 0) << 7);
    const p = packetize(msg, seq, true).find((_, i) => i * CHUNK === offset);
    if (p) this.#raw(p);
  }

  // ----------------------------------------------------------------------------------------- send

  /** Send one logical message and wait for its ACK (sent again up to `resends` times). */
  async #send(msg: Bytes): Promise<number> {
    if (this.#closed) throw new Gp1x0Error('closed', 'The connection was closed');
    const seq = this.#seq;
    this.#seq = nextSeq(seq);
    this.#sent.set(seq, msg);
    if (this.#sent.size > 8) {
      const oldest = this.#sent.keys().next();
      if (!oldest.done) this.#sent.delete(oldest.value);
    }
    const packets = packetize(msg, seq, true);
    for (let attempt = 0; ; attempt++) {
      const acked = new Promise<void>((resolve, reject) => this.#acks.set(seq, { resolve, reject }));
      // A transport can reject a send, or close during a frame gap before we await its ACK.
      void acked.catch(() => {});
      let timer: ReturnType<typeof setTimeout> | undefined;
      let ok: boolean;
      try {
        for (let i = 0; i < packets.length; i++) {
          if (i && this.#timing.frameGapMs) await delay(this.#timing.frameGapMs);
          const packet = packets[i];
          if (!packet) continue;
          this.#transport.send(packet);
          this.#log('tx', packet, i === packets.length - 1 ? decodeMessage(msg) : undefined);
        }
        const timeout = new Promise<boolean>((r) => {
          timer = setTimeout(() => r(false), this.#timing.ackTimeoutMs);
        });
        ok = await Promise.race([acked.then(() => true), timeout]);
      } finally {
        clearTimeout(timer);
        this.#acks.delete(seq);
      }
      if (ok) return seq;
      if (attempt >= this.#timing.resends) throw new Gp1x0Error('timeout', "The pedal didn't acknowledge a message");
    }
  }

  /** Register a reply waiter before sending, so a fast reply can't slip past. */
  #expect(match: (m: DecodedMessage) => boolean, timeoutMs: number, what: string): { waiter: Waiter; promise: Promise<DecodedMessage> } {
    let waiter!: Waiter;
    const promise = new Promise<DecodedMessage>((resolve, reject) => {
      waiter = {
        match,
        resolve,
        reject,
        timer: null,
        arm: () => {
          // Already answered (the reply came with the ACK) or cancelled: no timer.
          if (!this.#waiters.includes(waiter)) return;
          waiter.timer = setTimeout(() => {
            const i = this.#waiters.indexOf(waiter);
            if (i >= 0) this.#waiters.splice(i, 1);
            reject(new Gp1x0Error('timeout', `The pedal didn't answer (${what})`));
          }, timeoutMs);
        },
        cancel: () => {
          const i = this.#waiters.indexOf(waiter);
          if (i >= 0) this.#waiters.splice(i, 1);
          if (waiter.timer) clearTimeout(waiter.timer);
        },
      };
      this.#waiters.push(waiter);
    });
    return { waiter, promise };
  }

  async #request(msg: Bytes, match: (m: DecodedMessage) => boolean, what: string, timeoutMs: number = this.#timing.replyTimeoutMs): Promise<DecodedMessage> {
    const { waiter, promise } = this.#expect(match, timeoutMs, what);
    try {
      await this.#send(msg);
    } catch (e) {
      waiter.cancel();
      // The waiter's promise is never read after this; keep it from reporting an unhandled rejection.
      void promise.catch(() => {});
      throw e;
    }
    waiter.arm();
    return promise;
  }

  /** Query `cmd` and return its reply. */
  #query(cmd: number, what: string): Promise<DecodedMessage> {
    return this.#request(query(cmd), (m) => m.p === P.QUERY && m.cmd === cmd, what);
  }

  /** Send a set (no reply beyond the ACK). */
  #set(msg: Bytes): Promise<number> {
    return this.exclusive(() => this.#send(msg));
  }

  // ----------------------------------------------------------------------------------------- reads

  /** Hello, the pedal's state, its settings reply (for the firmware string). */
  connect(): Promise<{ firmware: string }> {
    return this.exclusive(async () => {
      let ok = false;
      for (let attempt = 0; attempt <= this.#timing.resends && !ok; attempt++) {
        ok = await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), this.#timing.helloTimeoutMs);
          this.#helloWaiter = () => {
            clearTimeout(timer);
            resolve(true);
          };
          this.#raw(hello());
        });
      }
      this.#helloWaiter = null;
      if (!ok) throw new Gp1x0Error('timeout', "The pedal didn't answer the connection request");
      await this.#query(CMD.STATE, 'state');
      await this.#query(CMD.GLOBALS, 'settings');
      return { firmware: this.#firmware ?? '' };
    });
  }

  readPresetNames(): Promise<{ slot: number; name: string }[]> {
    return this.exclusive(async () =>
      decodePresetNames((await this.#query(CMD.PRESET_NAMES, 'preset names')).payload).map((e) => ({ slot: e.slot, name: e.name })),
    );
  }

  /**
   * Read a preset and wait for its own reply. The pedal also pushes a PATCH message of the same shape whenever its
   * active preset changes (footswitch, Program Change), so a stored read or select (slot < 200) takes only the message
   * whose slot field (u32 at offset 4 of the body) is the slot it asked for. Anything else stays a push. If matching
   * times out, retry once with any valid PATCH, as older firmware may not provide the expected reply; the parsed
   * preset must still belong to the requested slot, so a push from another slot is never returned as this one. The
   * edit buffer (slot 0xFFFF) accepts any valid preset body: a push is the current edit buffer too.
   */
  async #readPatch(slot: number, select: boolean): Promise<Bytes> {
    const validPatch = (m: DecodedMessage): boolean => m.p === P.QUERY && m.cmd === CMD.PATCH && isGp1x0Prst(m.payload);
    const stored = slot < SLOTS.PRESETS;
    const isReply = (m: DecodedMessage): boolean => validPatch(m) && (!stored || readU32(m.payload, 4) === slot);
    let reply: DecodedMessage;
    try {
      reply = await this.#request(readPatch(slot, select), isReply, 'preset');
    } catch (error) {
      if (!stored || !(error instanceof Gp1x0Error) || error.code !== 'timeout' || this.#closed) throw error;
      reply = await this.#request(readPatch(slot, select), validPatch, 'preset fallback');
    }
    const prst = normalize(reply.payload);
    if (stored && parsePrst(prst).slot !== slot) throw new Gp1x0Error('verify', `Slot ${slot + 1} read back as another preset`);
    return prst;
  }

  /** The edit buffer (active preset with its edits); its slot field names the active slot. */
  readEditBuffer(): Promise<{ slot: number; prst: Bytes }> {
    return this.exclusive(async () => {
      const prst = await this.#readPatch(EDIT_BUFFER, false);
      const slot = parsePrst(prst).slot;
      if (slot < SLOTS.PRESETS) this.#currentSlot = slot;
      return { slot, prst };
    });
  }

  /** Stored preset of `slot`, without selecting it. */
  async readPreset(slot: number): Promise<Bytes> {
    checkSlot(slot, SLOTS.PRESETS, 'Preset slot');
    return this.exclusive(() => this.#readPatch(slot, false));
  }

  /** Make `slot` the active preset; resolves with its file. */
  async selectPreset(slot: number): Promise<Bytes> {
    checkSlot(slot, SLOTS.PRESETS, 'Preset slot');
    return this.exclusive(async () => {
      const prst = await this.#readPatch(slot, true);
      this.#currentSlot = slot;
      this.#modified = false;
      return prst;
    });
  }

  /** Read every preset (read only; nothing is selected or written). */
  async backupAll(opts: { onProgress?: (done: number, total: number) => void } = {}): Promise<{ slot: number; name: string; prst: Bytes }[]> {
    const names = await this.readPresetNames();
    const out: { slot: number; name: string; prst: Bytes }[] = [];
    for (const n of names) {
      let prst = await this.readPreset(n.slot);
      if (parsePrst(prst).slot !== n.slot) prst = await this.readPreset(n.slot);
      if (parsePrst(prst).slot !== n.slot) throw new Gp1x0Error('verify', `Slot ${n.slot + 1} read back as another preset`);
      out.push({ slot: n.slot, name: parsePrst(prst).name, prst });
      opts.onProgress?.(out.length, names.length);
    }
    return out;
  }

  // ----------------------------------------------------------------------------------------- live edits

  setParam(block: number, param: number, fxid: number, value: number): Promise<number> {
    return this.#set(setParam(block, param, fxid, value));
  }
  setBlockEnabled(block: number, on: boolean): Promise<number> {
    return this.#set(setBlockOn(block, on));
  }
  setModel(block: number, fxid: number): Promise<number> {
    return this.#set(setModel(block, fxid));
  }

  // ----------------------------------------------------------------------------------------- memory writes

  /**
   * Write `prst` into `slot` (the import Suite does), then read it back and compare it with imagesMatch. `slot` is
   * active afterwards. Needs { confirm: true }; a file that doesn't fit this session's model is refused ('unsafe').
   * Unlike a read that merely differs, a read-back that does NOT match throws Gp1x0Error('verify') (VLTN's
   * behaviour): `verified` is true when the read-back matched, and false only when { verify: false } skipped it.
   */
  async writePreset(slot: number, prst: ByteSource, opts?: WriteOptions): Promise<{ verified: boolean }> {
    needConfirm(opts, 'Writing a preset');
    checkSlot(slot, SLOTS.PRESETS, 'Preset slot');
    const reason = misfit(prst, this.model, this.#seeds);
    if (reason) throw new Gp1x0Error('unsafe', `${reason}; refusing to write it to a ${this.model}`);
    return this.exclusive(async () => {
      const file = forImport(prst, slot, this.model, this.#seeds);
      await this.#request(importPatch(file), (m) => m.p === P.DONE && m.cmd === CMD.PATCH, 'preset write', this.#timing.uploadTimeoutMs);
      opts?.onProgress?.(1, 2);
      let verified = false;
      if (opts?.verify !== false) {
        const back = await this.#readPatch(slot, false);
        if (!imagesMatch(back, file)) throw new Gp1x0Error('verify', `Slot ${slot + 1} reads back different from what was written`);
        verified = true;
      }
      await this.#readPatch(slot, true);
      this.#currentSlot = slot;
      this.#modified = false;
      opts?.onProgress?.(2, 2);
      return { verified };
    });
  }

  async renamePreset(slot: number, name: string, opts?: WriteOptions): Promise<{ slot: number; name: string }> {
    needConfirm(opts, 'Renaming a preset');
    const prst = await this.readPreset(slot);
    await this.writePreset(slot, applyPatchEdits(prst, { name }, this.model, this.#seeds), opts);
    return { slot, name: parsePrst(await this.readPreset(slot)).name };
  }
}
