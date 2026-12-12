/// <reference lib="webworker" />
/**
 * Web Worker for the NAM import: runs the whole job off the page's thread. Messages in:
 * { text, dry?, dryRate }. Messages out: { type: 'progress', stage, fraction },
 * { type: 'done', result } or { type: 'error', message }. Cancelling is done by the page
 * terminating the worker.
 */
import { runImport } from './pipeline.ts';

export interface WorkerRequest {
  text: string;
  dry?: Float32Array;
  dryRate: number;
}

export type WorkerMessage =
  | { type: 'progress'; stage: string; fraction: number }
  | { type: 'done'; result: ReturnType<typeof runImport> }
  | { type: 'error'; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const { text, dry, dryRate } = event.data;
  try {
    const result = runImport(text, dry, dryRate, (stage, fraction) => scope.postMessage({ type: 'progress', stage, fraction } satisfies WorkerMessage));
    const p = result.previews;
    scope.postMessage({ type: 'done', result } satisfies WorkerMessage, [result.blob.buffer, p.dry.buffer, p.nam.buffer, p.pedal.buffer].filter((b, i, a) => a.indexOf(b) === i) as ArrayBuffer[]);
  } catch (e) {
    scope.postMessage({ type: 'error', message: e instanceof Error ? e.message : 'The import failed.' } satisfies WorkerMessage);
  }
};
