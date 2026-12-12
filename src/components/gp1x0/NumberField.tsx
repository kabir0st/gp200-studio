import { useState } from 'react';

interface NumberFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onCommit: (value: number) => void;
  className?: string;
}

const show = (v: number): string => String(Number(v.toFixed(2)));

/** A number box that lets you type half a number: it applies what is in range as you type, and fixes the rest when you leave. */
export function NumberField({ label, value, min, max, step = 1, onCommit, className }: NumberFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);

  const finish = (): void => {
    if (draft !== null) {
      const n = Number(draft);
      if (draft.trim() !== '' && Number.isFinite(n)) onCommit(Math.min(max, Math.max(min, n)));
    }
    setDraft(null);
  };

  return (
    <input
      type="number"
      className={`g1-num ${className ?? ''}`}
      aria-label={label}
      min={min}
      max={max}
      step={step}
      value={draft ?? show(value)}
      onChange={(e) => {
        const text = e.target.value;
        setDraft(text);
        const n = Number(text);
        if (text.trim() !== '' && Number.isFinite(n) && n >= min && n <= max) onCommit(n);
      }}
      onBlur={finish}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish();
      }}
    />
  );
}
