// Lookups over the GP-150 / GP-180 effect list (names and knob ranges only, see catalogData.ts for the source).
import { BLOCKS } from './protocol';
import { CATALOG_DATA } from './catalogData';

export interface CatalogKnob {
  kind: 'Knob' | 'Switch' | 'Combox';
  name: string;
  /** Parameter slot in the patch block and in live edits. */
  id: number;
  default: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  /** Choice labels, labels[value - min]. */
  labels?: string[];
  /** Id of the knob this Switch turns into note values, when it is a sync switch. */
  sync?: number;
}

export interface CatalogModel {
  name: string;
  code: number;
  knobs: CatalogKnob[];
}

export interface CatalogData {
  modules: { module: string; algs: CatalogModel[] }[];
}

const byModule = new Map(
  CATALOG_DATA.modules.map((m) => [m.module, new Map(m.algs.map((a) => [a.code >>> 0, a]))]),
);

function moduleName(block: number | string): string {
  return typeof block === 'number' ? (BLOCKS[block] ?? '') : block.toUpperCase();
}

/** The model with effect id `fxid` in a block (index or name), if the list has it. */
export function modelByFxid(fxid: number, block: number | string): CatalogModel | undefined {
  return byModule.get(moduleName(block))?.get(fxid >>> 0);
}

/** Every model of a block, in the order of the list. */
export function modelsForBlock(block: number | string): CatalogModel[] {
  return CATALOG_DATA.modules.find((m) => m.module === moduleName(block))?.algs ?? [];
}

/** A value inside the knob's range, on its step. */
export function clampParam(knob: CatalogKnob, value: number): number {
  const v = Math.min(knob.max, Math.max(knob.min, Number(value)));
  const stepped = knob.step > 0 ? knob.min + Math.round((v - knob.min) / knob.step) * knob.step : v;
  return Number(stepped.toFixed(6));
}

/** Text for an effect id the list does not know. */
export function unknownModelName(fxid: number): string {
  return `Effect 0x${(fxid >>> 0).toString(16).padStart(8, '0')}`;
}
