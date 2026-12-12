import type { DeviceStateDump } from '@/core/SysExCodec';
import { SectionHeading } from '@/components/board/CcControls';

interface DeviceStatePanelProps {
  connected: boolean;
  state: DeviceStateDump | null;
}

/**
 * What the 0x4E state dump pulled at connect says about the pedal itself:
 * the tuner A4 reference and the drum style-group names (decoded 2026-08-09,
 * see docs/protocol-capture.md §4). Both are shown, not edited. The Global EQ
 * in the same dump has its own editor, GlobalEqPanel.
 */
export function DeviceStatePanel({ connected, state }: DeviceStatePanelProps) {
  if (!connected || state === null) {
    return (
      <p className="font-mono-display text-caption text-text-muted">
        Connect the GP-200 to read its global state (tuner reference and drum
        kits). It is read once during the connect handshake.
      </p>
    );
  }

  const drumNames = state.drumStyleNames ?? [];

  return (
    <div className="flex flex-col gap-4">
      {state.tunerA4Hz !== undefined && (
        <div className="flex items-center gap-2">
          <SectionHeading>Tuner reference</SectionHeading>
          <b className="font-mono-display text-caption text-text-secondary tabular-nums">
            A4 = {state.tunerA4Hz} Hz
          </b>
        </div>
      )}

      {drumNames.length > 0 && (
        <div className="flex flex-col gap-1">
          <SectionHeading>Drum kits on device</SectionHeading>
          <p className="font-mono-display text-caption text-text-secondary">
            {drumNames.map((drumKit) => drumKit.name).join(' · ')}
          </p>
        </div>
      )}
    </div>
  );
}
