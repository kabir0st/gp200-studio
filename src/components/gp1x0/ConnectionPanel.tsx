import { useState } from 'react';
import type { Gp1x0Pedal } from '@/hooks/useGp1x0Pedal';
import { MODEL_LABEL } from './files';

interface ConnectionPanelProps {
  pedal: Gp1x0Pedal;
  model: 'gp150' | 'gp180';
  onOfflineModel: (m: 'gp150' | 'gp180') => void;
}

const STATUS_TEXT: Record<Gp1x0Pedal['status'], string> = {
  disconnected: 'Not connected',
  connecting: 'Connecting...',
  connected: 'Connected',
  error: 'Not connected',
};

export function ConnectionPanel({ pedal, model, onOfflineModel }: ConnectionPanelProps) {
  const [portId, setPortId] = useState('');
  const [pickModel, setPickModel] = useState<'gp150' | 'gp180'>(model);
  const connected = pedal.status === 'connected';
  const busy = pedal.status === 'connecting';
  const chosenPort = pedal.candidatePorts.find((p) => p.id === portId)?.id ?? pedal.candidatePorts[0]?.id ?? '';

  return (
    <section className="g1-panel" aria-labelledby="g1-conn-title">
      <h2 id="g1-conn-title" className="g1-h2">
        Pedal
      </h2>
      <p className="g1-model-line">
        Working for: <strong>{MODEL_LABEL[model]}</strong>
      </p>
      <div className="g1-actions">
        {connected ? (
          <button type="button" className="g1-btn" onClick={() => void pedal.disconnect()}>
            Disconnect
          </button>
        ) : (
          <button type="button" className="g1-btn g1-btn-primary" disabled={busy} onClick={() => void pedal.connect()}>
            Connect the pedal
          </button>
        )}
      </div>
      <p className="g1-status" role="status">
        {STATUS_TEXT[pedal.status]}
        {connected && pedal.portName ? ` to ${pedal.portName}` : ''}
      </p>
      {connected ? (
        <p className="g1-small">
          Model: {pedal.model ? MODEL_LABEL[pedal.model] : 'unknown'}
          {pedal.detectedFamily ? ' (from the port name)' : ' (chosen by you)'}
          {pedal.firmware ? `. Firmware: ${pedal.firmware}` : ''}
        </p>
      ) : (
        <label className="g1-field">
          <span className="g1-field-label">Model</span>
          <select aria-label="Model" value={model} onChange={(e) => onOfflineModel(e.target.value as 'gp150' | 'gp180')}>
            <option value="gp150">GP-150</option>
            <option value="gp180">GP-180</option>
          </select>
          <span className="g1-small">Used for the checksum of files you save. Once the pedal is connected, this follows the pedal.</span>
        </label>
      )}
      {pedal.errorMessage ? (
        <p className="g1-error" role="alert">
          {pedal.errorMessage}
        </p>
      ) : null}
      {pedal.candidatePorts.length > 0 && !connected ? (
        <div className="g1-picker">
          <p className="g1-small">Only choose a port if you are sure it is your GP-150 or GP-180. A GP-200 must use the main editor.</p>
          <label className="g1-field">
            <span className="g1-field-label">MIDI port</span>
            <select aria-label="MIDI port" value={chosenPort} onChange={(e) => setPortId(e.target.value)}>
              {pedal.candidatePorts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="g1-field">
            <span className="g1-field-label">Which pedal is it?</span>
            <select aria-label="Which pedal is it?" value={pickModel} onChange={(e) => setPickModel(e.target.value as 'gp150' | 'gp180')}>
              <option value="gp150">GP-150</option>
              <option value="gp180">GP-180</option>
            </select>
          </label>
          <button type="button" className="g1-btn" disabled={busy || !chosenPort} onClick={() => void pedal.connect({ portId: chosenPort, model: pickModel })}>
            Connect to this port
          </button>
        </div>
      ) : null}
    </section>
  );
}
