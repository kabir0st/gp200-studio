import { useMemo } from 'react';
import { BLOCKS, parsePrst, type PatchEdits } from '@/gp1x0';
import { BlockCard } from './BlockCard';
import { NumberField } from './NumberField';

interface PatchViewerProps {
  bytes: Uint8Array;
  label: string;
  live: boolean;
  liveError: string | null;
  notice: string | null;
  onEdit: (edits: PatchEdits) => void;
  onToggle: (block: number, on: boolean) => void;
  onModel: (block: number, fxid: number) => void;
  onParam: (block: number, param: number, value: number) => void;
}

export function PatchViewer({ bytes, label, live, liveError, notice, onEdit, onToggle, onModel, onParam }: PatchViewerProps) {
  const patch = useMemo(() => parsePrst(bytes), [bytes]);

  return (
    <section className="g1-panel" aria-labelledby="g1-view-title">
      <h2 id="g1-view-title" className="g1-h2">
        Patch
      </h2>
      <p className="g1-small">{label}</p>
      {notice ? (
        <p className="g1-notice" role="status">
          {notice}
        </p>
      ) : null}
      {live ? (
        <p className="g1-small">
          Live edit (experimental): knob moves and on/off switches are also sent to the pedal as you make them, but they are
          not saved on the pedal. Other changes stay in this copy only.
        </p>
      ) : null}
      {liveError ? (
        <p className="g1-error" role="alert">
          {`Live edit failed: ${liveError}`}
        </p>
      ) : null}

      <div className="g1-head-fields">
        <label className="g1-field">
          <span className="g1-field-label">Name (up to 13 letters)</span>
          <input
            type="text"
            aria-label="Patch name"
            maxLength={13}
            value={patch.name}
            onChange={(e) => onEdit({ name: e.target.value.replace(/[^ -~]/g, '').slice(0, 13) })}
          />
        </label>
        <div className="g1-field">
          <span className="g1-field-label">Tempo (BPM)</span>
          <NumberField label="Tempo" value={patch.tempo} min={40} max={250} onCommit={(v) => onEdit({ tempo: Math.round(v) })} />
        </div>
        <div className="g1-field">
          <span className="g1-field-label">Patch volume</span>
          <NumberField label="Patch volume" value={patch.volume} min={0} max={100} onCommit={(v) => onEdit({ volume: Math.round(v) })} />
        </div>
      </div>

      <p className="g1-chain" aria-label="Signal chain">
        <span className="g1-field-label">Signal chain</span>{' '}
        {patch.chain.map((i, n) => (
          <span key={`${i}-${n}`} className="g1-chain-item">
            {n > 0 ? <span aria-hidden="true"> → </span> : null}
            {BLOCKS[i] ?? '?'}
          </span>
        ))}
      </p>

      <div className="g1-cards">
        {patch.blocks.map((b) => (
          <BlockCard
            key={b.index}
            block={b}
            live={live}
            onToggle={(on) => onToggle(b.index, on)}
            onModel={(fxid) => onModel(b.index, fxid)}
            onParam={(p, v) => onParam(b.index, p, v)}
          />
        ))}
      </div>
    </section>
  );
}
