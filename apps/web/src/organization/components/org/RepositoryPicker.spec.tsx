// @vitest-environment jsdom

// Choosing one repository: a trigger that names the choice, a searchable list
// in a popover, picked by pointer or keyboard, closing onto the trigger.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Label } from '@/shared/components/ui/label';

import { type RepositoryChoice, RepositoryPicker } from './RepositoryPicker';

afterEach(cleanup);

const REPOSITORIES: RepositoryChoice[] = [
  { id: '0b6f8f6e-1d5c-4f7e-9a39-6f1f7c2a0001', name: 'rogo-mvp', defaultBranch: 'develop' },
  { id: '0b6f8f6e-1d5c-4f7e-9a39-6f1f7c2a0002', name: 'rogo-admin', defaultBranch: 'main' },
  { id: '0b6f8f6e-1d5c-4f7e-9a39-6f1f7c2a0003', name: 'sample-repo' },
];

function Harness({
  initial = null,
  onChange,
  disabled,
}: {
  readonly initial?: string | null;
  readonly onChange?: (id: string) => void;
  readonly disabled?: boolean;
}) {
  const [value, setValue] = useState<string | null>(initial);
  return (
    <>
      <Label htmlFor="repo">Repository</Label>
      <RepositoryPicker
        id="repo"
        repositories={REPOSITORIES}
        value={value}
        onChange={(id) => {
          onChange?.(id);
          setValue(id);
        }}
        {...(disabled === undefined ? {} : { disabled })}
        data-testid="repo-select"
      />
    </>
  );
}

function trigger(): HTMLButtonElement {
  const el = screen.getByTestId('repo-select');
  if (!(el instanceof HTMLButtonElement)) throw new Error('the trigger is not a button');
  return el;
}

function option(name: string): HTMLElement {
  return screen.getByRole('option', { name: (accessible) => accessible.startsWith(name) });
}

describe('RepositoryPicker', () => {
  it('is named by its label, and says what to do before a choice', () => {
    render(<Harness />);
    expect(screen.getByLabelText('Repository')).toBe(trigger());
    expect(trigger().id).toBe('repo');
    expect(trigger().textContent).toBe('Choose a repository');
    expect(trigger().getAttribute('aria-haspopup')).toBe('listbox');
  });

  it('shows the chosen repository', () => {
    render(<Harness initial={REPOSITORIES[1]?.id ?? null} />);
    expect(trigger().textContent).toBe('rogo-admin');
  });

  it('picks by pointer: the list opens, a pick closes it onto the trigger', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await user.click(trigger());
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('listbox', { name: 'Repositories' })).toBeTruthy();
    // The default branch sits at the row's end.
    expect(option('rogo-mvp').textContent).toBe('rogo-mvpdevelop');

    await user.click(option('rogo-admin'));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(REPOSITORIES[1]?.id);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger());
    expect(trigger().textContent).toBe('rogo-admin');
  });

  it('picks by keyboard: Enter opens, typing filters, arrows move, Enter picks', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await user.tab();
    expect(document.activeElement).toBe(trigger());
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByRole('combobox'));
    await user.keyboard('rogo');
    expect(screen.getAllByRole('option')).toHaveLength(2);
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith(REPOSITORIES[1]?.id);
    expect(document.activeElement).toBe(trigger());
  });

  it('finds a repository by its id', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(trigger());
    await user.keyboard(`${REPOSITORIES[2]?.id ?? ''}{Enter}`);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(REPOSITORIES[2]?.id);
  });

  it('closes on Esc without a change, and a pick of the current one changes nothing', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={REPOSITORIES[0]?.id ?? null} onChange={onChange} />);

    await user.click(trigger());
    expect(option('rogo-mvp').getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger());

    await user.click(trigger());
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not open while disabled', async () => {
    const user = userEvent.setup();
    render(<Harness disabled />);
    expect(trigger().disabled).toBe(true);
    await user.click(trigger());
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
