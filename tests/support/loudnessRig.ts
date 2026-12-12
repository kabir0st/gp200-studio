import { vi } from 'vitest';
import { createDefaultPreset } from '@/core/defaultPreset';
import type { SlotWrite } from '@/core/patchBackup';
import type { GP200Preset } from '@/core/types';
import type { LoudnessCapture } from '@/hooks/useLoudnessMatch';

// A pedal plus a capture for loudness tests: the sound at each slot is a sine
// of a known size, scaled by the patch volume (volume / 50) like the real pedal.

const RATE = 16000;

function sine(amplitude: number, seconds: number): Float32Array {
  const out = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * 997 * i) / RATE);
  return out;
}

/** A pedal whose output level follows the patch volume (volume / 50), like the real one. */
export function makeRig(opts: {
  slots: number[];
  amps: Record<number, number>;
  volumes?: Record<number, number>;
  start?: number;
  blockRecord?: (slot: number, call: number) => boolean;
}) {
  const log: string[] = [];
  const volumes = new Map<number, number>(opts.slots.map((s) => [s, opts.volumes?.[s] ?? 40]));
  const names = new Map<number, string>(opts.slots.map((s) => [s, `Patch ${s}`]));
  let selected: number | null = opts.start ?? 5;
  const calls = new Map<number, number>();

  const activate = vi.fn(async (slot: number) => { log.push(`activate:${slot}`); selected = slot; });
  const readPatch = vi.fn(async (slot: number): Promise<GP200Preset> => {
    log.push(`read:${slot}`);
    return { ...createDefaultPreset(), patchName: names.get(slot)!, patchVolume: volumes.get(slot)! };
  });
  const record = vi.fn(async (seconds: number, signal: AbortSignal) => {
    const slot = selected!;
    const call = (calls.get(slot) ?? 0) + 1;
    calls.set(slot, call);
    log.push(`record:${slot}:${seconds}`);
    if (opts.blockRecord?.(slot, call)) {
      await new Promise<void>((_, reject) => {
        signal.addEventListener('abort', () => {
          const err = new Error('Stopped');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }
    const amp = (opts.amps[slot] ?? 0) * (volumes.get(slot)! / 50);
    return { samples: sine(amp, seconds), sampleRate: RATE };
  });
  const capture: LoudnessCapture = {
    start: vi.fn(async () => ({ label: 'GP-200 Analog Surround 2.1' })),
    record,
    getLevel: () => 0.5,
    stop: vi.fn(),
  };
  const writeSlots = vi.fn(async (writes: SlotWrite[], backup: boolean) => {
    log.push(`write:${writes.map((w) => w.slot).join(',')}:${backup}`);
    for (const w of writes) volumes.set(w.slot, w.preset.patchVolume);
    return { complete: true, message: `${writes.length} patches written.` };
  });
  return { log, volumes, names, activate, readPatch, record, capture, writeSlots };
}

export type Rig = ReturnType<typeof makeRig>;
