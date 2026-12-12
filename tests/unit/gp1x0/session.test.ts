import { describe, expect, it } from 'vitest';
import {
  CMD,
  Gp1x0Error,
  Gp1x0Session,
  MockPedal,
  P,
  applyPatchEdits,
  imagesMatch,
  parsePrst,
  stampChecksum,
  type ChecksumSeeds,
  type Gp1x0Event,
  type Gp1x0Timing,
  type MockPedalOptions,
} from '@/gp1x0';

const FAST: Partial<Gp1x0Timing> = { frameGapMs: 0, helloTimeoutMs: 50, ackTimeoutMs: 30, replyTimeoutMs: 100, uploadTimeoutMs: 200, resends: 1 };
const SLOW: Partial<Gp1x0Timing> = { ...FAST, ackTimeoutMs: 100, replyTimeoutMs: 500, uploadTimeoutMs: 1000 };
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const at = <T>(list: readonly T[], i: number): T => {
  const v = list[i];
  if (v === undefined) throw new Error(`no item ${i}`);
  return v;
};

async function connected(opts: MockPedalOptions = {}, model: 'gp150' | 'gp180' = opts.model ?? 'gp150', timing = FAST, seeds?: ChecksumSeeds) {
  const mock = new MockPedal(opts);
  const session = new Gp1x0Session(mock.transport(), { model, timing, ...(seeds ? { seeds } : {}) });
  const events: Gp1x0Event[] = [];
  session.subscribe((e) => events.push(e));
  const info = await session.connect();
  return { mock, session, events, info };
}

