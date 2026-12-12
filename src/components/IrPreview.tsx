import { useMemo } from 'react';
import { irMagnitudeResponse, irWaveformPeaks } from '@/core/userIr';

const W = 256;
const H = 56;

interface IrPreviewProps {
  samples: Int32Array;
}

/** Small inline pictures of what will be written: its shape in time, and how loud each pitch range is. */
export function IrPreview({ samples }: IrPreviewProps) {
  const peaks = useMemo(() => irWaveformPeaks(samples, 128), [samples]);
  const response = useMemo(() => irMagnitudeResponse(samples, 128), [samples]);

  const bars = peaks.map((p, i) => {
    const h = Math.max(1, p * (H - 4));
    const x = (i * W) / peaks.length;
    return <rect key={i} x={x} y={(H - h) / 2} width={W / peaks.length - 0.5} height={h} />;
  });
  const line = response.db
    .map((db, i) => `${((i * W) / (response.db.length - 1)).toFixed(1)},${(2 + ((-db) / 80) * (H - 4)).toFixed(1)}`)
    .join(' ');

  const frame = {
    background: 'var(--bg-primary)',
    border: '1px solid var(--border-subtle)',
  } as const;

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <figure className="min-w-0 m-0">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label="Waveform: how loud the IR is over its 23 milliseconds"
          className="w-full h-14 rounded block"
          style={{ ...frame, fill: 'var(--accent)' }}
        >
          <title>Waveform of the IR</title>
          {bars}
        </svg>
        <figcaption className="font-mono-display text-caption mt-1" style={{ color: 'var(--text-muted)' }}>
          Shape over time
        </figcaption>
      </figure>
      <figure className="min-w-0 m-0">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label="Frequency response: how loud each pitch range is, from low on the left to high on the right"
          className="w-full h-14 rounded block"
          style={{ ...frame, fill: 'none', stroke: 'var(--accent)' }}
        >
          <title>Frequency response of the IR</title>
          <line x1="0" x2={W} y1={H / 2} y2={H / 2} strokeWidth="1" style={{ stroke: 'var(--border-subtle)' }} vectorEffect="non-scaling-stroke" />
          <polyline points={line} strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
        <figcaption className="font-mono-display text-caption mt-1 flex justify-between" style={{ color: 'var(--text-muted)' }}>
          <span>Bass</span>
          <span>Tone</span>
          <span>Treble</span>
        </figcaption>
      </figure>
    </div>
  );
}
