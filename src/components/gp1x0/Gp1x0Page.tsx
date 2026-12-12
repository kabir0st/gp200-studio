import { useCallback, useRef, useState, type DragEvent } from 'react';
import {
  PARAM_COUNT,
  applyPatchEdits,
  blankPrst,
  clampParam,
  modelByFxid,
  parsePrst,
  type Gp1x0Timing,
  type PatchEdits,
} from '@/gp1x0';
import { useGp1x0Pedal } from '@/hooks/useGp1x0Pedal';
import { createZip } from '@/core/zipStore';
import { downloadBlob } from '@/lib/download';
import { ConnectionPanel } from './ConnectionPanel';
import { PatchList } from './PatchList';
import { PatchViewer } from './PatchViewer';
import { SaveToPedalPanel } from './SaveToPedalPanel';
import { MODEL_LABEL, classifyFile, fileNotice, patchFileName, readFileBytes, slotFileName, type OpenedFile } from './files';
import { useLiveSend } from './useLiveSend';
import './gp1x0.css';

const ISSUES_URL = 'https://github.com/kabir0st/gp200-studio/issues';

const NOT_AVAILABLE = [
  'Editing the footswitches and CTRL buttons',
  'Moving effects around the signal chain by dragging',
  'Set lists',
  'Loudness matching',
  'The loop station',
  'Loading IRs, NAM models or SnapTones',
  'The global EQ',
  'Renaming a patch on the pedal by itself (you can rename it by saving it, in the experimental panel)',
  'Converting GP-200 patches',
];

