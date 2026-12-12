import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useLoudnessMatch, type UseLoudnessMatchOptions } from '@/hooks/useLoudnessMatch';
import { makeRig, type Rig } from '../support/loudnessRig';


function mount(rig: Rig, slots: number[], extra: Partial<UseLoudnessMatchOptions> = {}) {
  return renderHook(() => useLoudnessMatch({
    slots,
    connected: true,
    activate: rig.activate,
    readPatch: rig.readPatch,
    currentSlot: 5,
    writeSlots: rig.writeSlots,
    capture: rig.capture,
    timing: { settleMs: 0, countInMs: 0 },
    wait: () => Promise.resolve(),
    ...extra,
  }));
}

async function measured(rig: Rig, slots: number[], extra: Partial<UseLoudnessMatchOptions> = {}) {
  const hook = mount(rig, slots, extra);
  await act(async () => { await hook.result.current.connectAudio(); });
  act(() => hook.result.current.setListenSeconds(6));
  act(() => hook.result.current.start());
  await waitFor(() => expect(hook.result.current.phase).toBe('planned'));
  return hook;
}

const AMPS = { 0: 0.2, 1: 0.1, 2: 0.05 };

describe('useLoudnessMatch', () => {
  it('measures every slot in order and puts the pedal back where it was', async () => {
    const rig = makeRig({ slots: [0, 1, 2], amps: AMPS });
    const { result } = await measured(rig, [0, 1, 2]);
    expect(rig.log).toEqual([
      'activate:0', 'read:0', 'record:0:6',
      'activate:1', 'read:1', 'record:1:6',
      'activate:2', 'read:2', 'record:2:6',
      'activate:5',
    ]);
    const l = result.current.rows.map((r) => r.loudness as number);
    expect(l[0] - l[1]).toBeCloseTo(6.02, 1);
    expect(l[1] - l[2]).toBeCloseTo(6.02, 1);
    expect(result.current.rows[0]).toMatchObject({ name: 'Patch 0', volume: 40, state: 'measured' });
    expect(rig.writeSlots).not.toHaveBeenCalled();
  });

  it('plans against the median and recomputes when the target changes', async () => {
    const rig = makeRig({ slots: [0, 1, 2], amps: AMPS });
    const { result } = await measured(rig, [0, 1, 2]);
    const byslot = () => Object.fromEntries(result.current.plan!.rows.map((r) => [r.slot, r.newVolume]));
    expect(byslot()).toEqual({ 0: 20, 1: 40, 2: 80 });
    expect(result.current.plan!.changeCount).toBe(2);
    act(() => result.current.setMode({ kind: 'reference', slot: 2 }));
    expect(byslot()).toEqual({ 0: 10, 1: 20, 2: 40 });
  });

  it('refuses fewer than 2 or more than 64 slots', () => {
    const rig = makeRig({ slots: [0], amps: {} });
    const one = mount(rig, [0]);
    expect(one.result.current.refusal).toMatch(/at least 2/);
    act(() => one.result.current.start());
    expect(one.result.current.phase).toBe('setup');
    const many = mount(rig, Array.from({ length: 65 }, (_, i) => i));
    expect(many.result.current.refusal).toMatch(/64/);
  });

  it('does not start before the audio is connected', () => {
    const rig = makeRig({ slots: [0, 1], amps: AMPS });
    const { result } = mount(rig, [0, 1]);
    act(() => result.current.start());
    expect(result.current.phase).toBe('setup');
    expect(result.current.audioError).toMatch(/Connect/);
    expect(rig.activate).not.toHaveBeenCalled();
  });

  it('reports why audio could not be connected', async () => {
    const rig = makeRig({ slots: [0, 1], amps: AMPS });
    rig.capture.start = vi.fn().mockRejectedValue(new Error('The GP-200 audio input was not found.'));
    const { result } = mount(rig, [0, 1]);
    await act(async () => { await result.current.connectAudio(); });
    expect(result.current.audioError).toBe('The GP-200 audio input was not found.');
    expect(result.current.audioLabel).toBeNull();
  });

  it('cancel stops, writes nothing and re-selects the starting slot', async () => {
    const rig = makeRig({ slots: [0, 1, 2], amps: AMPS, blockRecord: (slot) => slot === 1 });
    const hook = mount(rig, [0, 1, 2]);
    await act(async () => { await hook.result.current.connectAudio(); });
    act(() => hook.result.current.start());
    await waitFor(() => expect(hook.result.current.step).toMatchObject({ slot: 1, stage: 'recording' }));
    act(() => hook.result.current.cancel());
    await waitFor(() => expect(hook.result.current.phase).toBe('setup'));
    expect(rig.log[rig.log.length - 1]).toBe('activate:5');
    expect(rig.log.some((e) => e.startsWith('activate:2'))).toBe(false);
    expect(rig.writeSlots).not.toHaveBeenCalled();
    expect(hook.result.current.step).toBeNull();
  });

  it('skip leaves a patch out of the plan', async () => {
    const rig = makeRig({ slots: [0, 1, 2], amps: AMPS, blockRecord: (slot, call) => slot === 1 && call === 1 });
    const hook = mount(rig, [0, 1, 2]);
    await act(async () => { await hook.result.current.connectAudio(); });
    act(() => hook.result.current.start());
    await waitFor(() => expect(hook.result.current.step).toMatchObject({ slot: 1, stage: 'recording' }));
    act(() => hook.result.current.skip(1));
    await waitFor(() => expect(hook.result.current.phase).toBe('planned'));
    expect(hook.result.current.rows[1]!.state).toBe('skipped');
    expect(hook.result.current.plan!.rows.map((r) => r.slot)).toEqual([0, 2]);
  });

  it('redo while measuring records the same patch again', async () => {
    const rig = makeRig({ slots: [0, 1], amps: AMPS, blockRecord: (slot, call) => slot === 0 && call === 1 });
    const hook = mount(rig, [0, 1]);
    await act(async () => { await hook.result.current.connectAudio(); });
    act(() => hook.result.current.start());
    await waitFor(() => expect(hook.result.current.step).toMatchObject({ slot: 0, stage: 'recording' }));
    act(() => hook.result.current.redo(0));
    await waitFor(() => expect(hook.result.current.phase).toBe('planned'));
    expect(rig.log.filter((e) => e.startsWith('record:0'))).toHaveLength(2);
    expect(hook.result.current.rows[0]!.state).toBe('measured');
  });

  it('retakes one patch from the plan and returns to the plan', async () => {
    const rig = makeRig({ slots: [0, 1, 2], amps: AMPS });
    const { result } = await measured(rig, [0, 1, 2]);
    rig.record.mockClear();
    act(() => result.current.redo(2));
    await waitFor(() => expect(result.current.phase).toBe('planned'));
    expect(rig.record).toHaveBeenCalledTimes(1);
    expect(rig.log[rig.log.length - 1]).toBe('activate:5');
  });

  it('flags silence and leaves that patch out', async () => {
    const rig = makeRig({ slots: [0, 1, 2], amps: { 0: 0.2, 1: 0, 2: 0.05 } });
    const { result } = await measured(rig, [0, 1, 2]);
    expect(result.current.rows[1]!.flags).toContain('silent');
    const row = result.current.plan!.rows.find((r) => r.slot === 1)!;
    expect(row.status).toBe('skipped');
    expect(row.notes.join(' ')).toMatch(/Nothing was heard/);
  });

  it('applies only changed volumes and passes the backup flag', async () => {
    const rig = makeRig({ slots: [0, 1, 2], amps: AMPS });
    const { result } = await measured(rig, [0, 1, 2]);
    await act(async () => { await result.current.apply(true); });
    expect(rig.writeSlots).toHaveBeenCalledTimes(1);
    const [writes, backup] = rig.writeSlots.mock.calls[0]!;
    expect(backup).toBe(true);
    expect(writes.map((w) => [w.slot, w.preset.patchVolume])).toEqual([[0, 20], [2, 80]]);
    expect(writes[0]!.preset.patchName).toBe('Patch 0');
    expect(result.current.phase).toBe('done');
    expect(result.current.outcome).toEqual({ complete: true, message: '2 patches written.' });
    // measuring never wrote
    expect(rig.log.filter((e) => e.startsWith('write')).length).toBe(1);
  });

  it('leaves alone a patch that changed since it was measured', async () => {
    const rig = makeRig({ slots: [0, 1, 2], amps: AMPS });
    const { result } = await measured(rig, [0, 1, 2]);
    rig.volumes.set(2, 33);
    await act(async () => { await result.current.apply(false); });
    const [writes, backup] = rig.writeSlots.mock.calls[0]!;
    expect(backup).toBe(false);
    expect(writes.map((w) => w.slot)).toEqual([0]);
    expect(result.current.changedSince).toEqual([2]);
    expect(result.current.outcome!.message).toMatch(/1C changed since measuring/);
    expect(result.current.outcome!.complete).toBe(false);
  });

  it('reports a failed write in plain words', async () => {
    const rig = makeRig({ slots: [0, 1, 2], amps: AMPS });
    rig.writeSlots.mockRejectedValueOnce(new Error('the pedal did not answer'));
    const { result } = await measured(rig, [0, 1, 2]);
    await act(async () => { await result.current.apply(true); });
    expect(result.current.phase).toBe('done');
    expect(result.current.outcome).toEqual({ complete: false, message: 'Nothing was written: the pedal did not answer.' });
    expect(result.current.canVerify).toBe(false);
  });

  it('verifies the changed patches against the target', async () => {
    const rig = makeRig({ slots: [0, 1, 2], amps: AMPS });
    const { result } = await measured(rig, [0, 1, 2]);
    await act(async () => { await result.current.apply(false); });
    expect(result.current.canVerify).toBe(true);
    rig.log.length = 0;
    act(() => result.current.verify());
    await waitFor(() => expect(result.current.verifyRows).toHaveLength(2));
    expect(rig.log.filter((e) => e.startsWith('record')).length).toBe(2);
    for (const row of result.current.verifyRows) {
      expect(row.target).not.toBeNull();
      expect(Math.abs(row.residual!)).toBeLessThan(0.6);
      expect(row.before).not.toBeNull();
    }
    expect(result.current.phase).toBe('done');
    expect(rig.log[rig.log.length - 1]).toBe('activate:5');
  });

  it('releases the audio input on unmount', async () => {
    const rig = makeRig({ slots: [0, 1], amps: AMPS });
    const hook = mount(rig, [0, 1]);
    hook.unmount();
    expect(rig.capture.stop).toHaveBeenCalled();
  });
});
