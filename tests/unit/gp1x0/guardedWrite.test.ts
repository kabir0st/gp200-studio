import { describe, expect, it, vi } from 'vitest';
import {
  CMD,
  Gp1x0Session,
  MockPedal,
  P,
  applyPatchEdits,
  decodeFrame,
  imagesMatch,
  parsePrst,
  type Gp1x0Timing,
  type Gp1x0Transport,
} from '@/gp1x0';
import { backupFileName, guardedWriteSlot, type GuardedWriteOptions } from '@/gp1x0/guardedWrite';

const TIMING: Partial<Gp1x0Timing> = { frameGapMs: 0, helloTimeoutMs: 50, ackTimeoutMs: 30, replyTimeoutMs: 100, uploadTimeoutMs: 200, resends: 1 };
type Model = 'gp150' | 'gp180';

async function setup(model: Model, transportOf: (mock: MockPedal) => Gp1x0Transport = (m) => m.transport(), timing = TIMING) {
  const mock = new MockPedal({ model });
  const session = new Gp1x0Session(transportOf(mock), { model, timing });
  await session.connect();
  mock.received.length = 0;
  return { mock, session };
}

const newPatch = (mock: MockPedal, slot: number) => applyPatchEdits(mock.presets[slot], { name: 'Brand New', tempo: 99 }, mock.model);
const sentFrames = (mock: MockPedal) => mock.received.length;
const opts = (mock: MockPedal, over: Partial<GuardedWriteOptions> = {}): GuardedWriteOptions => ({
  slot: 42,
  prst: newPatch(mock, 42),
  enabled: true,
  modelSure: true,
  saveBackup: async () => true,
  ...over,
});

