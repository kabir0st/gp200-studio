import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { applyPatchEdits, imagesMatch, parsePrst, type Gp1x0Timing } from '@/gp1x0';
import { useGp1x0Pedal } from '@/hooks/useGp1x0Pedal';
import { createFakeGp1x0Midi, type FakeGp1x0Midi } from '../../support/fakeGp1x0Midi';

const TIMING: Partial<Gp1x0Timing> = { frameGapMs: 0, helloTimeoutMs: 200, ackTimeoutMs: 100, replyTimeoutMs: 500, uploadTimeoutMs: 1000, resends: 1 };

let fake: FakeGp1x0Midi | null = null;
afterEach(() => {
  fake?.uninstall();
  fake = null;
});

const setup = (portNames: string[], extra: Partial<Parameters<typeof createFakeGp1x0Midi>[0]> = {}) => {
  fake = createFakeGp1x0Midi({ portNames, ...extra });
  return { fake, hook: renderHook(() => useGp1x0Pedal({ timing: TIMING })) };
};
const connected = async (hook: ReturnType<typeof setup>['hook']) => {
  await act(async () => {
    await hook.result.current.connect();
  });
  await waitFor(() => expect(hook.result.current.namesLoaded).toBe(200));
  await waitFor(() => expect(hook.result.current.currentPrst).not.toBeNull());
};

