// @vitest-environment jsdom

// One toolbar filter as a chip: off ("+ Status"), on ("Status: Open") with its
// own ×, and a multiple-choice list with counts in a popover — by pointer and
// by keyboard.

import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactNode, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Button } from '@/shared/components/ui/button';
import type { ComboboxOption } from '@/shared/components/ui/combobox';

import { defaultFilterSummary, FilterMenu } from './FilterMenu';

afterEach(cleanup);

const STATUSES: ComboboxOption[] = [
  { value: 'todo', label: 'To Do', aside: 12 },
  { value: 'in_progress', label: 'In Progress', aside: 4 },
  { value: 'done', label: 'Done', aside: 9 },
  { value: 'canceled', label: 'Canceled', aside: 1 },
];

function Harness({
  initial = [],
  onChange,
  summary,
  top,
}: {
  readonly initial?: string[];
  readonly onChange?: (values: string[]) => void;
  readonly summary?: (values: readonly string[]) => string;
  readonly top?: (set: (values: string[]) => void) => ReactNode;
}) {
  const [values, setValues] = useState<string[]>(initial);
  const set = (next: string[]) => {
    onChange?.(next);
    setValues(next);
  };
  return (
    <FilterMenu
      label="Status"
      values={values}
      onChange={set}
      options={STATUSES}
      {...(summary === undefined ? {} : { summary })}
      {...(top === undefined ? {} : { top: top(set) })}
    />
  );
}

function chip(): HTMLElement {
  return screen.getByRole('button', { name: /^Status/ });
}

function option(name: string): HTMLElement {
  return screen.getByRole('option', { name: (accessible) => accessible.includes(name) });
}

describe('FilterMenu', () => {
  it('off: a dashed "+ Status" chip with no ×', () => {
    render(<Harness />);
    expect(chip().textContent).toBe('Status');
    expect(chip().className).toContain('border-dashed');
    expect(chip().getAttribute('aria-expanded')).toBe('false');
    expect(chip().getAttribute('aria-haspopup')).toBe('listbox');
    expect(screen.queryByRole('button', { name: 'Clear the Status filter' })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('opens a multiple-choice list, each option with its count', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(chip());

    expect(chip().getAttribute('aria-expanded')).toBe('true');
    const search = screen.getByRole('combobox', { name: 'Filter by status' });
    expect(search.getAttribute('placeholder')).toBe('Filter by status');
    expect(document.activeElement).toBe(search);
    expect(screen.getByRole('listbox').getAttribute('aria-multiselectable')).toBe('true');
    expect(within(option('To Do')).getByText('12')).toBeTruthy();
    expect(within(option('Canceled')).getByText('1')).toBeTruthy();
  });

  it('takes several values and stays open while they are toggled', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(chip());

    await user.click(option('To Do'));
    expect(onChange).toHaveBeenLastCalledWith(['todo']);
    await user.click(option('Done'));
    expect(onChange).toHaveBeenLastCalledWith(['todo', 'done']);
    expect(screen.getByRole('combobox')).toBeTruthy();
    expect(option('To Do').getAttribute('aria-selected')).toBe('true');

    // Toggling one off keeps the rest.
    await user.click(option('To Do'));
    expect(onChange).toHaveBeenLastCalledWith(['done']);
  });

  it('on: names the one value by its label, or counts several', async () => {
    const user = userEvent.setup();
    render(<Harness initial={['in_progress']} />);
    expect(screen.getByRole('button', { name: 'Status: In Progress' })).toBeTruthy();
    expect(chip().className).not.toContain('border-dashed');

    await user.click(chip());
    await user.click(option('Done'));
    expect(screen.getByRole('button', { name: 'Status: 2 statuses' })).toBeTruthy();
  });

  it("uses the caller's summary when it has one", () => {
    render(<Harness initial={['todo', 'in_progress']} summary={() => 'Open'} />);
    expect(screen.getByRole('button', { name: 'Status: Open' })).toBeTruthy();
  });

  it('clears with its ×, and the chip keeps the focus', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={['todo']} onChange={onChange} />);

    await user.click(screen.getByRole('button', { name: 'Clear the Status filter' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith([]);
    expect(chip().textContent).toBe('Status');
    expect(screen.queryByRole('button', { name: 'Clear the Status filter' })).toBeNull();
    expect(document.activeElement).toBe(chip());
  });

  it('shows presets above the list', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Harness
        onChange={onChange}
        top={(set) => (
          <Button
            type="button"
            size="sm"
            onClick={() => {
              set(['done', 'canceled']);
            }}
          >
            Closed
          </Button>
        )}
      />,
    );
    await user.click(chip());

    const preset = screen.getByRole('button', { name: 'Closed' });
    const list = screen.getByRole('listbox');
    // The preset comes first in the panel.
    expect(preset.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(preset);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(['done', 'canceled']);
    expect(screen.getByRole('button', { name: 'Status: 2 statuses' })).toBeTruthy();
  });

  it('by keyboard: Enter opens, typing narrows, Enter picks, Esc returns to the chip', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await user.tab();
    expect(document.activeElement).toBe(chip());
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByRole('combobox'));

    await user.keyboard('prog');
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith(['in_progress']);

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(document.activeElement).toBe(chip());
    expect(chip().textContent).toBe('Status: In Progress');
  });
});

describe('defaultFilterSummary', () => {
  it('is the one option’s label, else the value itself', () => {
    expect(defaultFilterSummary('Type', STATUSES, ['done'])).toBe('Done');
    expect(defaultFilterSummary('Type', STATUSES, ['gone'])).toBe('gone');
  });

  it('counts several in the lower-case plural', () => {
    expect(defaultFilterSummary('Type', STATUSES, ['a', 'b', 'c'])).toBe('3 types');
    expect(defaultFilterSummary('Functional area', STATUSES, ['a', 'b'])).toBe(
      '2 functional areas',
    );
    expect(defaultFilterSummary('Status', STATUSES, ['a', 'b'])).toBe('2 statuses');
  });
});
