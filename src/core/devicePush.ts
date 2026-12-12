import { getEffectParams } from './effectParams';
import type { GP200Preset } from './types';

/**
 * The subset of useMidiSend the live-push sequence needs. Kept as a narrow
 * interface so the sequence is unit-testable with a recording fake.
 */
export interface PresetPushSender {
  sendEffectChange: (blockIndex: number, effectId: number) => void;
  sendParamChange: (blockIndex: number, paramIndex: number, effectId: number, value: number) => void;
  sendToggle: (blockIndex: number, enabled: boolean) => void;
  /** Mirror the signal-chain order to the device (order = slotIndices in playback order). */
  sendReorder: (order: number[], send: number, ret: number) => void;
  sendAuthor: (author: string) => void;
  /** Per-patch master volume 0..100 (distinct from the VOL block's own knob). */
  sendPatchVolume: (value: number) => void;
  /** Per-patch pan, device-encoded: 0..50 right, 206..255 (256 + signed) left. */
  sendPatchPan: (deviceValue: number) => void;
  /** Per-patch tempo in BPM. */
  sendPatchTempo: (bpm: number) => void;
  /** Per-patch CTRL footswitch → effect-block mask (whole mask, not per-bit). */
  sendCtrlAssignment: (ctrlIndex: number, blockMask: number, state?: number) => void;
}

/** Times the push goes over the blocks; see pushPresetToDevice. */
export const PUSH_PASSES = 3;

export interface PushProgress {
  /** completed work units, one per block per pass */
  completed: number;
  /** total work units = blocks × PUSH_PASSES */
  total: number;
  /** 'configuring' = pass 1, 'finalizing' = the rest, 'done' = fully sent */
  phase: 'configuring' | 'finalizing' | 'done';
}

export interface PresetPushOptions {
  /** ms to wait after an effect change before writing that block's params */
  effectChangeSettleMs?: number;
  /** ms between consecutive param writes */
  interParamDelayMs?: number;
  /** ms after a block's toggle before moving on to the next block */
  interBlockDelayMs?: number;
  /** Injectable sleep, overridden in tests to record timing without waiting. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Aborts the push mid-flight. A full push takes ~15s; if the user loads
   * another preset meanwhile the caller aborts the in-flight one so two pushes
   * never interleave their param writes on the device.
   */
  signal?: AbortSignal;
  /** Progress callback, fired after each block and once more when done. */
  onProgress?: (progress: PushProgress) => void;
}

/**
 * Param indices of an effect's real controls, in the order that makes them all
 * stick. Both rules were found on hardware (fw 1.8.0) by klynam (#9):
 *   - the first message to a block is swallowed, so the first control goes out
 *     again later. It isn't always index 0: a cab's starts at 1.
 *   - switching a Sync or mode selector resets the knobs it governs, so those
 *     go before the knobs.
 */
