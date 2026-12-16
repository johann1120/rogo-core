// @vitest-environment jsdom

// Picking one work item: search by number (B-17, #17, 17) or title, the
// optional "none" choice, the filter, and the trigger showing the choice —
// by pointer and by keyboard.

import type { WorkItemRef } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WorkItemPicker } from './WorkItemPicker';

afterEach(cleanup);

const I3 = '03000000-0000-4000-8000-000000000003';
const I8 = '08000000-0000-4000-8000-000000000008';
const B17 = '17000000-0000-4000-8000-000000000017';
const E21 = '21000000-0000-4000-8000-000000000021';

const ITEMS: WorkItemRef[] = [
  {
    id: I3,
    kind: 'initiative',
    number: 3,
    displayNumber: 'I-3',
    title: 'Work items in Rogo',
    status: 'in_progress',
  },
  {
    id: I8,
    kind: 'initiative',
    number: 8,
    displayNumber: 'I-8',
    title: 'Audit everything',
    status: 'todo',
  },
  {
    id: B17,
    kind: 'bug',
    number: 17,
    displayNumber: 'B-17',
    title: 'Facts are lost when the worker restarts',
    status: 'in_progress',
  },
  {
    id: E21,
    kind: 'epic',
    number: 21,
    displayNumber: 'E-21',
    title: 'Work Items',
    status: 'in_progress',
  },
];

function Harness({
  initial = null,
  noneLabel,
  filter,
  onChange,
}: {
  readonly initial?: string | null;
  readonly noneLabel?: string;
  readonly filter?: (item: WorkItemRef) => boolean;
  readonly onChange?: (id: string | null) => void;
}) {
  const [value, setValue] = useState<string | null>(initial);
  return (
    <WorkItemPicker
      id="f-item"
      items={ITEMS}
      value={value}
      noneLabel={noneLabel}
      filter={filter}
      onChange={(next) => {
        onChange?.(next);
        setValue(next);
      }}
    />
  );
}

function trigger(): HTMLElement {
  return screen.getByRole('button');
}

function options(): string[] {
  return within(screen.getByRole('listbox'))
    .queryAllByRole('option')
    .map((option) => option.textContent);
}

describe('WorkItemPicker', () => {
  it('shows the placeholder, then the chosen work item as its kind, number and title', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(trigger().textContent).toBe('Choose a work item');
    expect(trigger().getAttribute('aria-haspopup')).toBe('listbox');

    await user.click(trigger());
    await user.click(screen.getByRole('option', { name: /Work Items/ }));
    expect(trigger().textContent).toContain('E-21');
    expect(trigger().textContent).toContain('Work Items');
    expect(within(trigger()).getByRole('img', { name: 'Epic' })).toBeTruthy();
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it.each(['B-17', '#17', '17', 'b-17'])('finds a work item by its number, %s', async (query) => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(trigger());
    await user.keyboard(query);
    expect(options()).toHaveLength(1);
    expect(options()[0]).toContain('B-17');
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith(B17);
  });

  it('finds a work item by words of its title', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    await user.keyboard('audit');
    expect(options()).toHaveLength(1);
    expect(options()[0]).toContain('I-8');
  });

  it('offers only what the filter lets through, with "none" first', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Harness
        initial={I3}
        noneLabel="No initiative"
        filter={(item) => item.kind === 'initiative'}
        onChange={onChange}
      />,
    );
    await user.click(trigger());
    const offered = options();
    expect(offered).toHaveLength(3);
    expect(offered[0]).toBe('No initiative');
    expect(offered.join(' ')).not.toContain('B-17');

    await user.click(screen.getByRole('option', { name: 'No initiative' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(null);
    expect(trigger().textContent).toBe('No initiative');
  });

  it('opens, moves and picks from the keyboard, and gives focus back to the trigger', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.tab();
    expect(document.activeElement).toBe(trigger());
    await user.keyboard('{Enter}');
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('combobox'));
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith(I8);
    expect(document.activeElement).toBe(trigger());
  });

  it('marks the chosen option, and says when the chosen work item is gone', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness initial={B17} />);
    await user.click(trigger());
    expect(
      screen.getByRole('option', { name: /Facts are lost/ }).getAttribute('aria-selected'),
    ).toBe('true');
    unmount();

    render(<Harness initial="99000000-0000-4000-8000-000000000099" />);
    expect(trigger().textContent).toContain('deleted work item');
  });
});
