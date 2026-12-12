// File helpers for the GP-150 / GP-180 page: names, reading, and what a picked file is.
import { detectPrstModel, type Gp1x0Model } from '@/gp1x0';

export const MODEL_LABEL: Readonly<Record<Gp1x0Model, string>> = { gp150: 'GP-150', gp180: 'GP-180' };

/** Letters, digits, space, dash and underscore only. */
export function safeStem(name: string, fallback = 'patch'): string {
  const s = name.replace(/[^A-Za-z0-9 _-]/g, ' ').replace(/\s+/g, ' ').trim();
  return s || fallback;
}

export const patchFileName = (name: string): string => `${safeStem(name)}.prst`;

/** "001 Name.prst", slot counted from 0, shown from 1 like on the pedal. */
export const slotFileName = (slot: number, name: string): string =>
  `${String(slot + 1).padStart(3, '0')} ${safeStem(name, 'patch')}.prst`;

export function readFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer().then((b) => new Uint8Array(b));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'));
    reader.readAsArrayBuffer(file);
  });
}

export type OpenedFile =
  | { id: number; name: string; ok: true; bytes: Uint8Array; fileModel: Gp1x0Model | 'unknown-1x0' }
  | { id: number; name: string; ok: false; bytes: null; message: string; gp200: boolean };

let nextId = 1;

export function classifyFile(name: string, bytes: Uint8Array): OpenedFile {
  const id = nextId++;
  const kind = detectPrstModel(bytes);
  if (kind.kind === 'gp1x0') return { id, name, ok: true, bytes, fileModel: kind.model };
  if (kind.kind === 'gp200') {
    return { id, name, ok: false, bytes: null, gp200: true, message: 'This is a GP-200 patch. Open it in the main editor.' };
  }
  return {
    id,
    name,
    ok: false,
    bytes: null,
    gp200: false,
    message: `This file is not a GP-150 or GP-180 patch: ${kind.reason}. Those files are 1128 bytes long.`,
  };
}

/** The sentence shown when a file was made for another model than the one in use, or its checksum fits neither. */
export function fileNotice(fileModel: Gp1x0Model | 'unknown-1x0', inUse: Gp1x0Model): string | null {
  if (fileModel === 'unknown-1x0') {
    return `The checksum in this file does not fit a GP-150 or a GP-180. You can look at it. When you save it, it gets the right checksum for your ${MODEL_LABEL[inUse]}.`;
  }
  if (fileModel === inUse) return null;
  return `This file is a ${MODEL_LABEL[fileModel]} patch and you are working on a ${MODEL_LABEL[inUse]}. The two use the same layout; only a checksum differs. When you save it, it gets the checksum for your ${MODEL_LABEL[inUse]}.`;
}
