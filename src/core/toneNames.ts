/**
 * Names the pedal gives its User IR and SnapTone slots, kept in a tiny store so
 * effect names (pickers, chain labels, filters) can show "Fender Twin" instead
 * of "User IR". Keys are effect ids; a slot with no real name has no entry.
 */
import { TONE_DEFAULT_NAMES, toneEffectId, type ToneKind } from './toneSlots';
import { USER_IR_SLOTS } from './userIr';

let names = new Map<number, string>();
let version = 0;
const listeners = new Set<() => void>();

function same(a: Map<number, string>, b: Map<number, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, name] of a) if (b.get(id) !== name) return false;
  return true;
}

function apply(next: Map<number, string>): void {
  if (same(names, next)) return;
  names = next;
  version += 1;
  listeners.forEach((fn) => fn());
}

/** Replace the store with a map of effect id -> name. Blank and default names are skipped. */
export function setToneNames(input: ReadonlyMap<number, string>): void {
  const next = new Map<number, string>();
  for (const [id, raw] of input) {
    const name = raw.trim();
    if (name && name !== TONE_DEFAULT_NAMES.ir && name !== TONE_DEFAULT_NAMES.snaptone) next.set(id, name);
  }
  apply(next);
}

/** Seed from the pedal's name list: [0..19] are User IRs, [20..29] SnapTones. */
export function setToneNamesFromList(list: readonly string[]): void {
  const map = new Map<number, string>();
  list.forEach((name, i) => {
    const kind: ToneKind = i < USER_IR_SLOTS ? 'ir' : 'snaptone';
    const slot = kind === 'ir' ? i : i - USER_IR_SLOTS;
    if (kind === 'snaptone' && slot >= 10) return;
    map.set(toneEffectId(kind, slot), name);
  });
  setToneNames(map);
}

export function clearToneNames(): void {
  apply(new Map());
}

export function getToneName(effectId: number): string | undefined {
  return names.get(effectId);
}

export function subscribeToneNames(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function getToneNamesVersion(): number {
  return version;
}
