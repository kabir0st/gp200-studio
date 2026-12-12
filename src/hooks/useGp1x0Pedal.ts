import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Gp1x0Session,
  createWebMidiTransport,
  guardedWriteSlot,
  parsePrst,
  portFamily,
  type GuardedWriteResult,
  type Gp1x0Model,
  type Gp1x0Timing,
} from '@/gp1x0';
import { isVirtualPortName, summarisePortNames } from '@/core/midiPortDiagnostics';

// The GP-150 / GP-180 side of Web MIDI. It is the mirror image of the GP-200 hook: it opens only ports whose name says
// GP-150 or GP-180 (or that the player picked by hand, together with a model), never a port that says GP-200, and it
// sends nothing to any port before that is decided. Not tested on a real GP-150 or GP-180.

export interface Gp1x0Pedal {
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  errorMessage: string | null;
  portName: string | null;
  detectedFamily: 'gp150' | 'gp180' | null;
  model: 'gp150' | 'gp180' | null;
  modelSure: boolean;
  firmware: string | null;
  candidatePorts: { id: string; name: string }[];
  connect(opts?: { portId?: string; model?: 'gp150' | 'gp180' }): Promise<void>;
  disconnect(): Promise<void>;
  names: string[];
  namesLoaded: number;
  currentSlot: number | null;
  currentPrst: Uint8Array | null;
  readSlot(slot: number): Promise<Uint8Array>;
  selectSlot(slot: number): Promise<Uint8Array>;
  refreshCurrent(): Promise<void>;
  backupAll(onProgress?: (done: number, total: number) => void): Promise<{ slot: number; name: string; prst: Uint8Array }[]>;
  setParam(block: number, param: number, fxid: number, value: number): Promise<void>;
  setBlockEnabled(block: number, on: boolean): Promise<void>;
  writeEnabled: boolean;
  setWriteEnabled(on: boolean): void;
  writeSlot(
    slot: number,
    prst: Uint8Array,
    saveBackup: (fileName: string, bytes: Uint8Array) => Promise<boolean>,
    onStep?: (t: string) => void,
  ): Promise<GuardedWriteResult>;
}

export interface UseGp1x0PedalOptions {
  /** Session timing; tests shorten it. */
  timing?: Partial<Gp1x0Timing>;
}

const SLOT_COUNT = 200;
const emptyNames = (): string[] => Array.from({ length: SLOT_COUNT }, () => '');
const NOT_CONNECTED = 'Not connected to a GP-150 or GP-180. Connect first.';
export const GP200_MESSAGE = 'That is a GP-200. Use the main editor.';
/** After the pedal reports a knob or switch, wait this long for it to stop before reading the patch again. */
const REFRESH_DEBOUNCE_MS = 200;

type Family = 'gp150' | 'gp180';
type Plan =
  | { ok: true; input: MIDIInput; output: MIDIOutput; model: Family; detected: Family | null; modelSure: true }
  | { ok: false; message: string; candidates: { id: string; name: string }[] };

const live = <T extends MIDIPort>(map: ReadonlyMap<string, T> | undefined): T[] =>
  Array.from(map?.values() ?? []).filter((p) => p.state !== 'disconnected');
const is1x0 = (name: string | null | undefined): name is string => {
  const f = portFamily(name ?? null);
  return f === 'gp150' || f === 'gp180';
};

function candidatesOf(inputs: MIDIInput[], outputs: MIDIOutput[], only1x0: boolean): { id: string; name: string }[] {
  const byName = new Map<string, string>();
  for (const p of [...outputs, ...inputs] as MIDIPort[]) {
    const name = p.name ?? '';
    const family = portFamily(name);
    if (!name || family === 'gp200' || isVirtualPortName(name)) continue;
    if (only1x0 && family === 'unknown') continue;
    if (!byName.has(name)) byName.set(name, p.id);
  }
  return Array.from(byName, ([name, id]) => ({ id, name }));
}

