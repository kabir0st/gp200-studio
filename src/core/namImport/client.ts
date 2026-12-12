/**
 * Promise API for the NAM import. Runs in a Web Worker when there is one (the page), otherwise on the
 * main thread in slices (tests, jsdom). Cancel with an AbortSignal: the worker is terminated, or the
 * main-thread job stops at its next progress report.
 */
import { makeGuitarSample } from './guitarSample.ts';
import { runImport, type ImportProgress, type ImportResult, type ImportStage } from './pipeline.ts';
import type { WorkerMessage, WorkerRequest } from './worker.ts';

export type { ImportResult, ImportStage, QualitySummary, NamDescription, PreviewSignals } from './pipeline.ts';
export { qualitySentence } from './pipeline.ts';

export interface ImportOptions {
  signal?: AbortSignal;
  /** Sample rate of `dryPcm` (default 48000). The built-in sample is made at this rate too. */
  dryRate?: number;
  /** Never use a Web Worker (tests) */
  mainThread?: boolean;
}

export type ImportProgressCallback = (stage: ImportStage | string, fraction: number) => void;

export class ImportCancelled extends Error {
  constructor() {
    super('The import was cancelled.');
    this.name = 'AbortError';
  }
}

const nextTurn = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** Convert a .nam file's text and render previews. Rejects with ImportCancelled when aborted, or with a plain-English Error. */
export async function importNam(text: string, dryPcm?: Float32Array, onProgress: ImportProgressCallback = () => {}, options: ImportOptions = {}): Promise<ImportResult> {
  const { signal } = options;
  const dryRate = options.dryRate ?? 48000;
  if (signal?.aborted) throw new ImportCancelled();
  const dry = dryPcm ?? makeGuitarSample(dryRate);
  if (typeof Worker !== 'undefined' && !options.mainThread) return viaWorker(text, dry, dryRate, onProgress, signal);
  return onMainThread(text, dry, dryRate, onProgress, signal);
}

function viaWorker(text: string, dry: Float32Array, dryRate: number, onProgress: ImportProgressCallback, signal?: AbortSignal): Promise<ImportResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    const finish = (fn: () => void): void => {
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
      fn();
    };
    const onAbort = (): void => finish(() => reject(new ImportCancelled()));
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.onmessage = (e: MessageEvent<WorkerMessage>) => {
      const m = e.data;
      if (m.type === 'progress') onProgress(m.stage, m.fraction);
      else if (m.type === 'done') finish(() => resolve(m.result));
      else finish(() => reject(new Error(m.message)));
    };
    worker.onerror = (e: ErrorEvent) => finish(() => reject(new Error(e.message || 'The import worker failed.')));
    // the dry sound is copied, not transferred: the caller may keep using it
    const req: WorkerRequest = { text, dry: dry.slice(), dryRate };
    worker.postMessage(req);
  });
}

async function onMainThread(text: string, dry: Float32Array, dryRate: number, onProgress: ImportProgressCallback, signal?: AbortSignal): Promise<ImportResult> {
  await nextTurn();
  if (signal?.aborted) throw new ImportCancelled();
  const report: ImportProgress = (stage, fraction) => {
    if (signal?.aborted) throw new ImportCancelled();
    onProgress(stage, fraction);
  };
  return runImport(text, dry, dryRate, report);
}