interface Work {
  bytes: Uint8Array;
  label: string;
  /** The pedal slot (from 0) this copy was read from, if any. */
  fromSlot: number | null;
  notice: string | null;
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const toBlobBytes = (b: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(b);

export interface Gp1x0PageProps {
  /** Pedal timing; tests shorten it. */
  timing?: Partial<Gp1x0Timing>;
}

/** The GP-150 / GP-180 page. Works without a pedal; everything that talks to the pedal is a button. */
export function Gp1x0Page({ timing }: Gp1x0PageProps = {}) {
  const pedal = useGp1x0Pedal({ timing });
  const [offlineModel, setOfflineModel] = useState<'gp150' | 'gp180'>('gp150');
  const connected = pedal.status === 'connected';
  const model: 'gp150' | 'gp180' = connected && pedal.model ? pedal.model : offlineModel;

  const [work, setWork] = useState<Work | null>(null);
  const workRef = useRef<Work | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<OpenedFile[]>([]);
  const [backupState, setBackupState] = useState<{ running: boolean; done: number; total: number; message: string | null }>({
    running: false,
    done: 0,
    total: 200,
    message: null,
  });
  const live = useLiveSend(50);

  const isLive = connected && work !== null && work.fromSlot !== null && work.fromSlot === pedal.currentSlot;
  const liveRef = useRef(false);
  liveRef.current = isLive;
  const modelRef = useRef(model);
  modelRef.current = model;
  const pedalRef = useRef(pedal);
  pedalRef.current = pedal;

  const show = useCallback(
    (next: Work | null) => {
      live.cancelAll();
      workRef.current = next;
      setWork(next);
      setLiveError(null);
    },
    [live],
  );

  // ------------------------------------------------------------------------------------------ editing the copy
  const edit = useCallback((edits: PatchEdits): boolean => {
    const w = workRef.current;
    if (!w) return false;
    try {
      const bytes = applyPatchEdits(w.bytes, edits, modelRef.current);
      const next = { ...w, bytes };
      workRef.current = next;
      setWork(next);
      return true;
    } catch (err) {
      setProblem(errorText(err));
      return false;
    }
  }, []);

  const fxidOf = (block: number): number => parsePrst(workRef.current?.bytes ?? new Uint8Array()).blocks[block]?.fxid ?? 0;

  const onToggle = useCallback(
    (block: number, on: boolean) => {
      if (!edit({ blocks: { [block]: { enabled: on } } })) return;
      if (liveRef.current) live.send(`en-${block}`, () => pedalRef.current.setBlockEnabled(block, on), setLiveError);
    },
    [edit, live],
  );

  const onModel = useCallback(
    (block: number, fxid: number) => {
      const m = modelByFxid(fxid, block);
      const params: Record<number, number> = {};
      for (let p = 0; p < PARAM_COUNT; p++) params[p] = 0;
      for (const k of m?.knobs ?? []) params[k.id] = k.default;
      edit({ blocks: { [block]: { fxid, params } } });
    },
    [edit],
  );

  const onParam = useCallback(
    (block: number, param: number, value: number) => {
      const fxid = fxidOf(block);
      const knob = modelByFxid(fxid, block)?.knobs.find((k) => k.id === param);
      const v = knob ? clampParam(knob, value) : Math.min(100, Math.max(0, value));
      if (!edit({ blocks: { [block]: { params: { [param]: v } } } })) return;
      if (liveRef.current) live.send(`p-${block}-${param}`, () => pedalRef.current.setParam(block, param, fxid, v), setLiveError);
    },
    [edit, live],
  );

  // ------------------------------------------------------------------------------------------ getting a patch
  const readSlot = useCallback(
    async (slot: number): Promise<void> => {
      setBusy(true);
      setProblem(null);
      try {
        const bytes = await pedal.readSlot(slot);
        show({ bytes, label: `Patch ${String(slot + 1).padStart(3, '0')}, read from the pedal`, fromSlot: slot, notice: null });
      } catch (err) {
        setProblem(`Could not read patch ${slot + 1}: ${errorText(err)}`);
      } finally {
        setBusy(false);
      }
    },
    [pedal, show],
  );

  const switchSlot = useCallback(
    async (slot: number): Promise<void> => {
      setBusy(true);
      setProblem(null);
      try {
        const bytes = await pedal.selectSlot(slot);
        show({ bytes, label: `Patch ${String(slot + 1).padStart(3, '0')}, the one the pedal is on now`, fromSlot: slot, notice: null });
      } catch (err) {
        setProblem(`Could not switch the pedal to patch ${slot + 1}: ${errorText(err)}`);
      } finally {
        setBusy(false);
      }
    },
    [pedal, show],
  );

  const loadCurrent = (): void => {
    if (!pedal.currentPrst || pedal.currentSlot === null) return;
    show({
      bytes: pedal.currentPrst,
      label: `Patch ${String(pedal.currentSlot + 1).padStart(3, '0')}, the one the pedal is on now`,
      fromSlot: pedal.currentSlot,
      notice: null,
    });
  };

  const newBlank = (): void => {
    setProblem(null);
    show({ bytes: blankPrst(0, 'INIT', model), label: 'A new blank patch (not from the pedal)', fromSlot: null, notice: null });
  };

  const loadFile = useCallback(
    (f: OpenedFile): void => {
      if (!f.ok) return;
      setProblem(null);
      show({
        bytes: f.bytes,
        label: `From the file "${f.name}"`,
        fromSlot: null,
        notice: fileNotice(f.fileModel, modelRef.current),
      });
    },
    [show],
  );

  const openFiles = useCallback(
    async (files: FileList | File[] | null): Promise<void> => {
      const list = files ? Array.from(files) : [];
      if (list.length === 0) return;
      setProblem(null);
      const results: OpenedFile[] = [];
      for (const file of list) {
        try {
          results.push(classifyFile(file.name, await readFileBytes(file)));
        } catch (err) {
          results.push({ id: -results.length - 1, name: file.name, ok: false, bytes: null, gp200: false, message: `The file could not be read: ${errorText(err)}` });
        }
      }
      setOpened(results);
      const first = results[0];
      if (results.length === 1 && first?.ok) loadFile(first);
    },
    [loadFile],
  );

  const onDrop = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    void openFiles(e.dataTransfer?.files ?? null);
  };

  // ------------------------------------------------------------------------------------------ saving files
  const download = (): void => {
    if (!work) return;
    try {
      const bytes = applyPatchEdits(work.bytes, {}, model);
      downloadBlob(toBlobBytes(bytes), patchFileName(parsePrst(bytes).name));
    } catch (err) {
      setProblem(errorText(err));
    }
  };

  const backupAll = async (): Promise<void> => {
    setBackupState({ running: true, done: 0, total: 200, message: null });
    try {
      const all = await pedal.backupAll((done, total) => setBackupState((s) => ({ ...s, done, total })));
      const zipName = `${model}-backup-${new Date().toISOString().slice(0, 10)}.zip`;
      downloadBlob(createZip(all.map((p) => ({ name: slotFileName(p.slot, p.name), data: p.prst }))), zipName, 'application/zip');
      setBackupState({ running: false, done: all.length, total: all.length, message: `Read ${all.length} patches from the pedal and saved them in ${zipName}. Nothing on the pedal was changed.` });
    } catch (err) {
      setBackupState((s) => ({ ...s, running: false, message: `The backup stopped: ${errorText(err)}` }));
    }
  };

  const saveBackup = useCallback(async (fileName: string, bytes: Uint8Array): Promise<boolean> => {
    try {
      downloadBlob(toBlobBytes(bytes), fileName);
      return true;
    } catch {
      return false;
    }
  }, []);

  const pageProblem = problem;
  const showFileList = opened.length > 1 || opened.some((f) => !f.ok);

  return (
    <div className="g1-page">
      <div className="g1-wrap">
        <header className="g1-top">
          <h1 className="g1-h1">GP-150 and GP-180 editor</h1>
          <p className="g1-small">
            Working for the <strong>{MODEL_LABEL[model]}</strong>.
          </p>
        </header>

        <div className="g1-banner" role="note">
          <p>
            GP-150 and GP-180 support is new. It has not been tried on a real GP-150 or GP-180 yet. If you own one, please{' '}
            <a href={ISSUES_URL} target="_blank" rel="noopener noreferrer">
              tell us how it goes
            </a>
            .
          </p>
          <p>
            <a href="/">Back to the GP-200 editor</a>
          </p>
        </div>

        <div className="g1-layout">
          <div className="g1-col g1-col-side">
            <ConnectionPanel pedal={pedal} model={model} onOfflineModel={setOfflineModel} />
            <PatchList
              names={pedal.names}
              connected={connected}
              selected={work?.fromSlot ?? null}
              current={pedal.currentSlot}
              busy={busy}
              onRead={(s) => void readSlot(s)}
              onSwitch={(s) => void switchSlot(s)}
            />
          </div>

          <div className="g1-col g1-col-main">
            <section className="g1-panel" aria-labelledby="g1-files-title">
              <h2 id="g1-files-title" className="g1-h2">
                Files
              </h2>
              <div className="g1-drop" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
                <div className="g1-actions">
                  <label className="g1-btn g1-file">
                    Open .prst
                    <input
                      type="file"
                      multiple
                      accept=".prst"
                      aria-label="Open .prst files"
                      className="g1-visually-hidden"
                      onChange={(e) => {
                        void openFiles(e.target.files);
                        e.target.value = '';
                      }}
                    />
                  </label>
                  <button type="button" className="g1-btn" onClick={newBlank}>
                    New blank patch
                  </button>
                  <button type="button" className="g1-btn" disabled={!connected || pedal.currentPrst === null} onClick={loadCurrent}>
                    Load the pedal's current patch
                  </button>
                  <button type="button" className="g1-btn" disabled={!work} onClick={download}>
                    Download .prst
                  </button>
                </div>
                <p className="g1-small">Or drop one or more .prst files here.</p>
              </div>
              {showFileList ? (
                <ul className="g1-files" aria-label="Opened files">
                  {opened.map((f) => (
                    <li key={f.id} className="g1-file-row">
                      <span className="g1-file-name">{f.name}</span>
                      {f.ok ? (
                        <button type="button" className="g1-btn g1-btn-small" aria-label={`Open ${f.name}`} onClick={() => loadFile(f)}>
                          Open
                        </button>
                      ) : f.gp200 ? (
                        <span className="g1-error" role="alert">
                          This is a GP-200 patch. Open it in the <a href="/">main editor</a>.
                        </span>
                      ) : (
                        <span className="g1-error" role="alert">
                          {f.message}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="g1-backup">
                <button type="button" className="g1-btn" disabled={!connected || backupState.running} onClick={() => void backupAll()}>
                  Back up all patches from the pedal
                </button>
                {backupState.running ? (
                  <p className="g1-small" role="status">
                    <progress value={backupState.done} max={backupState.total} aria-label="Backup progress" />{' '}
                    {`Reading patch ${backupState.done} of ${backupState.total}`}
                  </p>
                ) : null}
                {backupState.message ? (
                  <p className="g1-small" role="status">
                    {backupState.message}
                  </p>
                ) : null}
                <p className="g1-small">This only reads from the pedal. It never changes anything on it.</p>
              </div>
            </section>

            {pageProblem ? (
              <p className="g1-error" role="alert">
                {pageProblem}
              </p>
            ) : null}

            {work ? (
              <PatchViewer
                bytes={work.bytes}
                label={work.label}
                live={isLive}
                liveError={liveError}
                notice={work.notice}
                onEdit={(e) => void edit(e)}
                onToggle={onToggle}
                onModel={onModel}
                onParam={onParam}
              />
            ) : (
              <section className="g1-panel">
                <p className="g1-small">No patch is open. Read one from the pedal, open a .prst file, or start a new blank patch.</p>
              </section>
            )}

            {connected ? <SaveToPedalPanel pedal={pedal} model={model} patch={work?.bytes ?? null} saveBackup={saveBackup} /> : null}

            <section className="g1-panel" aria-labelledby="g1-na-title">
              <h2 id="g1-na-title" className="g1-h2">
                Not available for these pedals yet
              </h2>
              <ul className="g1-na">
                {NOT_AVAILABLE.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            </section>
          </div>
        </div>

        <p className="g1-credits">
          Protocol and file layout worked out from USB captures by the Valeton-GP180-Rev-Eng project and the VLTN-Tone-Studio project
          (both GPL-3.0).
        </p>
      </div>
    </div>
  );
}