/** Decide which ports to open, if any. Opens nothing and sends nothing. */
function planPorts(access: MIDIAccess, pick: { portId?: string; model?: Family } | undefined): Plan {
  const inputs = live<MIDIInput>(access.inputs);
  const outputs = live<MIDIOutput>(access.outputs);
  const seen = [...inputs, ...outputs].map((p) => p.name ?? '');

  if (pick?.portId) {
    const picked = [...inputs, ...outputs].find((p) => p.id === pick.portId);
    if (!picked) {
      return { ok: false, message: 'That MIDI port is not there any more. Check the cable and try again.', candidates: candidatesOf(inputs, outputs, false) };
    }
    const name = picked.name ?? '';
    const family = portFamily(name);
    if (family === 'gp200') return { ok: false, message: GP200_MESSAGE, candidates: [] };
    const model: Family | null = family === 'gp150' || family === 'gp180' ? family : (pick.model ?? null);
    if (!model) {
      return { ok: false, message: 'Choose whether this is a GP-150 or a GP-180, then connect again.', candidates: candidatesOf(inputs, outputs, false) };
    }
    const input = inputs.find((p) => p.name === name);
    const output = outputs.find((p) => p.name === name);
    if (!input || !output) {
      return {
        ok: false,
        message: `I found "${name}" only as ${input ? 'an input' : 'an output'}, and I need both to talk to the pedal.`,
        candidates: candidatesOf(inputs, outputs, false),
      };
    }
    return { ok: true, input, output, model, detected: family === 'unknown' ? null : family, modelSure: true };
  }

  const ins = inputs.filter((p) => is1x0(p.name));
  const outs = outputs.filter((p) => is1x0(p.name));
  if (ins.length === 0 && outs.length === 0) {
    const hasGp200 = [...inputs, ...outputs].some((p) => portFamily(p.name) === 'gp200');
    const candidates = candidatesOf(inputs, outputs, false);
    if (hasGp200 && candidates.length === 0) return { ok: false, message: GP200_MESSAGE, candidates: [] };
    if (candidates.length > 0) {
      return {
        ok: false,
        message:
          (hasGp200 ? `${GP200_MESSAGE} ` : '') +
          'No MIDI port says GP-150 or GP-180. If one of these is your pedal, pick it and say which model it is.',
        candidates,
      };
    }
    const list = summarisePortNames(seen);
    return {
      ok: false,
      message: `I could not find a GP-150 or GP-180. ${list.length ? `The browser sees: ${list.join(', ')}.` : 'The browser sees no MIDI ports at all.'} Check the USB cable and that the pedal is on.`,
      candidates: [],
    };
  }
  const families = new Set([...ins, ...outs].map((p) => portFamily(p.name)));
  const input = ins[0];
  const output = outs[0];
  const family = portFamily(output?.name ?? null);
  if (families.size !== 1 || !input || !output || portFamily(input.name) !== family || (family !== 'gp150' && family !== 'gp180')) {
    return {
      ok: false,
      message: 'I found more than one GP-150 or GP-180 port and cannot tell which belongs together. Pick the one you want.',
      candidates: candidatesOf(inputs, outputs, true),
    };
  }
  return { ok: true, input, output, model: family, detected: family, modelSure: true };
}

async function requestAccess(): Promise<MIDIAccess> {
  if (typeof navigator === 'undefined' || !('requestMIDIAccess' in navigator)) {
    throw new Error('This browser cannot talk to MIDI devices. Use Chrome, Edge or Brave on a computer.');
  }
  let access: MIDIAccess;
  try {
    access = await (navigator as Navigator).requestMIDIAccess({ sysex: true });
  } catch (err) {
    const { name } = err as { name?: string };
    if (name === 'SecurityError' || name === 'NotAllowedError') {
      throw new Error(
        'The browser refused MIDI permission. Allow MIDI (with "control and reprogram devices") for this site in the address bar, then connect again.',
        { cause: err },
      );
    }
    throw err instanceof Error ? err : new Error(String(err));
  }
  if (access.sysexEnabled === false) {
    throw new Error('The browser allowed MIDI but without SysEx, which the pedal needs. Allow "control and reprogram devices" for this site, then connect again.');
  }
  return access;
}

