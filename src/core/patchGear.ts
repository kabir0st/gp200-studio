// What each patch is built from: the effect id and on/off state of its 11
// blocks. Read once with the name scan, cached like the names, used by the
// patch filters.
//
// Block membership comes from the fixed block order (SLOT_MODULES), never from
// EFFECT_MAP[id].module of the effect a patch holds: EFFECT_MAP lists an id
// under the first module that claims it, so a boost can sit under PRE while a
// patch uses it in the DST block. The editor's EffectPicker lists a block's
// models with getEffectsByModule(module of the block) (no name de-duplication,
// so SnapTone shows many times); blockModelOptions uses the same call and then
// folds equal names into one option.

import { EFFECT_MAP, getEffectName, getEffectsByModule, SLOT_MODULES } from './effectNames';
import type { GP200Preset } from './types';

export const BLOCK_COUNT = SLOT_MODULES.length;
const GEAR_SLOTS = 256;
const CACHE_VERSION = 1;

export interface PatchGear {
  /** the 11 effect ids, by block index */
  ids: number[];
  /** bit i = block i is switched on */
  on: number;
}

/** The effect ids and on bits of a preset (a missing block reads as id 0, off). */
export function gearOf(preset: GP200Preset): PatchGear {
  const ids: number[] = Array<number>(BLOCK_COUNT).fill(0);
  let on = 0;
  for (const fx of preset.effects) {
    if (fx.slotIndex < 0 || fx.slotIndex >= BLOCK_COUNT) continue;
    ids[fx.slotIndex] = fx.effectId;
    if (fx.enabled) on |= 1 << fx.slotIndex;
  }
  return { ids, on };
}

/** Whether block `block` is switched on. */
export function isBlockOn(gear: PatchGear, block: number): boolean {
  return (gear.on & (1 << block)) !== 0;
}

export function gearCacheKey(deviceType: number, portName: string | null): string {
  return `gp200:gear:${deviceType}:${portName ?? 'unknown'}`;
}

function validGear(entry: unknown): PatchGear | null | undefined {
  if (entry === null) return null;
  if (!Array.isArray(entry) || entry.length !== BLOCK_COUNT + 1) return undefined;
  if (!entry.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0)) return undefined;
  const [on, ...ids] = entry as number[];
  return on < 1 << BLOCK_COUNT ? { ids, on } : undefined;
}

/** Read the cached gear list: 256 entries, or null on miss / bad data / no storage. */
export function loadCachedGear(key: string): (PatchGear | null)[] | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    return null;
  }
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const env = parsed as { v?: unknown; gear?: unknown };
  if (env.v !== CACHE_VERSION || !Array.isArray(env.gear) || env.gear.length !== GEAR_SLOTS) return null;
  const out: (PatchGear | null)[] = [];
  for (const entry of env.gear) {
    const gear = validGear(entry);
    if (gear === undefined) return null;
    out.push(gear);
  }
  return out;
}

/** Store the gear list compactly as [on, ...ids] or null; errors are swallowed. */
export function saveCachedGear(key: string, gear: (PatchGear | null)[]): void {
  const compact = gear.map((g) => (g ? [g.on, ...g.ids] : null));
  try {
    localStorage.setItem(key, JSON.stringify({ v: CACHE_VERSION, updatedAt: Date.now(), gear: compact }));
  } catch {
    // Private mode / quota / storage off: the cache is best effort.
  }
}

/** Models selectable in a block, one per display name (the first id carries it), sorted by name. */
export function blockModelOptions(block: number): { effectId: number; name: string }[] {
  const module = SLOT_MODULES[block];
  if (!module) return [];
  const seen = new Set<string>();
  const options: { effectId: number; name: string }[] = [];
  for (const effect of getEffectsByModule(module)) {
    if (seen.has(effect.name)) continue;
    seen.add(effect.name);
    options.push(effect);
  }
  return options;
}

/** Whether `name` is one of the models the block offers (what a gear filter clause may hold). */
export function isBlockModel(block: number, name: string): boolean {
  return blockModelOptions(block).some((option) => option.name === name);
}

/** Every effect id that displays as `name` (they count as one model). */
export function effectIdsNamed(name: string): number[] {
  return Object.entries(EFFECT_MAP)
    .filter(([id]) => getEffectName(Number(id)) === name)
    .map(([id]) => Number(id));
}
