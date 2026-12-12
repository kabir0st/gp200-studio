import { useCallback, useEffect, useRef, useState } from 'react';

type Ask = { kind: 'close' } | { kind: 'tab'; id: string };

/**
 * Stops Patch Settings from dropping an unapplied footswitch draft. Every way
 * out (Esc, the X, a click outside, another tab) goes through here and asks
 * first. `requestClose` keeps one identity because Dialog moves the focus
 * whenever its onClose changes.
 */
export function useFsDraftGuard(open: boolean, tab: string, close: () => void, setTab: (id: string) => void) {
  const [pending, setPending] = useState(0);
  const [ask, setAsk] = useState<Ask | null>(null);

  useEffect(() => {
    if (!open) setAsk(null);
  }, [open]);

  const latest = useRef({ tab, close, setTab, pending, ask });
  useEffect(() => {
    latest.current = { tab, close, setTab, pending, ask };
  });

  const requestClose = useCallback(() => {
    const cur = latest.current;
    if (cur.ask) setAsk(null);
    else if (cur.pending > 0) setAsk({ kind: 'close' });
    else cur.close();
  }, []);

  const requestTab = useCallback((id: string) => {
    const cur = latest.current;
    if (id !== cur.tab && cur.pending > 0) setAsk({ kind: 'tab', id });
    else cur.setTab(id);
  }, []);

  const keepEditing = useCallback(() => setAsk(null), []);

  const discard = useCallback(() => {
    const cur = latest.current;
    setAsk(null);
    setPending(0);
    if (cur.ask?.kind === 'tab') cur.setTab(cur.ask.id);
    else cur.close();
  }, []);

  return { ask, setPending, requestClose, requestTab, keepEditing, discard };
}
