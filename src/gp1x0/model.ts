// Which Valeton pedal a MIDI port belongs to, from its name. Pure TypeScript, no DOM.
// Written for GP-200 Studio; not tested on a real GP-150 or GP-180 (the names are what such a pedal is expected to
// report, not something we have seen).

export type PortFamily = 'gp150' | 'gp180' | 'gp200' | 'unknown';

/**
 * Case-insensitive. The name must say "GP" and name exactly one of 150, 180, 200 ("GP-200", "GP200", "GP 150 MIDI").
 * A name that mentions 200 together with 150 or 180, or both 150 and 180, is 'unknown', like every name without a
 * model ("USB MIDI Device") and null.
 */
export function portFamily(name: string | null): PortFamily {
  if (!name) return 'unknown';
  const n = name.toLowerCase();
  if (!n.includes('gp')) return 'unknown';
  const nums = new Set(n.match(/(?<!\d)(?:150|180|200)(?!\d)/g) ?? []);
  if (nums.size !== 1) return 'unknown';
  const only = [...nums][0];
  return only === '150' ? 'gp150' : only === '180' ? 'gp180' : 'gp200';
}

export const isGp1x0Port = (name: string | null): boolean => {
  const f = portFamily(name);
  return f === 'gp150' || f === 'gp180';
};

export const FAMILY_LABEL: Readonly<Record<PortFamily, string>> = Object.freeze({
  gp150: 'GP-150',
  gp180: 'GP-180',
  gp200: 'GP-200',
  unknown: 'Unknown pedal',
});

export const familyLabel = (family: PortFamily): string => FAMILY_LABEL[family];