describe('useGp1x0Pedal', () => {
  for (const [portName, model] of [['GP-150', 'gp150'], ['GP-180 MIDI', 'gp180']] as const) {
    it(`${portName}: connects, reads 200 names and the current patch`, async () => {
      const { fake, hook } = setup([portName]);
      await connected(hook);
      const p = hook.result.current;
      expect(fake.requests).toEqual([{ sysex: true }]);
      expect(p.status).toBe('connected');
      expect(p.model).toBe(model);
      expect(p.detectedFamily).toBe(model);
      expect(p.modelSure).toBe(true);
      expect(p.firmware).toBeTruthy();
      expect(p.names).toHaveLength(200);
      expect(p.names[0]).toBe('Sim 001');
      expect(p.names[199]).toBe('Sim 200');
      expect(p.currentSlot).toBe(0);
      expect(parsePrst(p.currentPrst ?? new Uint8Array()).name).toBe('Sim 001');
      expect(p.candidatePorts).toEqual([]);
      expect(p.writeEnabled).toBe(false);
    });
  }

  it('a GP-200 alone: plain message, no session, zero frames sent', async () => {
    const { fake, hook } = setup(['Valeton GP-200']);
    await act(async () => {
      await hook.result.current.connect();
    });
    expect(hook.result.current.status).toBe('error');
    expect(hook.result.current.errorMessage).toMatch(/That is a GP-200\. Use the main editor/);
    expect(hook.result.current.model).toBeNull();
    expect(fake.sent).toHaveLength(0);
    expect(fake.inputs.every((p) => p.onmidimessage == null)).toBe(true);
  });

  it('a GP-200 and a GP-150 together: only the 150 is opened, nothing goes to the 200', async () => {
    const { fake, hook } = setup(['Valeton GP-200', 'GP-150']);
    await connected(hook);
    expect(hook.result.current.model).toBe('gp150');
    expect(fake.sentTo('GP-150').length).toBeGreaterThan(0);
    expect(fake.sentToGp200()).toHaveLength(0);
    expect(fake.inputs[0]?.onmidimessage).toBeNull();
  });

  it('an unknown name: candidates, nothing sent until the player picks a port and a model', async () => {
    const { fake, hook } = setup(['USB MIDI Device']);
    await act(async () => {
      await hook.result.current.connect();
    });
    expect(hook.result.current.status).toBe('error');
    expect(hook.result.current.candidatePorts).toHaveLength(1);
    expect(hook.result.current.candidatePorts[0]?.name).toBe('USB MIDI Device');
    expect(fake.sent).toHaveLength(0);
    const id = hook.result.current.candidatePorts[0]?.id ?? '';
    // a port without a model is still refused
    await act(async () => {
      await hook.result.current.connect({ portId: id });
    });
    expect(hook.result.current.status).toBe('error');
    expect(fake.sent).toHaveLength(0);
    await act(async () => {
      await hook.result.current.connect({ portId: id, model: 'gp180' });
    });
    await waitFor(() => expect(hook.result.current.namesLoaded).toBe(200));
    expect(hook.result.current.status).toBe('connected');
    expect(hook.result.current.model).toBe('gp180');
    expect(hook.result.current.detectedFamily).toBeNull();
    expect(hook.result.current.modelSure).toBe(true);
    expect(fake.sent.length).toBeGreaterThan(0);
  });

  it('picking a GP-200 port by hand is refused and sends nothing', async () => {
    const { fake, hook } = setup(['Valeton GP-200', 'USB MIDI Device']);
    await act(async () => {
      await hook.result.current.connect();
    });
    expect(hook.result.current.candidatePorts.map((c) => c.name)).toEqual(['USB MIDI Device']);
    await act(async () => {
      await hook.result.current.connect({ portId: 'out-0', model: 'gp150' });
    });
    expect(hook.result.current.errorMessage).toMatch(/GP-200/);
    expect(fake.sent).toHaveLength(0);
  });

  it('both a GP-150 and a GP-180 present: no guess', async () => {
    const { fake, hook } = setup(['GP-150', 'GP-180']);
    await act(async () => {
      await hook.result.current.connect();
    });
    expect(hook.result.current.status).toBe('error');
    expect(hook.result.current.candidatePorts.map((c) => c.name).sort()).toEqual(['GP-150', 'GP-180']);
    expect(fake.sent).toHaveLength(0);
  });

  it('errors when MIDI is missing or refused', async () => {
    const h1 = renderHook(() => useGp1x0Pedal({ timing: TIMING }));
    await act(async () => {
      await h1.result.current.connect();
    });
    expect(h1.result.current.errorMessage).toMatch(/cannot talk to MIDI/);
    const { hook } = setup(['GP-150'], { denyWith: 'NotAllowedError' });
    await act(async () => {
      await hook.result.current.connect();
    });
    expect(hook.result.current.errorMessage).toMatch(/refused MIDI permission/);
  });

  it('setWriteEnabled is refused when disconnected', async () => {
    const { hook } = setup(['GP-150']);
    act(() => hook.result.current.setWriteEnabled(true));
    expect(hook.result.current.writeEnabled).toBe(false);
  });

  it('setWriteEnabled can be turned on once connected with a sure model, and off again', async () => {
    const { hook } = setup(['GP-150']);
    await connected(hook);
    act(() => hook.result.current.setWriteEnabled(true));
    expect(hook.result.current.writeEnabled).toBe(true);
    act(() => hook.result.current.setWriteEnabled(false));
    expect(hook.result.current.writeEnabled).toBe(false);
  });

  it('operations while not connected reject', async () => {
    const { hook } = setup(['GP-150']);
    await expect(hook.result.current.readSlot(1)).rejects.toThrow(/Connect first/);
    await expect(hook.result.current.setParam(0, 0, 0, 1)).rejects.toThrow(/Connect first/);
    await expect(hook.result.current.writeSlot(1, new Uint8Array(), async () => true)).rejects.toThrow(/Connect first/);
  });

  it('writeSlot with writing off sends zero frames', async () => {
    const { fake, hook } = setup(['GP-150']);
    await connected(hook);
    const before = fake.sent.length;
    let backups = 0;
    let r: Awaited<ReturnType<typeof hook.result.current.writeSlot>> | undefined;
    await act(async () => {
      r = await hook.result.current.writeSlot(7, fake.mock.presets[7] ?? new Uint8Array(), async () => (backups++, true));
    });
    expect(r?.status).toBe('refused');
    expect(r?.status === 'refused' && r.reason).toBe('off');
    expect(fake.sent.length).toBe(before);
    expect(backups).toBe(0);
  });

  it('writeSlot on the simulator round-trips and leaves the other slots alone', async () => {
    const { fake, hook } = setup(['GP-180']);
    await connected(hook);
    const before = fake.mock.presets.map((p) => p.slice());
    const prst = applyPatchEdits(before[42] ?? new Uint8Array(), { name: 'Brand New', tempo: 99 }, 'gp180');
    act(() => hook.result.current.setWriteEnabled(true));
    const saved: string[] = [];
    let r: Awaited<ReturnType<typeof hook.result.current.writeSlot>> | undefined;
    await act(async () => {
      r = await hook.result.current.writeSlot(42, prst, async (name) => (saved.push(name), true));
    });
    expect(r?.status).toBe('written');
    expect(saved).toHaveLength(1);
    expect(imagesMatch(fake.mock.presets[42] ?? new Uint8Array(), prst)).toBe(true);
    for (let i = 0; i < 200; i++) if (i !== 42) expect(fake.mock.presets[i]).toEqual(before[i]);
    await waitFor(() => expect(hook.result.current.names[42]).toBe('Brand New'));
    expect(hook.result.current.writeEnabled).toBe(true);
  });

  it('restore-failed turns writing off', async () => {
    const { fake, hook } = setup(['GP-150']);
    await connected(hook);
    act(() => hook.result.current.setWriteEnabled(true));
    // First upload does not stick, the restore sticks as a corrupted patch (as in guardedWrite.test.ts).
    const mock = fake.mock;
    let n = 0;
    Object.defineProperty(mock, 'failWrites', { get: () => ++n === 1 });
    mock.presets = new Proxy(mock.presets, {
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
    const prst = applyPatchEdits(mock.presets[42] ?? new Uint8Array(), { name: 'Brand New' }, 'gp150');
    let r: Awaited<ReturnType<typeof hook.result.current.writeSlot>> | undefined;
    await act(async () => {
      r = await hook.result.current.writeSlot(42, prst, async () => true);
    });
    expect(r?.status).toBe('restore-failed');
    expect(hook.result.current.writeEnabled).toBe(false);
  });

  it('pedal-side changes update currentPrst and currentSlot', async () => {
    const { fake, hook } = setup(['GP-150']);
    await connected(hook);
    await act(async () => {
      await fake.mock.selectOnPedal(5);
    });
    await waitFor(() => expect(hook.result.current.currentSlot).toBe(5));
    expect(parsePrst(hook.result.current.currentPrst ?? new Uint8Array()).name).toBe('Sim 006');
    await act(async () => {
      await fake.mock.switchBlock(0, true);
    });
    await waitFor(() => expect(parsePrst(hook.result.current.currentPrst ?? new Uint8Array()).blocks[0]?.enabled).toBe(true));
  });

  it('reads, selects and backs up through the simulator', async () => {
    const { fake, hook } = setup(['GP-150']);
    await connected(hook);
    const prst = await hook.result.current.readSlot(3);
    expect(parsePrst(prst).name).toBe('Sim 004');
    await act(async () => {
      await hook.result.current.selectSlot(9);
    });
    expect(hook.result.current.currentSlot).toBe(9);
    const steps: number[] = [];
    const all = await hook.result.current.backupAll((d) => steps.push(d));
    expect(all).toHaveLength(200);
    expect(steps.at(-1)).toBe(200);
    expect(fake.sentToGp200()).toHaveLength(0);
  });

  it('disconnect resets all state and releases the input', async () => {
    const { fake, hook } = setup(['GP-150']);
    await connected(hook);
    act(() => hook.result.current.setWriteEnabled(true));
    await act(async () => {
      await hook.result.current.disconnect();
    });
    const p = hook.result.current;
    expect(p.status).toBe('disconnected');
    expect(p.portName).toBeNull();
    expect(p.model).toBeNull();
    expect(p.modelSure).toBe(false);
    expect(p.firmware).toBeNull();
    expect(p.namesLoaded).toBe(0);
    expect(p.names.every((n) => n === '')).toBe(true);
    expect(p.currentSlot).toBeNull();
    expect(p.currentPrst).toBeNull();
    expect(p.writeEnabled).toBe(false);
    expect(fake.inputs[0]?.onmidimessage).toBeNull();
    expect(fake.access.onstatechange).toBeNull();
  });

  it('unplugging the pedal disconnects', async () => {
    const { fake, hook } = setup(['GP-150']);
    await connected(hook);
    act(() => hook.result.current.setWriteEnabled(true));
    await act(async () => {
      fake.unplug('GP-150');
    });
    await waitFor(() => expect(hook.result.current.status).toBe('error'));
    expect(hook.result.current.errorMessage).toMatch(/unplugged/);
    expect(hook.result.current.writeEnabled).toBe(false);
    expect(hook.result.current.namesLoaded).toBe(0);
  });
});
