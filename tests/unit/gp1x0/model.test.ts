import { describe, expect, it } from 'vitest';
import { FAMILY_LABEL, familyLabel, isGp1x0Port, portFamily, type PortFamily } from '@/gp1x0';

describe('gp1x0 model', () => {
  const table: [string | null, PortFamily][] = [
    ['Valeton GP-200', 'gp200'],
    ['GP-200 MIDI 1', 'gp200'],
    ['gp200', 'gp200'],
    ['GP-150', 'gp150'],
    ['Valeton GP-150 MIDI 1', 'gp150'],
    ['gp-150', 'gp150'],
    ['GP-180', 'gp180'],
    ['GP-180 MIDI', 'gp180'],
    ['Valeton GP 180', 'gp180'],
    ['USB MIDI Device', 'unknown'],
    ['', 'unknown'],
    [null, 'unknown'],
    ['GP-200 / GP-150', 'unknown'],
    ['GP-200 180', 'unknown'],
    ['GP-150 GP-180', 'unknown'],
    ['GP-1500', 'unknown'],
  ];
  it.each(table)('portFamily(%j) is %s', (name, family) => {
    expect(portFamily(name)).toBe(family);
  });

  it('isGp1x0Port is true for a 150 or 180 only', () => {
    expect(isGp1x0Port('GP-150')).toBe(true);
    expect(isGp1x0Port('GP-180 MIDI')).toBe(true);
    expect(isGp1x0Port('Valeton GP-200')).toBe(false);
    expect(isGp1x0Port('USB MIDI Device')).toBe(false);
    expect(isGp1x0Port(null)).toBe(false);
  });

  it('has labels', () => {
    expect(familyLabel('gp150')).toBe('GP-150');
    expect(FAMILY_LABEL.gp180).toBe('GP-180');
    expect(FAMILY_LABEL.gp200).toBe('GP-200');
  });
});