describe('gp1x0 session', () => {
  it('connect: hello, state, settings with the firmware', async () => {
    const { mock, info, session } = await connected();
    expect(info.firmware).toBe('sim');
    expect(session.firmware).toBe('sim');
    expect(mock.received.map((m) => m.cmd)).toEqual([CMD.STATE, CMD.GLOBALS]);
  });

  it('the simulator names its port by model', () => {
    expect(new MockPedal({ model: 'gp150' }).portName).toBe('GP-150');
    expect(new MockPedal({ model: 'gp180' }).portName).toBe('GP-180');
    expect(new MockPedal().transport().name).toBe('GP-150 (simulated)');
  });

  it('the simulator bank is generated: 200 presets named Sim 001.., the same every time for a seed', () => {
    const a = new MockPedal({ seed: 7 });
    const b = new MockPedal({ seed: 7 });
    const c = new MockPedal({ seed: 8 });
    expect(a.presets).toHaveLength(200);
    expect(parsePrst(at(a.presets, 0)).name).toBe('Sim 001');
    expect(parsePrst(at(a.presets, 199)).name).toBe('Sim 200');
    expect(a.presets.map((p) => [...p])).toEqual(b.presets.map((p) => [...p]));
    expect([...at(a.presets, 5)]).not.toEqual([...at(c.presets, 5)]);
  });

  it('names, edit buffer and select', async () => {
    const { mock, session } = await connected();
    const names = await session.readPresetNames();
    expect(names).toHaveLength(200);
    expect(at(names, 5).name).toBe(parsePrst(at(mock.presets, 5)).name);
    const prst = await session.selectPreset(5);
    expect(parsePrst(prst).slot).toBe(5);
    expect(session.currentSlot).toBe(5);
    expect(mock.activeSlot).toBe(5);
    expect((await session.readEditBuffer()).slot).toBe(5);
  });

  it('reading a stored preset does not select it', async () => {
    const { mock, session } = await connected();
    await session.selectPreset(2);
    const prst = await session.readPreset(9);
    expect(parsePrst(prst).slot).toBe(9);
    expect(mock.activeSlot).toBe(2);
    expect(session.currentSlot).toBe(2);
  });

  it('slots outside 0..199 are refused', async () => {
    const { session } = await connected();
    await expect(session.readPreset(200)).rejects.toThrow(RangeError);
    await expect(session.selectPreset(-1)).rejects.toThrow(RangeError);
  });

  it('a live param edit reaches the edit buffer and the pedal reports it edited', async () => {
    const { mock, session, events } = await connected();
    const { prst } = await session.readEditBuffer();
    await session.setParam(4, 0, parsePrst(prst).blocks[4]?.fxid ?? 0, 42);
    await wait(5);
    expect(parsePrst(mock.editBuffer).blocks[4]?.params[0]).toBe(42);
    expect(session.modified).toBe(true);
    expect(events.some((e) => e.kind === 'modified' && e.modified)).toBe(true);
  });

  it('block and model edits reach the edit buffer', async () => {
    const { mock, session } = await connected();
    await session.setBlockEnabled(10, true);
    await session.setModel(10, 0x4a000009);
    await wait(5);
    const b = parsePrst(mock.editBuffer).blocks[10];
    expect(b?.enabled).toBe(true);
    expect(b?.fxid).toBe(0x4a000009);
  });

  describe('writes', () => {
    it('need { confirm: true }', async () => {
      const { session, mock } = await connected();
      const prst = await session.readPreset(0);
      await expect(session.writePreset(3, prst, {})).rejects.toThrow(/confirm/);
      await expect(session.writePreset(3, prst)).rejects.toThrow(Gp1x0Error);
      await expect(session.writePreset(3, prst, { confirm: false })).rejects.toMatchObject({ code: 'unsafe' });
      await expect(session.renamePreset(3, 'x', {})).rejects.toThrow(/confirm/);
      expect(mock.received.some((m) => m.p === P.UPLOAD)).toBe(false);
    });

    it('import the file into its slot, read it back and select it', async () => {
      const { mock, session } = await connected();
      const prst = applyPatchEdits(await session.readPreset(0), { name: 'Written' });
      const res = await session.writePreset(12, prst, { confirm: true });
      expect(res).toEqual({ verified: true });
      expect(parsePrst(at(mock.presets, 12)).name).toBe('Written');
      expect(parsePrst(at(mock.presets, 12)).slot).toBe(12);
      expect(mock.activeSlot).toBe(12);
      const imp = mock.received.find((m) => m.p === P.UPLOAD && m.cmd === CMD.PATCH);
      expect([...(imp?.payload.subarray(10, 12) ?? [])]).toEqual([0x5c, 0x04]);
    });

    it('verify:false skips the read-back and says so', async () => {
      const { session } = await connected();
      const prst = applyPatchEdits(await session.readPreset(0), { name: 'Quick' });
      expect(await session.writePreset(13, prst, { confirm: true, verify: false })).toEqual({ verified: false });
    });

    it('failWrites: the pedal ACKs and says done but the preset does not stick; the verify read-back throws a verify error', async () => {
      // VLTN's semantic: a read-back that differs is an error (code 'verify'), not { verified: false }.
      const { mock, session } = await connected();
      mock.failWrites = true;
      const before = at(mock.presets, 12).slice();
      const prst = applyPatchEdits(await session.readPreset(0), { name: 'Lost' });
      await expect(session.writePreset(12, prst, { confirm: true })).rejects.toMatchObject({ name: 'Gp1x0Error', code: 'verify' });
      expect([...at(mock.presets, 12)]).toEqual([...before]);
      // the same write with the read-back skipped can't notice
      expect(await session.writePreset(12, prst, { confirm: true, verify: false })).toEqual({ verified: false });
    });

    it('a GP-180 image through a GP-150 session is refused before anything is sent', async () => {
      const mock180 = new MockPedal({ model: 'gp180' });
      const image180 = at(mock180.presets, 4);
      const { session, mock } = await connected({ model: 'gp150' }, 'gp150');
      await expect(session.writePreset(4, image180, { confirm: true })).rejects.toMatchObject({ code: 'unsafe' });
      expect(mock.received.some((m) => m.p === P.UPLOAD)).toBe(false);
      // the same image is fine for a GP-180 session
      const other = await connected({ model: 'gp180' }, 'gp180');
      expect(await other.session.writePreset(4, image180, { confirm: true })).toEqual({ verified: true });
    });

    it('a 150 image is refused by a gp180 session too, and an edited (unstamped) one is accepted', async () => {
      const { session } = await connected({ model: 'gp180' }, 'gp180');
      const image150 = stampChecksum(at(new MockPedal({ model: 'gp150' }).presets, 1), 'gp150');
      await expect(session.writePreset(1, image150, { confirm: true })).rejects.toMatchObject({ code: 'unsafe' });
      expect(await session.writePreset(1, applyPatchEdits(image150, { name: 'Edited' }), { confirm: true })).toEqual({ verified: true });
    });

    it('a GP-200 file or a wrong-size file is refused', async () => {
      const { session, mock } = await connected();
      await expect(session.writePreset(0, new Uint8Array(1224), { confirm: true })).rejects.toMatchObject({ code: 'unsafe' });
      await expect(session.writePreset(0, new Uint8Array(77), { confirm: true })).rejects.toMatchObject({ code: 'unsafe' });
      await expect(session.writePreset(0, new Uint8Array(1128), { confirm: true })).rejects.toMatchObject({ code: 'unsafe' });
      expect(mock.received.some((m) => m.p === P.UPLOAD)).toBe(false);
    });

    it('renamePreset writes the new name and returns it', async () => {
      const { mock, session } = await connected();
      const res = await session.renamePreset(10, 'Renamed', { confirm: true });
      expect(res).toEqual({ slot: 10, name: 'Renamed' });
      expect(parsePrst(at(mock.presets, 10)).name).toBe('Renamed');
    });
  });

  it('backupAll reads every slot and writes nothing', async () => {
    const { mock, session } = await connected();
    let last = 0;
    const all = await session.backupAll({ onProgress: (done) => (last = done) });
    expect(all).toHaveLength(200);
    expect(last).toBe(200);
    expect(mock.received.every((m) => m.p === P.QUERY)).toBe(true);
    all.forEach((e, i) => expect(imagesMatch(e.prst, at(mock.presets, i))).toBe(true));
  });

  it('pedal-side changes arrive as events and track the active slot', async () => {
    const { mock, session, events } = await connected();
    await mock.turnKnob(4, 1, 7);
    await mock.switchBlock(10, true);
    await mock.selectOnPedal(33);
    await mock.saveOnPedal();
    await wait(5);
    const kinds = events.map((e) => e.kind);
    for (const k of ['param', 'block', 'patch', 'saved', 'names']) expect(kinds).toContain(k);
    expect(session.currentSlot).toBe(33);
    expect(events.find((e) => e.kind === 'param')).toEqual({
      kind: 'param',
      fxid: parsePrst(at(mock.presets, 0)).blocks[4]?.fxid,
      value: 7,
      block: 4,
      param: 1,
    });
  });

  it('an unsubscribed listener hears nothing more', async () => {
    const { mock, session } = await connected();
    const seen: Gp1x0Event[] = [];
    const stop = session.subscribe((e) => seen.push(e));
    stop();
    await mock.switchBlock(3, true);
    await wait(5);
    expect(seen).toEqual([]);
  });

  it('a message without an ACK is sent again, then the request fails', async () => {
    const { mock, session } = await connected();
    mock.dropAcks = 1;
    expect(await session.readPresetNames()).toHaveLength(200);
    mock.dropAcks = 5;
    await expect(session.readPresetNames()).rejects.toThrow(/acknowledge/);
  });

  it('a silent pedal fails the hello', async () => {
    const session = new Gp1x0Session({ name: 'x', send() {}, onMessage() {}, close() {} }, { model: 'gp150', timing: FAST });
    await expect(session.connect()).rejects.toThrow(/connection request/);
  });

  it('works for a simulated GP-180 the same way', async () => {
    const { session } = await connected({ model: 'gp180' });
    expect(await session.readPresetNames()).toHaveLength(200);
  });

  describe('pushes during reads', () => {
    const slowConnected = () => connected({ latencyMs: 5 }, 'gp150', SLOW);

    it('a stored read takes its own reply, not a preset the pedal pushed meanwhile', async () => {
      const { mock, session, events } = await slowConnected();
      const [prst] = await Promise.all([session.readPreset(10), mock.selectOnPedal(150)]);
      expect(parsePrst(prst).slot).toBe(10);
      expect(imagesMatch(prst, at(mock.presets, 10))).toBe(true);
      await wait(30);
      const patches = events.filter((e): e is Extract<Gp1x0Event, { kind: 'patch' }> => e.kind === 'patch');
      expect(patches).toHaveLength(1);
      expect(parsePrst(at(patches, 0).prst).slot).toBe(150);
      expect(session.currentSlot).toBe(150);
    });

    it('backupAll keeps every entry in its own slot when the pedal changes preset mid-backup', async () => {
      const { mock, session } = await slowConnected();
      let stop = false;
      const pushes = (async () => {
        for (let slot = 150; !stop; slot = slot === 150 ? 151 : 150) {
          await mock.selectOnPedal(slot);
          await wait(7);
        }
      })();
      const all = await session.backupAll();
      stop = true;
      await pushes;
      expect(all).toHaveLength(200);
      for (const e of all) expect(parsePrst(e.prst).slot).toBe(e.slot);
    }, 30000);

    it("renamePreset keeps the slot's own sound when the pedal pushes another preset", async () => {
      const { mock, session } = await slowConnected();
      const before = at(mock.presets, 10).slice();
      const untouched = at(mock.presets, 150).slice();
      const [res] = await Promise.all([session.renamePreset(10, 'X', { confirm: true }), mock.selectOnPedal(150)]);
      expect(res.name).toBe('X');
      expect(imagesMatch(at(mock.presets, 10), applyPatchEdits(before, { name: 'X' }))).toBe(true);
      expect([...at(mock.presets, 150)]).toEqual([...untouched]);
    });

    it("a write's verify read is not fooled by a push", async () => {
      const { mock, session } = await slowConnected();
      const prst = applyPatchEdits(at(mock.presets, 0), { name: 'Written' });
      // The push lands while the verify read waits, not during the import.
      const pushes = wait(12).then(() => mock.selectOnPedal(150));
      const [res] = await Promise.all([session.writePreset(12, prst, { confirm: true }), pushes]);
      expect(res.verified).toBe(true);
    });

    it('an edit-buffer read racing a push resolves with the pushed (current) patch', async () => {
      const { mock, session } = await slowConnected();
      const [eb] = await Promise.all([session.readEditBuffer(), mock.selectOnPedal(150)]);
      expect(eb.slot).toBe(150);
      expect(parsePrst(eb.prst).slot).toBe(150);
    });
  });

  describe('slot fallback', () => {
    it('a stored read retries a timed-out match and verifies the fallback preset slot', async () => {
      const { mock, session } = await connected();
      const expected = at(mock.presets, 10);
      mock.presets[10] = at(mock.presets, 150);
      const stop = session.subscribe((e) => {
        if (e.kind === 'patch') {
          mock.presets[10] = expected;
          stop();
        }
      });
      const prst = await session.readPreset(10);
      expect(parsePrst(prst).slot).toBe(10);
      expect(imagesMatch(prst, expected)).toBe(true);
      expect(mock.received.filter((m) => m.cmd === CMD.PATCH)).toHaveLength(2);
      await session.close();
    });

    it('a fallback rejects another slot instead of returning a pushed preset', async () => {
      const { mock, session } = await connected();
      mock.presets[10] = at(mock.presets, 150);
      await expect(session.readPreset(10)).rejects.toMatchObject({ code: 'verify' });
      expect(mock.received.filter((m) => m.cmd === CMD.PATCH)).toHaveLength(2);
      await session.close();
    });

    it('rename refuses a wrong-slot fallback before writing any preset', async () => {
      const { mock, session } = await connected();
      mock.presets[10] = at(mock.presets, 150);
      await expect(session.renamePreset(10, 'Wrong', { confirm: true })).rejects.toMatchObject({ code: 'verify' });
      expect(mock.received.every((m) => m.p === P.QUERY)).toBe(true);
      await session.close();
    });
  });

  it('a closed session refuses to send', async () => {
    const { session } = await connected();
    await session.close();
    await expect(session.readPresetNames()).rejects.toMatchObject({ code: 'closed' });
  });
});