export function useGp1x0Pedal(options: UseGp1x0PedalOptions = {}): Gp1x0Pedal {
  const [status, setStatus] = useState<Gp1x0Pedal['status']>('disconnected');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [portName, setPortName] = useState<string | null>(null);
  const [detectedFamily, setDetectedFamily] = useState<Family | null>(null);
  const [model, setModel] = useState<Family | null>(null);
  const [modelSure, setModelSure] = useState(false);
  const [firmware, setFirmware] = useState<string | null>(null);
  const [candidatePorts, setCandidatePorts] = useState<{ id: string; name: string }[]>([]);
  const [names, setNames] = useState<string[]>(emptyNames);
  const [namesLoaded, setNamesLoaded] = useState(0);
  const [currentSlot, setCurrentSlot] = useState<number | null>(null);
  const [currentPrst, setCurrentPrst] = useState<Uint8Array | null>(null);
  const [writeEnabled, setWriteEnabledState] = useState(false);

  const sessionRef = useRef<Gp1x0Session | null>(null);
  const accessRef = useRef<MIDIAccess | null>(null);
  const statusRef = useRef<Gp1x0Pedal['status']>('disconnected');
  const modelSureRef = useRef(false);
  const writeEnabledRef = useRef(false);
  const genRef = useRef(0);
  const unsubRef = useRef<(() => void) | null>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timingRef = useRef(options.timing);
  timingRef.current = options.timing;

  const setStatusBoth = (s: Gp1x0Pedal['status']): void => {
    statusRef.current = s;
    setStatus(s);
  };
  const setWrite = (on: boolean): void => {
    writeEnabledRef.current = on;
    setWriteEnabledState(on);
  };

  const resetState = useCallback((): void => {
    setPortName(null);
    setDetectedFamily(null);
    setModel(null);
    setModelSure(false);
    modelSureRef.current = false;
    setFirmware(null);
    setNames(emptyNames());
    setNamesLoaded(0);
    setCurrentSlot(null);
    setCurrentPrst(null);
    writeEnabledRef.current = false;
    setWriteEnabledState(false);
  }, []);

  /** Close everything this hook opened; safe to call at any time. */
  const teardown = useCallback(async (): Promise<void> => {
    genRef.current++;
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = null;
    unsubRef.current?.();
    unsubRef.current = null;
    if (accessRef.current) accessRef.current.onstatechange = null;
    accessRef.current = null;
    const session = sessionRef.current;
    sessionRef.current = null;
    try {
      await session?.close();
    } catch {
      // closing a dead connection is not an error
    }
  }, []);

  const disconnect = useCallback(async (): Promise<void> => {
    await teardown();
    resetState();
    setCandidatePorts([]);
    setErrorMessage(null);
    setStatusBoth('disconnected');
  }, [teardown, resetState]);

  useEffect(
    () => () => {
      void teardown();
    },
    [teardown],
  );

  const need = (): Gp1x0Session => {
    const s = sessionRef.current;
    if (!s || statusRef.current !== 'connected') throw new Error(NOT_CONNECTED);
    return s;
  };

  const readCurrent = useCallback(async (session: Gp1x0Session, gen: number): Promise<void> => {
    const { slot, prst } = await session.readEditBuffer();
    if (gen !== genRef.current) return;
    setCurrentPrst(prst);
    setCurrentSlot(slot < SLOT_COUNT ? slot : session.currentSlot);
  }, []);

  const readNames = useCallback(async (session: Gp1x0Session, gen: number): Promise<void> => {
    const list = await session.readPresetNames();
    if (gen !== genRef.current) return;
    const next = emptyNames();
    for (const e of list) if (e.slot >= 0 && e.slot < SLOT_COUNT) next[e.slot] = e.name;
    setNames(next);
    setNamesLoaded(list.filter((e) => e.slot >= 0 && e.slot < SLOT_COUNT).length);
  }, []);

  const connect = useCallback(
    async (opts?: { portId?: string; model?: Family }): Promise<void> => {
      if (statusRef.current === 'connecting' || statusRef.current === 'connected') return;
      const fail = (message: string, candidates: { id: string; name: string }[] = []): void => {
        setCandidatePorts(candidates);
        setErrorMessage(message);
        setStatusBoth('error');
      };
      setStatusBoth('connecting');
      setErrorMessage(null);
      setCandidatePorts([]);
      resetState();
      const gen = ++genRef.current;
      let session: Gp1x0Session | null = null;
      try {
        const access = await requestAccess();
        if (gen !== genRef.current) return;
        const plan = planPorts(access, opts);
        if (!plan.ok) return fail(plan.message, plan.candidates);
        // From here the family is decided; only now is a transport made.
        const transport = createWebMidiTransport(plan.input, plan.output);
        session = new Gp1x0Session(transport, { model: plan.model as Gp1x0Model, timing: timingRef.current });
        sessionRef.current = session;
        accessRef.current = access;
        const ours = new Set([plan.input.id, plan.output.id]);
        access.onstatechange = (e) => {
          const port = e.port;
          if (!port || !ours.has(port.id) || port.state !== 'disconnected' || gen !== genRef.current) return;
          void teardown().then(() => {
            resetState();
            setErrorMessage('The pedal was unplugged or switched off, so the connection was closed.');
            setStatusBoth('error');
          });
        };
        const live = session;
        const refreshSoon = (): void => {
          if (refreshTimer.current) clearTimeout(refreshTimer.current);
          refreshTimer.current = setTimeout(() => {
            refreshTimer.current = null;
            readCurrent(live, gen).catch(() => {});
          }, REFRESH_DEBOUNCE_MS);
        };
        unsubRef.current = live.subscribe((e) => {
          if (gen !== genRef.current) return;
          switch (e.kind) {
            case 'patch': {
              setCurrentPrst(e.prst);
              try {
                const slot = parsePrst(e.prst).slot;
                if (slot < SLOT_COUNT) setCurrentSlot(slot);
              } catch {
                // keep the old slot
              }
              break;
            }
            case 'param':
            case 'block':
            case 'model':
            case 'chain':
            case 'patchSettings':
              refreshSoon();
              break;
            case 'saved':
              setNames((old) => old.map((n, i) => (i === e.slot ? e.name : n)));
              refreshSoon();
              break;
            case 'names':
              setNames((old) => {
                const next = old.slice();
                for (const n of e.names) if (n.slot >= 0 && n.slot < SLOT_COUNT) next[n.slot] = n.name;
                return next;
              });
              break;
            default:
              break;
          }
        });
        const { firmware: fw } = await session.connect();
        if (gen !== genRef.current) return;
        setPortName(transport.name);
        setDetectedFamily(plan.detected);
        setModel(plan.model);
        setModelSure(plan.modelSure);
        modelSureRef.current = plan.modelSure;
        setFirmware(fw || null);
        setStatusBoth('connected');
        try {
          await readNames(session, gen);
          await readCurrent(session, gen);
        } catch (err) {
          if (gen === genRef.current) {
            setErrorMessage(`Connected, but reading the pedal's patches failed: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      } catch (err) {
        if (gen !== genRef.current) return;
        const raw = err instanceof Error ? err.message : String(err);
        await teardown();
        resetState();
        const message = /answer|timeout/i.test(raw)
          ? "The pedal didn't answer. Check that it is on and that no other program (such as the pedal's own editor) is using it, then try again."
          : raw;
        fail(message);
      }
    },
    [readCurrent, readNames, resetState, teardown],
  );

  const setWriteEnabled = useCallback((on: boolean): void => {
    if (!on) return setWrite(false);
    if (modelSureRef.current && statusRef.current === 'connected') setWrite(true);
  }, []);

  const readSlot = useCallback((slot: number): Promise<Uint8Array> => Promise.resolve().then(() => need().readPreset(slot)), []);

  const selectSlot = useCallback(async (slot: number): Promise<Uint8Array> => {
    const session = need();
    const gen = genRef.current;
    const prst = await session.selectPreset(slot);
    if (gen === genRef.current) {
      setCurrentSlot(slot);
      setCurrentPrst(prst);
    }
    return prst;
  }, []);

  const refreshCurrent = useCallback(async (): Promise<void> => {
    const session = need();
    await readCurrent(session, genRef.current);
  }, [readCurrent]);

  const backupAll = useCallback(
    (onProgress?: (done: number, total: number) => void) => Promise.resolve().then(() => need().backupAll({ onProgress })),
    [],
  );

  const setParam = useCallback(
    async (block: number, param: number, fxid: number, value: number): Promise<void> => {
      await need().setParam(block, param, fxid, value);
    },
    [],
  );

  const setBlockEnabled = useCallback(async (block: number, on: boolean): Promise<void> => {
    await need().setBlockEnabled(block, on);
  }, []);

  const writeSlot = useCallback(
    async (
      slot: number,
      prst: Uint8Array,
      saveBackup: (fileName: string, bytes: Uint8Array) => Promise<boolean>,
      onStep?: (t: string) => void,
    ): Promise<GuardedWriteResult> => {
      const session = need();
      const gen = genRef.current;
      const result = await guardedWriteSlot(session, {
        slot,
        prst,
        enabled: writeEnabledRef.current,
        modelSure: modelSureRef.current,
        saveBackup,
        onStep,
      });
      if (result.status === 'restore-failed') setWrite(false);
      if (gen === genRef.current && (result.status === 'written' || result.status === 'restored')) {
        // The slot (and so the name list and the edit buffer) may have changed; best effort.
        try {
          await readNames(session, gen);
          await readCurrent(session, gen);
        } catch {
          // the write itself is already checked
        }
      }
      return result;
    },
    [readCurrent, readNames],
  );

  return {
    status,
    errorMessage,
    portName,
    detectedFamily,
    model,
    modelSure,
    firmware,
    candidatePorts,
    connect,
    disconnect,
    names,
    namesLoaded,
    currentSlot,
    currentPrst,
    readSlot,
    selectSlot,
    refreshCurrent,
    backupAll,
    setParam,
    setBlockEnabled,
    writeEnabled,
    setWriteEnabled,
    writeSlot,
  };
}
