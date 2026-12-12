import { useEffect, useState } from 'react';
import { applyPatchEdits, type GuardedWriteResult } from '@/gp1x0';
import type { Gp1x0Pedal } from '@/hooks/useGp1x0Pedal';
import { MODEL_LABEL } from './files';

interface SaveToPedalPanelProps {
  pedal: Gp1x0Pedal;
  model: 'gp150' | 'gp180';
  /** The working copy, or null when there is none yet. */
  patch: Uint8Array | null;
  /** Hands the old patch to the player as a downloaded file. */
  saveBackup: (fileName: string, bytes: Uint8Array) => Promise<boolean>;
}

const WARNING =
  "Writing to the pedal has not been tested on a real GP-150 or GP-180. A patch could be lost. Before every write this page saves the slot's current patch as a file on your computer, and afterwards it reads the slot back to check. If anything differs it puts the old patch back.";

export function SaveToPedalPanel({ pedal, model, patch, saveBackup }: SaveToPedalPanelProps) {
  const [slotText, setSlotText] = useState('1');
  const [sure, setSure] = useState(false);
  const [running, setRunning] = useState(false);
  const [steps, setSteps] = useState<string[]>([]);
  const [result, setResult] = useState<GuardedWriteResult | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const on = pedal.writeEnabled;

  // Switching writing off takes the tick away: it has to be given again.
  useEffect(() => {
    if (!on) setSure(false);
  }, [on]);

  const slot = Number(slotText);
  const slotOk = Number.isInteger(slot) && slot >= 1 && slot <= 200;
  const canWrite = on && sure && !running && slotOk && patch !== null;

  const write = async (): Promise<void> => {
    if (!canWrite || !patch) return;
    setRunning(true);
    setSteps([]);
    setResult(null);
    setProblem(null);
    try {
      const image = applyPatchEdits(patch, { slot: slot - 1 }, model);
      const r = await pedal.writeSlot(slot - 1, image, saveBackup, (t) => setSteps((s) => [...s, t]));
      setResult(r);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  return (
    <details className="g1-panel g1-save">
      <summary className="g1-summary">Save to the pedal (experimental)</summary>
      <div className="g1-save-body">
        <label className="g1-switch g1-switch-big">
          <input type="checkbox" role="switch" checked={on} aria-label="Allow writing to the pedal" onChange={(e) => pedal.setWriteEnabled(e.target.checked)} />
          <span>Allow writing to the pedal</span>
        </label>
        <p className="g1-warning">{WARNING}</p>

        {on ? (
          <div className="g1-save-form">
            <label className="g1-field">
              <span className="g1-field-label">Slot (1 to 200)</span>
              <input type="number" aria-label="Slot to write to" min={1} max={200} value={slotText} onChange={(e) => setSlotText(e.target.value)} />
            </label>
            <p className="g1-small">
              {patch ? `This writes the patch in the viewer, as a ${MODEL_LABEL[model]} file.` : 'There is no patch in the viewer yet. Read one from the pedal, open a file or make a blank one first.'}
            </p>
            <label className="g1-check">
              <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />
              <span>I know it is not tested and I have kept my own backup of the pedal</span>
            </label>
            <button type="button" className="g1-btn g1-btn-danger" disabled={!canWrite} onClick={() => void write()}>
              {`Write to slot ${slotOk ? slot : '?'}`}
            </button>
          </div>
        ) : null}

        {steps.length > 0 ? (
          <ol className="g1-steps" aria-label="Steps">
            {steps.map((s, i) => (
              <li key={`${i}-${s}`}>{s}</li>
            ))}
          </ol>
        ) : null}
        {result ? (
          <p
            className={`g1-result g1-result-${result.status}`}
            role={result.status === 'written' ? 'status' : 'alert'}
          >
            {result.message}
          </p>
        ) : null}
        {problem ? (
          <p className="g1-error" role="alert">
            {problem}
          </p>
        ) : null}
      </div>
    </details>
  );
}