export function controlWriteOrder(effectId: number): number[] {
  const controls = getEffectParams(effectId);
  if (controls.length === 0) return [];
  const first = controls[0];
  const selectors = controls.filter((control) => control.type !== 'knob');
  const knobs = controls.filter((control) => control.type === 'knob');
  const order = [first, ...selectors, ...knobs];
  // A selector can't go last, and by now has been sent twice anyway.
  if (first.type === 'knob') order.push(first);
  return order.map((control) => control.idx);
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Live-preview push: send a freshly-loaded preset to the connected GP-200
 * without saving it to a slot.
 *
 * Order per block matters: effect TYPE first (sub=0x14), then params (sub=0x18),
 * then the on/off state (sub=0x10). Without the effect change the device keeps
 * whatever algorithm it had and every param/toggle lands on the wrong effect (#80).
 *
 * Block addressing uses each effect's fixed slotIndex (0=PRE..10=VOL), NOT the
 * array/loop position. PRSTDecoder returns effects in playback (routing) order,
 * so for a reordered preset the array position diverges from slotIndex; the
 * device addresses live edits by the fixed block identity, so sending the array
 * position lands every write on the wrong physical block (#90). The chain ORDER
 * itself is a separate concern: sendReorder mirrors the routing so the device's
 * signal path matches the loaded preset (#90).
 *
 * #80 follow-up: a fixed settle alone cannot win the race. A param write targets
 * a parameter *inside* the algorithm the effect-change just selected; if it
 * arrives before the device finished loading that algorithm it is dropped and
 * the default value remains. Load time is variable; the simplest effect (EQ)
 * was ready right at 250ms (lost only its first param), complex algorithms
 * (amp/chorus/reverb) need longer (lost most params). Two defences:
 *   1. settle 400ms after each effect change (was 250).
 *   2. a SECOND param pass after every block is configured; by then all 11
 *      algorithms are loaded and settled, so any write that raced a still-
 *      loading block in pass 1 lands for sure on the re-send.
 *
 * Those two passes write all 15 raw params in index order, which still loses
 * some. A last pass rewrites each block's real controls in an order that holds
 * (see controlWriteOrder).
 */
export async function pushPresetToDevice(
  decoded: GP200Preset,
  sender: PresetPushSender,
  options: PresetPushOptions = {},
): Promise<void> {
  const settle = options.effectChangeSettleMs ?? 400;
  // 40ms between param writes. USB captures of real device/editor traffic show
  // the GP-200 never receives two *different* params closer than ~124ms apart,
  // and even same-target knob sweeps never drop below ~19ms. Our former 8ms
  // burst is a cadence the device never sees in the wild and it swallows it
  // (the dropped first-param-of-block was the #80 symptom). 40ms sits clear of
  // the device's processing window while keeping a full load reasonably fast.
  const paramGap = options.interParamDelayMs ?? 40;
  const blockGap = options.interBlockDelayMs ?? 10;
  const sleep = options.sleep ?? defaultSleep;
  const { signal, onProgress } = options;

  const total = decoded.effects.length * PUSH_PASSES;
  let completed = 0;

  const sendBlockParams = async (eff: GP200Preset['effects'][number]) => {
    const block = eff.slotIndex; // fixed block identity, not the array position (#90)
    for (let p = 0; p < eff.params.length; p++) {
      if (signal?.aborted) return;
      if (eff.params[p] !== undefined) {
        sender.sendParamChange(block, p, eff.effectId, eff.params[p]);
        await sleep(paramGap);
      }
    }
    // Re-send param 0 at the end of the block's burst. The device swallows the
    // FIRST param-change of a block (it opens the block's edit context), so
    // param 0 (always sent first) never lands during a load, even though the
    // identical message works when sent alone (manual knob edit). Re-sending it
    // after the others, when the context is already open, makes it stick (#80).
    if (!signal?.aborted && eff.params.length > 0 && eff.params[0] !== undefined) {
      sender.sendParamChange(block, 0, eff.effectId, eff.params[0]);
      await sleep(paramGap);
    }
  };

  // Pass 1: per block, effect type, settle, params, toggle.
  for (let i = 0; i < decoded.effects.length; i++) {
    if (signal?.aborted) return;
    const eff = decoded.effects[i];
    sender.sendEffectChange(eff.slotIndex, eff.effectId);
    await sleep(settle);
    if (signal?.aborted) return;
    await sendBlockParams(eff);
    if (signal?.aborted) return;
    sender.sendToggle(eff.slotIndex, eff.enabled);
    await sleep(blockGap);
    completed += 1;
    onProgress?.({ completed, total, phase: 'configuring' });
  }

  // Pass 2: every algorithm is loaded now, so re-send all params so writes that
  // raced a still-loading block in pass 1 are applied (#80).
  for (let i = 0; i < decoded.effects.length; i++) {
    if (signal?.aborted) return;
    await sendBlockParams(decoded.effects[i]);
    completed += 1;
    onProgress?.({ completed, total, phase: 'finalizing' });
  }

  if (signal?.aborted) return;
  // Mirror the signal-chain order last: block writes above are slot-addressed
  // (order-independent), so a single reorder after them applies the preset's
  // routing without racing the per-block edits. Sent standalone (like the
  // author) to dodge the device's first-message-of-a-burst swallow (#90).
  sender.sendReorder(
    decoded.effects.map((eff) => eff.slotIndex),
    decoded.fxLoopSend,
    decoded.fxLoopReturn,
  );
  await sleep(paramGap);
  // Per-patch settings (master VOL/PAN/TEMPO) are part of the preset just like
  // the block params; without them the device keeps the previous patch's
  // values (e.g. its master volume) for the freshly pushed preset. Pan goes
  // over the wire in the device's 0..255 encoding (left = 256 + signed value).
  sender.sendPatchVolume(decoded.patchVolume);
  await sleep(paramGap);
  sender.sendPatchPan(decoded.patchPan & 0xFF);
  await sleep(paramGap);
  sender.sendPatchTempo(decoded.patchTempo);
  await sleep(paramGap);
  // CTRL footswitch masks are per-patch too. Without this the device keeps the
  // PREVIOUS patch's assignments while the UI shows the new patch's , the two
  // silently disagree until the next save. Every switch is written, including
  // the cleared ones, so stale bits from the old patch can't survive.
  if (decoded.ctrlAssignments) {
    for (const assignment of decoded.ctrlAssignments) {
      if (signal?.aborted) return;
      sender.sendCtrlAssignment(
        assignment.ctrlIndex,
        assignment.blockMask,
        assignment.state ?? 0,
      );
      await sleep(paramGap);
    }
  }
  if (signal?.aborted) return;
  if (decoded.author) {
    sender.sendAuthor(decoded.author);
    await sleep(paramGap);
  }

  // Pass 3 goes after everything else, where it was proven on hardware.
  for (const eff of decoded.effects) {
    for (const p of controlWriteOrder(eff.effectId)) {
      if (signal?.aborted) return;
      if (eff.params[p] === undefined) continue;
      sender.sendParamChange(eff.slotIndex, p, eff.effectId, eff.params[p]);
      await sleep(paramGap);
    }
    completed += 1;
    onProgress?.({ completed, total, phase: 'finalizing' });
  }
  if (signal?.aborted) return;
  onProgress?.({ completed: total, total, phase: 'done' });
}
