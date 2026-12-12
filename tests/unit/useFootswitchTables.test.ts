import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { diffFsTables, type FsModeIndex, type FsTables } from '@/core/footswitchTables';
import { SysExCodec } from '@/core/SysExCodec';
import { useMidiDevice } from '@/hooks/useMidiDevice';
import { FakePedal, SEED_FS_TABLES } from '../support/fakePedal';

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'requestMIDIAccess');
});

async function settle<T>(action: () => Promise<T>): Promise<T> {
  let outcome: { value: T } | { error: unknown } | null = null;
  await act(async () => {
    action().then(
      (value) => { outcome = { value }; },
      (error: unknown) => { outcome = { error }; },
    );
    for (let i = 0; i < 20000 && !outcome; i++) await vi.advanceTimersByTimeAsync(10);
  });
  if (!outcome) throw new Error('action never settled');
  if ('error' in outcome) throw (outcome as { error: unknown }).error;
  return (outcome as { value: T }).value;
}

async function connected() {
  const pedal = new FakePedal();
  Object.defineProperty(navigator, 'requestMIDIAccess', {
    configurable: true,
    value: async () => pedal.access(),
  });
  const { result } = renderHook(() => useMidiDevice());
  await settle(() => result.current.connect());
  expect(result.current.status).toBe('connected');
  return { pedal, device: result };
}

function draftOf(tables: FsTables): Record<FsModeIndex, number[]> {
  return {
    0: [...tables.tables[0].codes],
    1: [...tables.tables[1].codes],
    2: [...tables.tables[2].codes],
  };
}

