import { describe, it, expect } from 'vitest';
import { controlWriteOrder, pushPresetToDevice, type PresetPushSender } from '@/core/devicePush';
import { EFFECT_PARAMS } from '@/core/effectParams';
import type { GP200Preset } from '@/core/types';

// Minimal recorder: logs every send and every sleep into one ordered array
// so we can assert both the message sequence and the settle timing.
function makeRecorder() {
  const events: string[] = [];
  const sender: PresetPushSender = {
    sendEffectChange: (b, e) => events.push(`fx:${b}:${e}`),
    sendParamChange: (b, p, _e, v) => events.push(`param:${b}:${p}:${v}`),
    sendToggle: (b, on) => events.push(`toggle:${b}:${on}`),
    sendReorder: (order, send, ret) => events.push(`reorder:${order.join(',')}:${send}:${ret}`),
    sendAuthor: (a) => events.push(`author:${a}`),
    sendPatchVolume: (value) => events.push(`patchvol:${value}`),
    sendPatchPan: (deviceValue) => events.push(`patchpan:${deviceValue}`),
    sendPatchTempo: (bpm) => events.push(`patchtempo:${bpm}`),
    sendCtrlAssignment: (ctrlIndex, blockMask, state) =>
      events.push(`ctrl:${ctrlIndex}:0x${blockMask.toString(16)}:${state}`),
  };
  const sleep = async (ms: number) => {
    events.push(`sleep:${ms}`);
  };
  return { events, sender, sleep };
}

// Two-block preset is enough to prove ordering across blocks.
function twoBlockPreset(): GP200Preset {
  return {
    effects: [
      { slotIndex: 0, enabled: true, effectId: 0x11, params: [5, 6] },
      { slotIndex: 1, enabled: false, effectId: 0x22, params: [7] },
    ],
    patchVolume: 50,
    patchPan: 0,
    patchTempo: 120,
    author: 'Tester',
  } as unknown as GP200Preset;
}

// A REORDERED preset: PRSTDecoder returns effects in playback order, so the
// array position (loop index) diverges from each block's fixed slotIndex.
// Here playback position 0 holds block-identity 3 (e.g. AMP) and position 1
// holds block-identity 0 (e.g. PRE). The device addresses blocks by their
// fixed slotIndex, so every send must carry slotIndex, NOT the array index (#90).
function reorderedPreset(): GP200Preset {
  return {
    effects: [
      { slotIndex: 3, enabled: true, effectId: 0x11, params: [5, 6] },
      { slotIndex: 0, enabled: false, effectId: 0x22, params: [7] },
    ],
    fxLoopSend: 4,
    fxLoopReturn: 4,
    patchVolume: 80,
    patchPan: -7,
    patchTempo: 132,
    author: 'Tester',
  } as unknown as GP200Preset;
}

