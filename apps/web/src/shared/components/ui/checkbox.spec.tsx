// @vitest-environment jsdom

// A real checkbox behind a drawn box: the label names it and clicking the
// label toggles it, Space toggles it, and it is controlled — the box shows
// `checked`, not what was last clicked.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Checkbox } from './checkbox';
import { Label } from './label';

afterEach(cleanup);

function Harness({ onCheckedChange }: { readonly onCheckedChange?: (checked: boolean) => void }) {
  const [checked, setChecked] = useState(false);
  return (
    <Checkbox
      label="Create another"
      checked={checked}
      onCheckedChange={(next) => {
        onCheckedChange?.(next);
        setChecked(next);
      }}
    />
  );
}

function indicator(): string | undefined {
  return document.querySelector<HTMLElement>('[data-slot="checkbox-indicator"]')?.dataset['state'];
}

describe('Checkbox', () => {
  it('is a native checkbox named by its label', () => {
    render(<Harness />);
    const box = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Create another' });
    expect(box.type).toBe('checkbox');
    expect(screen.getByLabelText('Create another')).toBe(box);
    expect(indicator()).toBe('unchecked');
  });

  it('toggles on a click on its label, and on Space', async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(<Harness onCheckedChange={onCheckedChange} />);
    await user.click(screen.getByText('Create another'));
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole<HTMLInputElement>('checkbox').checked).toBe(true);
    expect(indicator()).toBe('checked');

    await user.tab();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(screen.getByRole('checkbox'));
    await user.keyboard(' ');
    expect(onCheckedChange).toHaveBeenLastCalledWith(false);
    expect(indicator()).toBe('unchecked');
  });

  it('is controlled: it shows `checked`, whatever was clicked', async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(<Checkbox label="Pinned" checked={false} onCheckedChange={onCheckedChange} />);
    await user.click(screen.getByRole('checkbox'));
    expect(onCheckedChange).toHaveBeenCalledExactlyOnceWith(true);
    expect(screen.getByRole<HTMLInputElement>('checkbox').checked).toBe(false);
  });

  it('can be named by a Label elsewhere, or by aria-label when it has no text', () => {
    render(
      <>
        <Label htmlFor="notify">Notify me</Label>
        <Checkbox id="notify" checked onCheckedChange={vi.fn()} />
        <Checkbox aria-label="Select row" checked={false} onCheckedChange={vi.fn()} />
      </>,
    );
    expect(screen.getByRole('checkbox', { name: 'Notify me' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Select row' })).toBeTruthy();
  });

  it('does nothing while disabled', async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(<Checkbox label="Locked" disabled checked={false} onCheckedChange={onCheckedChange} />);
    await user.click(screen.getByText('Locked'));
    expect(onCheckedChange).not.toHaveBeenCalled();
  });
});