describe('readFootswitchTables', () => {
  it('reads the three tables and the active mode', async () => {
    const { device } = await connected();
    const tables = await settle(() => device.current.readFootswitchTables());
    expect(tables.activeMode).toBe(1);
    expect(tables.tables[0].codes).toEqual(SEED_FS_TABLES[0]);
    expect(tables.tables[1].codes).toEqual(SEED_FS_TABLES[1]);
    expect(tables.tables[2].codes).toEqual(SEED_FS_TABLES[2]);
  });

  it('sees what changed on the pedal since connecting, and keeps deviceState current', async () => {
    const { pedal, device } = await connected();
    pedal.fsTables[2][4] = 0x1a;
    pedal.activeFsMode = 2;
    const tables = await settle(() => device.current.readFootswitchTables());
    expect(tables.tables[2].codes[4]).toBe(0x1a);
    expect(tables.activeMode).toBe(2);
    const stale = device.current.deviceState!.records!.find((r) => r.type === 0x1007)!;
    expect(stale.data[0x30]).toBe(2);
  });

  it('says so, plainly, when the pedal does not answer', async () => {
    const { pedal, device } = await connected();
    pedal.answerStateDumps = 0;
    await expect(settle(() => device.current.readFootswitchTables()))
      .rejects.toThrow("didn't answer");
    expect(pedal.stateDumpRequests).toBe(3); // handshake + try + one retry
  });

  it('says so when the pedal is not connected', async () => {
    const { result } = renderHook(() => useMidiDevice());
    await expect(result.current.readFootswitchTables()).rejects.toThrow('not connected');
  });

  it('is not disturbed by, and does not disturb, the pedal echoing a write', async () => {
    const { pedal, device } = await connected();
    const onToggle = vi.fn();
    const onChange = vi.fn();
    device.current.setOnDeviceToggle(onToggle);
    device.current.setOnDeviceChange(onChange);
    const tables = await settle(() => device.current.readFootswitchTables());
    const edits = diffFsTables(tables, { ...draftOf(tables), 1: SEED_FS_TABLES[1].map((c, i) => (i === 0 ? 1 : c)) });
    await settle(() => device.current.writeFootswitchChanges(edits));
    expect(pedal.fsWrites).toHaveLength(1);
    expect(onToggle).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('writeFootswitchChanges', () => {
  async function editFirst(device: { current: ReturnType<typeof useMidiDevice> }, change: (draft: Record<FsModeIndex, number[]>) => void) {
    const before = await settle(() => device.current.readFootswitchTables());
    const draft = draftOf(before);
    change(draft);
    return { before, edits: diffFsTables(before, draft), draft };
  }

  it('writes every edit, reads everything back and reports success', async () => {
    const { pedal, device } = await connected();
    const { edits, draft } = await editFirst(device, (d) => {
      d[0][2] = 0x0d;
      d[1][19] = 7;
      d[2][8] = 0x1a; // not in a hold menu, still writable
    });
    const result = await settle(() => device.current.writeFootswitchChanges(edits));
    expect(result).toMatchObject({ ok: true, notLanded: [], rolledBack: null });
    expect(result.tables!.tables[0].codes).toEqual(draft[0]);
    expect(pedal.fsTables).toEqual(draft);
    expect(pedal.fsWrites).toHaveLength(3);
    expect(result.message).toContain('3');
  });

  it('switches the active mode when asked, and checks it', async () => {
    const { pedal, device } = await connected();
    const result = await settle(() => device.current.writeFootswitchChanges([], 2));
    expect(result.ok).toBe(true);
    expect(result.tables!.activeMode).toBe(2);
    expect(pedal.activeFsMode).toBe(2);
    expect(pedal.fsModeWrites).toEqual([{ mode: 2, applied: true }]);
  });

  it('keeps a code the menu does not know when other records are written', async () => {
    const { pedal, device } = await connected();
    pedal.fsTables[0][6] = 0x16;
    const { edits } = await editFirst(device, (d) => { d[1][0] = 1; });
    expect(edits).toHaveLength(1);
    const result = await settle(() => device.current.writeFootswitchChanges(edits));
    expect(result.ok).toBe(true);
    expect(pedal.fsTables[0][6]).toBe(0x16);
  });

  it('rolls back, and says what it did, when the pedal drops a write', async () => {
    const { pedal, device } = await connected();
    pedal.dropFsWrites.add(2);
    const { before, edits } = await editFirst(device, (d) => {
      d[0][0] = 5;
      d[0][1] = 6;
      d[0][2] = 7;
    });
    const result = await settle(() => device.current.writeFootswitchChanges(edits));
    expect(result.ok).toBe(false);
    expect(result.rolledBack).toBe(true);
    expect(result.notLanded).toEqual([edits[1]]);
    expect(pedal.fsTables).toEqual(draftOf(before));
    expect(result.tables!.tables[0].codes).toEqual(before.tables[0].codes);
    expect(result.message).toMatch(/FS1 hold in Patch/);
    expect(result.message).toMatch(/undone/);
  });

  it('notices a write the pedal stored as something else', async () => {
    const { pedal, device } = await connected();
    pedal.garbleFsWrites.set(1, 0x03);
    const { before, edits } = await editFirst(device, (d) => { d[1][4] = 0x0f; });
    const result = await settle(() => device.current.writeFootswitchChanges(edits));
    expect(result).toMatchObject({ ok: false, rolledBack: true, notLanded: edits });
    expect(pedal.fsTables[1][4]).toBe(before.tables[1].codes[4]);
  });

  it('reports a rollback the pedal also refuses', async () => {
    const { pedal, device } = await connected();
    pedal.garbleFsWrites.set(1, 0x03); // the edit lands as the wrong code
    pedal.dropFsWrites.add(2); // and the write putting it back is lost
    const { edits } = await editFirst(device, (d) => { d[0][0] = 5; });
    const result = await settle(() => device.current.writeFootswitchChanges(edits));
    expect(result.ok).toBe(false);
    expect(result.rolledBack).toBe(false);
    expect(result.message).toMatch(/did not fully work/);
    expect(result.tables!.tables[0].codes[0]).toBe(3);
  });

  it('rolls the active mode back too', async () => {
    const { pedal, device } = await connected();
    pedal.dropFsWrites.add(1);
    const { edits } = await editFirst(device, (d) => { d[2][0] = 4; });
    const result = await settle(() => device.current.writeFootswitchChanges(edits, 0));
    expect(result.ok).toBe(false);
    expect(result.rolledBack).toBe(true);
    expect(pedal.activeFsMode).toBe(1);
  });

  it('fails honestly when the re-read gets no answer', async () => {
    const { pedal, device } = await connected();
    const { edits } = await editFirst(device, (d) => { d[0][0] = 5; });
    pedal.answerStateDumps = pedal.stateDumpRequests + 1; // the "before" read only
    const result = await settle(() => device.current.writeFootswitchChanges(edits));
    expect(result.ok).toBe(false);
    expect(result.tables).toBeNull();
    expect(result.rolledBack).toBe(false);
    expect(result.notLanded).toEqual(edits);
    expect(result.message).toMatch(/can't be confirmed/);
    expect(pedal.fsWrites.map((w) => w.func)).toEqual([5, 10]); // written, then put back
  });

  it('changes nothing when the current tables cannot be read first', async () => {
    const { pedal, device } = await connected();
    pedal.answerStateDumps = 0;
    const result = await settle(() => device.current.writeFootswitchChanges([
      { mode: 0, record: 0, from: 10, to: 5 },
    ]));
    expect(result).toMatchObject({ ok: false, tables: null, rolledBack: null });
    expect(result.message).toMatch(/nothing was changed/);
    expect(pedal.fsWrites).toHaveLength(0);
  });

  it('refuses, without throwing, when not connected', async () => {
    const { result } = renderHook(() => useMidiDevice());
    const outcome = await result.current.writeFootswitchChanges([]);
    expect(outcome).toMatchObject({ ok: false, tables: null, notLanded: [], rolledBack: null });
    expect(outcome.message).toMatch(/not connected/);
  });

  it('refuses a second call while one is running, and the first still finishes', async () => {
    const { pedal, device } = await connected();
    const { edits } = await editFirst(device, (d) => { d[0][0] = 5; });
    let first: ReturnType<typeof device.current.writeFootswitchChanges> | undefined;
    let second: Awaited<ReturnType<typeof device.current.writeFootswitchChanges>> | undefined;
    await act(async () => {
      first = device.current.writeFootswitchChanges(edits);
      second = await device.current.writeFootswitchChanges(edits);
    });
    expect(second).toMatchObject({ ok: false, rolledBack: null });
    expect(second!.message).toMatch(/still running/);
    const done = await settle(() => first!);
    expect(done.ok).toBe(true);
    expect(pedal.fsWrites).toHaveLength(1);
  });

  it('shares one request between two reads made at the same time', async () => {
    const { pedal, device } = await connected();
    const before = pedal.stateDumpRequests;
    const both = await settle(() => Promise.all([
      device.current.readFootswitchTables(),
      device.current.readFootswitchTables(),
    ]));
    expect(both[0].tables[1].codes).toEqual(SEED_FS_TABLES[1]);
    expect(pedal.stateDumpRequests - before).toBe(1);
  });

  it('refuses while a read is running', async () => {
    const { device } = await connected();
    let read: Promise<FsTables> | undefined;
    act(() => { read = device.current.readFootswitchTables(); });
    const outcome = await device.current.writeFootswitchChanges([]);
    expect(outcome.ok).toBe(false);
    await settle(() => read!);
  });

  it('refuses while a patch is being written', async () => {
    const { device } = await connected();
    let save: Promise<void> | undefined;
    act(() => { save = device.current.saveToSlot('Name'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    const outcome = await device.current.writeFootswitchChanges([]);
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toMatch(/patch is being written/);
    await settle(() => save!);
  });

  it('the frames it sends are the ones SysExCodec builds', async () => {
    const { pedal, device } = await connected();
    const sent: Uint8Array[] = [];
    const original = pedal.output.send;
    pedal.output.send = (data) => { sent.push(new Uint8Array(data)); original(data); };
    const { edits } = await editFirst(device, (d) => { d[0][0] = 5; });
    await settle(() => device.current.writeFootswitchChanges(edits));
    expect(sent).toContainEqual(SysExCodec.buildFsFunction(0, 0, 5));
  });
});