describe('pushPresetToDevice', () => {
  it('waits 400ms after each effect change before writing its params', async () => {
    const { events, sender, sleep } = makeRecorder();
    await pushPresetToDevice(twoBlockPreset(), sender, { sleep });

    // Every effect-change is immediately followed by a 400ms settle so the
    // device can finish loading the algorithm before any param write (#80).
    events.forEach((e, i) => {
      if (e.startsWith('fx:')) {
        expect(events[i + 1]).toBe('sleep:400');
      }
    });
  });

  it('re-sends every param in a second pass after all blocks are configured', async () => {
    const { events, sender, sleep } = makeRecorder();
    await pushPresetToDevice(twoBlockPreset(), sender, { sleep });

    const nonSleep = events.filter((e) => !e.startsWith('sleep:'));

    // Per block, params go 0..N then param 0 is re-sent at the end (see the
    // param-0 test below). Both passes do this. So for block 0 ([5,6]) each pass
    // emits 0,1,0 and for block 1 ([7]) each pass emits 0,0.
    const paramEvents = nonSleep.filter((e) => e.startsWith('param:'));
    expect(paramEvents).toEqual([
      'param:0:0:5', 'param:0:1:6', 'param:0:0:5', // block 0, pass 1 (+ re-send p0)
      'param:1:0:7', 'param:1:0:7',                // block 1, pass 1 (+ re-send p0)
      'param:0:0:5', 'param:0:1:6', 'param:0:0:5', // block 0, pass 2
      'param:1:0:7', 'param:1:0:7',                // block 1, pass 2
    ]);

    // The whole second pass must come AFTER every effect-change and toggle,
    // i.e. once all algorithms are loaded and settled.
    const lastToggleIdx = nonSleep.map((e) => e.startsWith('toggle:')).lastIndexOf(true);
    const afterToggles = nonSleep.slice(lastToggleIdx + 1);
    expect(afterToggles.filter((e) => e.startsWith('param:'))).toEqual([
      'param:0:0:5', 'param:0:1:6', 'param:0:0:5', 'param:1:0:7', 'param:1:0:7',
    ]);
    expect(afterToggles.some((e) => e.startsWith('fx:') || e.startsWith('toggle:'))).toBe(false);
  });

  it('re-sends param 0 at the end of each block so it is never the swallowed first message', async () => {
    const { events, sender, sleep } = makeRecorder();
    await pushPresetToDevice(twoBlockPreset(), sender, { sleep });
    const nonSleep = events.filter((e) => !e.startsWith('sleep:'));

    // The device swallows the FIRST param-change of a block's burst (it opens the
    // block's edit context), so param 0 (always sent first) never lands unless
    // re-sent. Within block 0's pass-1 params, the sequence must be 0,1,0.
    const fx0 = nonSleep.indexOf('fx:0:17');
    const toggle0 = nonSleep.indexOf('toggle:0:true');
    const block0Params = nonSleep.slice(fx0 + 1, toggle0);
    expect(block0Params).toEqual(['param:0:0:5', 'param:0:1:6', 'param:0:0:5']);
    // ...and the last param of that block's burst is param 0 (not param 1).
    expect(block0Params[block0Params.length - 1]).toBe('param:0:0:5');
  });

  it('spaces consecutive param writes by 40ms so the device does not drop the burst (#80)', async () => {
    const { events, sender, sleep } = makeRecorder();
    await pushPresetToDevice(twoBlockPreset(), sender, { sleep });

    // Real USB captures show the GP-200 never receives two *different* params
    // closer than ~124ms, and even same-target knob sweeps never go below ~19ms.
    // Our former 8ms burst is a pattern the device never sees in the wild; it
    // swallows it. Each param write is now followed by a 40ms gap by default,
    // comfortably above the device's processing window (#80).
    events.forEach((e, i) => {
      if (e.startsWith('param:')) {
        expect(events[i + 1]).toBe('sleep:40');
      }
    });
  });

  it('sends the author last, after both param passes', async () => {
    const { events, sender, sleep } = makeRecorder();
    await pushPresetToDevice(twoBlockPreset(), sender, { sleep });
    const nonSleep = events.filter((e) => !e.startsWith('sleep:'));
    expect(nonSleep[nonSleep.length - 1]).toBe('author:Tester');
  });

  it('sends per-patch VOL/PAN/TEMPO in the finalize phase, after reorder and before author', async () => {
    const { events, sender, sleep } = makeRecorder();
    await pushPresetToDevice(reorderedPreset(), sender, { sleep });
    const nonSleep = events.filter((event) => !event.startsWith('sleep:'));

    // The previous patch's master settings must not leak into the pushed
    // preset. PAN travels device-encoded: -7 → 256 - 7 = 249.
    const reorderIdx = nonSleep.findIndex((event) => event.startsWith('reorder:'));
    const authorIdx = nonSleep.indexOf('author:Tester');
    const finalize = nonSleep.slice(reorderIdx + 1, authorIdx);
    expect(finalize).toEqual(['patchvol:80', 'patchpan:249', 'patchtempo:132']);
  });

  it('stops sending once the abort signal fires (no overlapping pushes)', async () => {
    const { events, sender } = makeRecorder();
    const ac = new AbortController();
    // Abort during the very first effect-change settle.
    let sleeps = 0;
    const sleep = async () => {
      sleeps += 1;
      if (sleeps === 1) ac.abort();
    };
    await pushPresetToDevice(twoBlockPreset(), sender, { sleep, signal: ac.signal });

    // Block 0's effect-change was sent before the abort; nothing after it should be.
    expect(events).toContain('fx:0:17');
    expect(events.some((e) => e.startsWith('param:'))).toBe(false);
    expect(events.some((e) => e.startsWith('toggle:'))).toBe(false);
    expect(events.some((e) => e.startsWith('author:'))).toBe(false);
    expect(events.some((e) => e.startsWith('patch'))).toBe(false);
    expect(events.some((e) => e === 'fx:1:34')).toBe(false);
  });

  it('addresses each block by its slotIndex, not array position, for a reordered preset (#90)', async () => {
    const { events, sender, sleep } = makeRecorder();
    await pushPresetToDevice(reorderedPreset(), sender, { sleep });
    const nonSleep = events.filter((e) => !e.startsWith('sleep:'));

    // Playback position 0 carries block-identity 3 → every send for it must use 3.
    expect(nonSleep).toContain('fx:3:17');
    expect(nonSleep).toContain('param:3:0:5');
    expect(nonSleep).toContain('param:3:1:6');
    expect(nonSleep).toContain('toggle:3:true');
    // Playback position 1 carries block-identity 0 → sends must use 0.
    expect(nonSleep).toContain('fx:0:34');
    expect(nonSleep).toContain('param:0:0:7');
    expect(nonSleep).toContain('toggle:0:false');

    // The buggy array-index addressing (position 0 → block 0, position 1 → block 1)
    // must NOT appear: the AMP would land on PRE and vice-versa.
    expect(nonSleep).not.toContain('fx:0:17'); // block-3 effect wrongly sent to block 0
    expect(nonSleep).not.toContain('fx:1:34'); // block-0 effect wrongly sent to block 1
    expect(nonSleep.some((e) => e.startsWith('toggle:1:'))).toBe(false);
  });

  it('sends the chain routing order once, after the block writes and before the author (#90)', async () => {
    const { events, sender, sleep } = makeRecorder();
    await pushPresetToDevice(reorderedPreset(), sender, { sleep });
    const nonSleep = events.filter((e) => !e.startsWith('sleep:'));

    // Exactly one reorder, carrying the effects' slotIndex order (playback order)
    // plus the FX-loop send/return positions.
    const reorders = nonSleep.filter((e) => e.startsWith('reorder:'));
    expect(reorders).toEqual(['reorder:3,0:4:4']);

    // It comes after every effect/param/toggle write (block addressing is
    // slot-fixed, so this only fixes the audio chain order) and before author.
    const reorderIdx = nonSleep.indexOf('reorder:3,0:4:4');
    const afterReorder = nonSleep.slice(reorderIdx + 1);
    expect(afterReorder.some((e) => e.startsWith('fx:') || e.startsWith('param:') || e.startsWith('toggle:'))).toBe(false);
    expect(afterReorder).toContain('author:Tester');
  });

  it('restores every CTRL mask so stale bits from the previous patch cannot survive', async () => {
    const { events, sender, sleep } = makeRecorder();
    const preset = {
      ...twoBlockPreset(),
      ctrlAssignments: [
        { ctrlIndex: 0, blockMask: 0x004, state: 1 },
        { ctrlIndex: 1, blockMask: 0x000, state: 0 },
        { ctrlIndex: 2, blockMask: 0x400 }, // state absent → sent as 0
      ],
    } as unknown as GP200Preset;

    await pushPresetToDevice(preset, sender, { sleep });

    const ctrlSends = events.filter((e) => e.startsWith('ctrl:'));
    // Cleared switches are written too , otherwise the previous patch's bits
    // would linger on the device while the UI shows none.
    expect(ctrlSends).toEqual(['ctrl:0:0x4:1', 'ctrl:1:0x0:0', 'ctrl:2:0x400:0']);

    // They land in the tail pass: after the reorder, before the author.
    const nonSleep = events.filter((e) => !e.startsWith('sleep:'));
    expect(nonSleep.indexOf('ctrl:0:0x4:1')).toBeGreaterThan(
      nonSleep.findIndex((e) => e.startsWith('reorder:')),
    );
    expect(nonSleep.indexOf('ctrl:2:0x400:0')).toBeLessThan(nonSleep.indexOf('author:Tester'));
  });

  it('sends no CTRL frames when the preset has no assignments', async () => {
    const { events, sender, sleep } = makeRecorder();
    await pushPresetToDevice(twoBlockPreset(), sender, { sleep });
    expect(events.some((e) => e.startsWith('ctrl:'))).toBe(false);
  });

  it('reports progress per block across every pass, ending with a done phase', async () => {
    const { sender, sleep } = makeRecorder();
    const updates: string[] = [];
    await pushPresetToDevice(twoBlockPreset(), sender, {
      sleep,
      onProgress: (p) => updates.push(`${p.phase}:${p.completed}/${p.total}`),
    });
    // 2 blocks × 3 passes = 6 work units; pass 1 = configuring, the rest = finalizing.
    expect(updates).toEqual([
      'configuring:1/6',
      'configuring:2/6',
      'finalizing:3/6',
      'finalizing:4/6',
      'finalizing:5/6',
      'finalizing:6/6',
      'done:6/6',
    ]);
  });

  it('stops between two params when aborted, not at the end of the block', async () => {
    const { events, sender } = makeRecorder();
    const ac = new AbortController();
    const sleep = async () => {
      if (events.some((e) => e.startsWith('param:'))) ac.abort();
    };
    await pushPresetToDevice(twoBlockPreset(), sender, { sleep, signal: ac.signal });
    expect(events).toEqual(['fx:0:17', 'param:0:0:5']);
  });

  it('finishes with each block\'s real controls in an order that sticks (#9)', async () => {
    const cab = 0x0A000000; // controls at 1, 5 and 6, none at 0
    const params = new Array(15).fill(0);
    params[1] = 62;
    params[5] = 80;
    params[6] = 9000;
    const { events, sender, sleep } = makeRecorder();
    const preset = {
      ...twoBlockPreset(),
      effects: [{ slotIndex: 5, enabled: true, effectId: cab, params }],
    } as unknown as GP200Preset;
    await pushPresetToDevice(preset, sender, { sleep });
    const nonSleep = events.filter((e) => !e.startsWith('sleep:'));
    expect(nonSleep.slice(nonSleep.indexOf('author:Tester') + 1)).toEqual([
      'param:5:1:62', 'param:5:1:62', 'param:5:5:80', 'param:5:6:9000', 'param:5:1:62',
    ]);
  });
});

describe('controlWriteOrder', () => {
  it('sends every control, the first one twice, and no selector after a knob', () => {
    for (const [id, controls] of Object.entries(EFFECT_PARAMS)) {
      if (controls.length === 0) continue;
      const order = controlWriteOrder(Number(id));
      const isKnob = (idx: number) => controls.find((c) => c.idx === idx)!.type === 'knob';
      expect(order[0]).toBe(controls[0].idx);
      const body = order.slice(1); // the first message is the one that gets lost
      expect(new Set(body)).toEqual(new Set(controls.map((c) => c.idx)));
      const firstKnob = body.findIndex(isKnob);
      if (firstKnob >= 0) expect(body.slice(firstKnob).every(isKnob)).toBe(true);
    }
  });

  it('has nothing to say about an effect it does not know', () => {
    expect(controlWriteOrder(0x11)).toEqual([]);
  });
});
