import { useId } from 'react';
import {
  BLOCKS,
  PARAM_COUNT,
  clampParam,
  modelByFxid,
  modelsForBlock,
  unknownModelName,
  type CatalogKnob,
  type ParsedBlock,
} from '@/gp1x0';
import { NumberField } from './NumberField';

interface BlockCardProps {
  block: ParsedBlock;
  /** The working copy is the pedal's current patch and a pedal is connected: edits are also sent live. */
  live: boolean;
  onToggle: (on: boolean) => void;
  onModel: (fxid: number) => void;
  onParam: (param: number, value: number) => void;
}

function KnobRow({ code, knob, value, onParam }: { code: string; knob: CatalogKnob; value: number; onParam: (v: number) => void }) {
  const label = `${code} ${knob.name}`;
  const unit = knob.unit ? <span className="g1-unit">{knob.unit}</span> : null;
  const set = (v: number): void => onParam(clampParam(knob, v));

  if (knob.kind === 'Switch') {
    return (
      <label className="g1-knob g1-knob-switch">
        <input type="checkbox" aria-label={label} checked={value >= 0.5} onChange={(e) => set(e.target.checked ? 1 : 0)} />
        <span className="g1-knob-name">{knob.name}</span>
      </label>
    );
  }
  if (knob.kind === 'Combox' && knob.labels && knob.labels.length > 0) {
    const current = Math.round(value);
    const labels = knob.labels;
    return (
      <div className="g1-knob">
        <span className="g1-knob-name">{knob.name}</span>
        <select aria-label={label} value={current} onChange={(e) => set(Number(e.target.value))}>
          {current - knob.min < 0 || current - knob.min >= labels.length ? <option value={current}>{`Value ${current}`}</option> : null}
          {labels.map((l, i) => (
            <option key={`${l}-${i}`} value={knob.min + i}>
              {l}
            </option>
          ))}
        </select>
      </div>
    );
  }
  return (
    <div className="g1-knob">
      <span className="g1-knob-name">{knob.name}</span>
      <input
        type="range"
        className="g1-range"
        aria-label={label}
        min={knob.min}
        max={knob.max}
        step={knob.step > 0 ? knob.step : 'any'}
        value={Math.min(knob.max, Math.max(knob.min, value))}
        onChange={(e) => set(Number(e.target.value))}
      />
      <NumberField label={`${label} value`} value={value} min={knob.min} max={knob.max} step={knob.step > 0 ? knob.step : 0.01} onCommit={set} />
      {unit}
    </div>
  );
}

export function BlockCard({ block, live, onToggle, onModel, onParam }: BlockCardProps) {
  const id = useId();
  const code = BLOCKS[block.index] ?? '';
  const fxid = block.fxid >>> 0;
  const known = modelByFxid(fxid, block.index);
  const options = modelsForBlock(block.index);

  return (
    <section className="g1-card" aria-labelledby={`${id}-title`} data-on={block.enabled ? 'true' : 'false'}>
      <header className="g1-card-head">
        <h4 id={`${id}-title`} className="g1-card-code">
          {code}
        </h4>
        <span className="g1-card-name">{known ? known.name : unknownModelName(fxid)}</span>
        <label className="g1-switch">
          <input type="checkbox" role="switch" aria-label={`${code} on`} checked={block.enabled} onChange={(e) => onToggle(e.target.checked)} />
          <span>{block.enabled ? 'On' : 'Off'}</span>
        </label>
      </header>

      <label className="g1-field">
        <span className="g1-field-label">Effect</span>
        <select aria-label={`${code} effect`} value={String(fxid)} onChange={(e) => onModel(Number(e.target.value) >>> 0)}>
          {known ? null : <option value={String(fxid)}>{`${unknownModelName(fxid)} (not in the list)`}</option>}
          {options.map((m) => (
            <option key={m.code} value={String(m.code >>> 0)}>
              {m.name}
            </option>
          ))}
        </select>
      </label>

      {known ? (
        <div className="g1-knobs">
          {known.knobs.map((k) => (
            <KnobRow key={k.id} code={code} knob={k} value={block.params[k.id] ?? k.default} onParam={(v) => onParam(k.id, v)} />
          ))}
        </div>
      ) : (
        <div className="g1-knobs">
          <p className="g1-small">
            This effect is not in my list, so I do not know what its knobs are or how far they go. They are shown as raw
            numbers from 0 to 100.
          </p>
          {Array.from({ length: PARAM_COUNT }, (_, p) => (
            <div className="g1-knob" key={p}>
              <span className="g1-knob-name">{`Knob ${p + 1}`}</span>
              <NumberField
                label={`${code} Knob ${p + 1}`}
                value={block.params[p] ?? 0}
                min={0}
                max={100}
                step={0.1}
                onCommit={(v) => onParam(p, v)}
              />
            </div>
          ))}
        </div>
      )}

      {live ? <p className="g1-live">Live edit: not saved on the pedal (experimental)</p> : null}
    </section>
  );
}
