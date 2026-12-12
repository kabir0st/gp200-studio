import { useCallback, useEffect, useRef } from 'react';

interface Entry {
  last: number;
  timer: ReturnType<typeof setTimeout> | null;
  fn: (() => Promise<void>) | null;
  onError: (message: string) => void;
}

/**
 * Sends live edits to the pedal, at most one send per key every `gapMs`. While one is waiting, a newer one for the
 * same key replaces it, so a fast slider move ends with the last value and not a flood. Errors go to `onError`, never
 * out of here.
 */
export function useLiveSend(gapMs = 50) {
  const entries = useRef(new Map<string, Entry>());

  const run = useCallback((entry: Entry) => {
    entry.timer = null;
    const fn = entry.fn;
    entry.fn = null;
    if (!fn) return;
    entry.last = Date.now();
    Promise.resolve()
      .then(fn)
      .catch((err: unknown) => entry.onError(err instanceof Error ? err.message : String(err)));
  }, []);

  const send = useCallback(
    (key: string, fn: () => Promise<void>, onError: (message: string) => void) => {
      let entry = entries.current.get(key);
      if (!entry) {
        entry = { last: 0, timer: null, fn: null, onError };
        entries.current.set(key, entry);
      }
      entry.fn = fn;
      entry.onError = onError;
      if (entry.timer) return;
      const wait = Math.max(0, entry.last + gapMs - Date.now());
      if (wait === 0) run(entry);
      else {
        const e = entry;
        e.timer = setTimeout(() => run(e), wait);
      }
    },
    [gapMs, run],
  );

  /** Forget everything that is waiting (the working copy changed to another patch). */
  const cancelAll = useCallback(() => {
    for (const e of entries.current.values()) {
      if (e.timer) clearTimeout(e.timer);
      e.timer = null;
      e.fn = null;
    }
  }, []);

  useEffect(() => {
    const map = entries.current;
    return () => {
      for (const e of map.values()) if (e.timer) clearTimeout(e.timer);
      map.clear();
    };
  }, []);

  return { send, cancelAll };
}
