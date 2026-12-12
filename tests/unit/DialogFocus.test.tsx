import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Dialog } from '@/components/ui/Dialog';

describe('Dialog focus', () => {
  it('keeps focus on a control inside when the parent re-renders with a new onClose', () => {
    const view = (n: number) => (
      <Dialog open onClose={() => void n} title="Test">
        <button type="button">first</button>
        <input aria-label="inside" />
      </Dialog>
    );
    const { rerender } = render(view(1));
    const input = screen.getByLabelText('inside');
    input.focus();
    rerender(view(2));
    rerender(view(3));
    expect(document.activeElement).toBe(input);
  });
});
