// @vitest-environment jsdom

// Exclusive choices as a radio group: one tab stop, the arrows move and
// choose, a click chooses.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SegmentedControl, type SegmentedOption } from './segmented-control';

afterEach(cleanup);

type Kind = 'feature' | 'change' | 'chore' | 'intake';

const TYPES: SegmentedOption<Kind>[] = [
  { value: 'feature', label: 'Feature', icon: <span data-testid="feature-icon" /> },
  { value: 'change', label: 'Change' },
  { value: 'chore', label: 'Chore', disabled: true },
  { value: 'intake', label: 'Let intake decide' },
];

function Harness({
  onValueChange,
  size,
}: {
  readonly onValueChange?: (value: Kind) => void;
  readonly size?: 'sm';
}) {
  const [value, setValue] = useState<Kind>('change');
  return (
    <>
      <button type="button">Before</button>
      <SegmentedControl
        aria-label="Type"
        options={TYPES}
        value={value}
        onValueChange={(next) => {
          onValueChange?.(next);
          setValue(next);
        }}
        {...(size === undefined ? {} : { size })}
      />
      <button type="button">After</button>
    </>
  );
}

function radio(name: string): HTMLElement {
  return screen.getByRole('radio', { name });
}

describe('SegmentedControl', () => {
  it('is a named radio group with the value checked', () => {
    render(<Harness />);
    expect(screen.getByRole('radiogroup', { name: 'Type' })).toBeTruthy();
    expect(radio('Change').getAttribute('aria-checked')).toBe('true');
    expect(radio('Feature').getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('feature-icon')).toBeTruthy();
  });

  it('is one tab stop, landing on the checked option', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Before' }));
    await user.tab();
    expect(document.activeElement).toBe(radio('Change'));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'After' }));
  });

  it('moves and chooses with the arrows, wrapping and skipping a disabled option', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn<(value: Kind) => void>();
    render(<Harness onValueChange={onValueChange} />);
    await user.click(screen.getByRole('button', { name: 'Before' }));
    await user.tab();

    await user.keyboard('{ArrowRight}');
    // Chore is disabled: skipped.
    expect(document.activeElement).toBe(radio('Let intake decide'));
    expect(radio('Let intake decide').getAttribute('aria-checked')).toBe('true');
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(radio('Feature'));
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(radio('Let intake decide'));
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(document.activeElement).toBe(radio('Feature'));
    expect(onValueChange.mock.calls.map(([value]) => value)).toEqual([
      'intake',
      'feature',
      'intake',
      'change',
      'feature',
    ]);
  });

  it('chooses on a click', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(radio('Feature'));
    expect(radio('Feature').getAttribute('aria-checked')).toBe('true');
    expect(radio('Change').getAttribute('aria-checked')).toBe('false');
    expect(radio('Feature').tabIndex).toBe(0);
    expect(radio('Change').tabIndex).toBe(-1);
  });

  it('comes in a small size', () => {
    render(<Harness size="sm" />);
    expect(radio('Change').className).toContain('h-6');
  });
});