describe('guardedWriteSlot', () => {
  for (const model of ['gp150', 'gp180'] as const) {
    it(`${model}: writes, backs up the old patch first, leaves the other slots alone`, async () => {
      const { mock, session } = await setup(model);
      const before = mock.presets.map((p) => p.slice());
      const prst = newPatch(mock, 42);
      const saved: { name: string; bytes: Uint8Array }[] = [];
      const steps: string[] = [];
      let uploadsAtBackup = -1;
      const r = await guardedWriteSlot(
        session,
        opts(mock, {
          prst,
          onStep: (t) => steps.push(t),
          saveBackup: async (name, bytes) => {
            uploadsAtBackup = mock.received.filter((m) => m.p === P.UPLOAD).length;
            saved.push({ name, bytes });
            return true;
          },
        }),
      );
      expect(r.status).toBe('written');
      expect(uploadsAtBackup).toBe(0);
      expect(saved).toHaveLength(1);
      expect(saved[0]?.name).toBe(`${model === 'gp180' ? 'GP-180' : 'GP-150'} backup slot 043 Sim 043.prst`);
      expect(imagesMatch(saved[0]?.bytes ?? new Uint8Array(), before[42] ?? new Uint8Array())).toBe(true);
      expect(imagesMatch(mock.presets[42] ?? new Uint8Array(), prst)).toBe(true);
      expect(parsePrst(mock.presets[42] ?? new Uint8Array()).name).toBe('Brand New');
      for (let i = 0; i < 200; i++) if (i !== 42) expect(mock.presets[i]).toEqual(before[i]);
      expect(mock.received.filter((m) => m.p === P.UPLOAD)).toHaveLength(1);
      expect(steps.length).toBeGreaterThan(2);
      expect(r.status === 'written' && r.message).toContain(saved[0]?.name);
    });
  }

  describe('refusals send nothing and never reach the backup', () => {
    const cases: [string, (mock: MockPedal) => Partial<GuardedWriteOptions>, string][] = [
      ['off', () => ({ enabled: false }), 'off'],
      ['model unsure', () => ({ modelSure: false }), 'model-unsure'],
      ['slot -1', () => ({ slot: -1 }), 'bad-slot'],
      ['slot 200', () => ({ slot: 200 }), 'bad-slot'],
      ['slot 1.5', () => ({ slot: 1.5 }), 'bad-slot'],
      ['slot NaN', () => ({ slot: Number.NaN }), 'bad-slot'],
      ['not a patch', () => ({ prst: new Uint8Array(10) }), 'misfit'],
    ];
    for (const [label, over, reason] of cases) {
      it(label, async () => {
        const { mock, session } = await setup('gp150');
        const saveBackup = vi.fn(async () => true);
        const before = mock.presets.map((p) => p.slice());
        const r = await guardedWriteSlot(session, opts(mock, { ...over(mock), saveBackup }));
        expect(r).toMatchObject({ status: 'refused', reason });
        expect(sentFrames(mock)).toBe(0);
        expect(saveBackup).not.toHaveBeenCalled();
        expect(mock.presets).toEqual(before);
        expect(r.message).toMatch(/Nothing was sent/);
      });
    }
  });

  it('a gp180 image through a gp150 session is refused as a misfit', async () => {
    const { mock, session } = await setup('gp150');
    const other = new MockPedal({ model: 'gp180' });
    const saveBackup = vi.fn(async () => true);
    const r = await guardedWriteSlot(session, opts(mock, { prst: other.presets[42] ?? new Uint8Array(), saveBackup }));
    expect(r).toMatchObject({ status: 'refused', reason: 'misfit' });
    expect(sentFrames(mock)).toBe(0);
    expect(saveBackup).not.toHaveBeenCalled();
  });

  it('a slot that cannot be read: refused, no backup, no write', async () => {
    const { mock, session } = await setup('gp150');
    const saveBackup = vi.fn(async () => true);
    vi.spyOn(session, 'readPreset').mockRejectedValue(new Error('boom'));
    const r = await guardedWriteSlot(session, opts(mock, { saveBackup }));
    expect(r).toMatchObject({ status: 'refused', reason: 'read-failed' });
    expect(saveBackup).not.toHaveBeenCalled();
    expect(mock.received.filter((m) => m.p === P.UPLOAD)).toHaveLength(0);
  });

  it('a backup that fails, is cancelled or throws: no write', async () => {
    for (const saveBackup of [async () => false, async (): Promise<boolean> => { throw new Error('no disk'); }]) {
      const { mock, session } = await setup('gp180');
      const before = mock.presets.map((p) => p.slice());
      const r = await guardedWriteSlot(session, opts(mock, { saveBackup }));
      expect(r).toMatchObject({ status: 'refused', reason: 'no-backup' });
      expect(mock.received.filter((m) => m.p === P.UPLOAD)).toHaveLength(0);
      expect(mock.presets).toEqual(before);
    }
  });

  it('a write that does not stick: the old patch is put back', async () => {
    const { mock, session } = await setup('gp150');
    const before = mock.presets.map((p) => p.slice());
    let calls = 0;
    // The first upload does not stick, the second one (the restore) does.
    Object.defineProperty(mock, 'failWrites', { get: () => ++calls === 1 });
    const r = await guardedWriteSlot(session, opts(mock));
    expect(r.status).toBe('restored');
    expect(r.message).toMatch(/as it was before/);
    expect(mock.presets).toEqual(before);
    expect(mock.received.filter((m) => m.p === P.UPLOAD)).toHaveLength(2);
  });

  it('failWrites for good: nothing ever sticks, the old patch is still there, so restored', async () => {
    const { mock, session } = await setup('gp180');
    mock.failWrites = true;
    const r = await guardedWriteSlot(session, opts(mock));
    expect(r.status).toBe('restored');
    expect(mock.received.filter((m) => m.p === P.UPLOAD)).toHaveLength(2);
  });

  it('a restore that lands wrong (pedal holds neither patch) is restore-failed', async () => {
    const { mock, session } = await setup('gp150');
    const before = mock.presets.map((p) => p.slice());
    // First upload does not stick; the restore upload sticks as a corrupted patch.
    let n = 0;
    const store = mock.presets;
    Object.defineProperty(mock, 'failWrites', {
      get: () => {
        n++;
        return n === 1;
      },
    });
    // Corrupt whatever the second upload stores by wrapping the array write.
    const proxy = new Proxy(store, {
      set(t, k, v) {
        if (typeof k === 'string' && /^\d+$/.test(k) && n >= 2) {
          const bad = (v as Uint8Array).slice();
          bad[bad.length - 1] = (bad[bad.length - 1] ?? 0) ^ 0xff;
          t[Number(k)] = bad;
          return true;
        }
        t[Number(k)] = v;
        return true;
      },
    });
    mock.presets = proxy;
    const r = await guardedWriteSlot(session, opts(mock));
    expect(r.status).toBe('restore-failed');
    expect(r.message).toMatch(/turned off/);
    expect(r.message).toMatch(/backup slot 043/);
    expect(r.status === 'restore-failed' && r.backupName).toContain('backup slot 043');
    expect(imagesMatch(mock.presets[42] ?? new Uint8Array(), before[42] ?? new Uint8Array())).toBe(false);
  });

  it('a write whose answer is lost (timeout) but that did stick is written', async () => {
    const timing = { ...TIMING, uploadTimeoutMs: 40 };
    let muted = false;
    const { mock, session } = await setup(
      'gp150',
      (m) => {
        const t = m.transport();
        let cb: (b: Uint8Array) => void = () => {};
        t.onMessage = ((original) => (fn: (b: Uint8Array) => void) => {
          cb = fn;
          original((bytes) => {
            // While muted the pedal's replies (but not its ACKs) are lost.
            const f = decodeFrame(bytes);
            if (muted && f && f.kind !== 'control') return;
            cb(bytes);
          });
        })(t.onMessage.bind(t));
        const send = t.send.bind(t);
        t.send = (bytes) => {
          if (bytes.length > 100 && !muted) {
            muted = true;
            setTimeout(() => (muted = false), 70);
          }
          send(bytes);
        };
        return t;
      },
      timing,
    );
    const prst = newPatch(mock, 7);
    const r = await guardedWriteSlot(session, opts(mock, { slot: 7, prst }));
    expect(r.status).toBe('written');
    expect(imagesMatch(mock.presets[7] ?? new Uint8Array(), prst)).toBe(true);
    expect(mock.received.filter((m) => m.p === P.UPLOAD && m.cmd === CMD.PATCH)).toHaveLength(1);
  });

  it('never throws, even if the progress callback does', async () => {
    const { mock, session } = await setup('gp150');
    const r = await guardedWriteSlot(session, opts(mock, { onStep: () => { throw new Error('ui'); } }));
    expect(r.status).toBe('written');
  });
});

describe('backupFileName', () => {
  it('names the model, the slot counted from 1 and the old name', () => {
    expect(backupFileName('gp180', 41, 'Old Name')).toBe('GP-180 backup slot 042 Old Name.prst');
    expect(backupFileName('gp150', 0, 'X')).toBe('GP-150 backup slot 001 X.prst');
  });
  it('keeps only safe characters', () => {
    const n = backupFileName('gp150', 5, '../..\\a/b:c*?"<>|é\u0000\n  d');
    expect(n).toMatch(/^[A-Za-z0-9 _.-]+$/);
    expect(n).not.toContain('..');
    expect(n.endsWith('.prst')).toBe(true);
    expect(n).toContain('GP-150 backup slot 006 ');
  });
  it('copes with an empty or long name', () => {
    expect(backupFileName('gp150', 5, '')).toBe('GP-150 backup slot 006.prst');
    expect(backupFileName('gp150', 5, '   ')).toBe('GP-150 backup slot 006.prst');
    expect(backupFileName('gp150', 5, 'a'.repeat(100)).length).toBeLessThan(70);
  });
});
