// @vitest-environment jsdom

// The status control: the four statuses, and the steps Canceled takes — why,
// and for a duplicate which work item survives — by pointer and by keyboard.

import type { WorkItemKind, WorkItemRef } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StatusPicker, type StatusValue } from './StatusPicker';

afterEach(cleanup);

const SELF = '30000000-0000-4000-8000-000000000030';
const B17 = '17000000-0000-4000-8000-000000000017';
const RQ22 = '22000000-0000-4000-8000-000000000022';
const B25 = '25000000-0000-4000-8000-000000000025';

const ITEMS: WorkItemRef[] = [
  {
    id: B17,
    kind: 'bug',
    number: 17,
    displayNumber: 'B-17',
    title: 'Facts are lost when the worker restarts',
    status: 'in_progress',
  },
  {
    id: RQ22,
    kind: 'request',
    number: 22,
    displayNumber: 'RQ-22',
    title: 'Let an operator reopen a closed change request',
    status: 'todo',
  },
  {
    id: B25,
    kind: 'bug',
    number: 25,
    displayNumber: 'B-25',
    title: 'Worker restart drops facts for running steps',
    status: 'canceled',
  },
  {
    id: SELF,
    kind: 'bug',
    number: 30,
    displayNumber: 'B-30',
    title: 'Facts go missing after a restart',
    status: 'todo',
  },
];

const TODO: StatusValue = { status: 'todo', cancelReason: null, duplicateOfId: null };

function Harness({
  kind = 'bug',
  initial = TODO,
  compact = false,
  onChange,
  onOpenItem,
}: {
  readonly kind?: WorkItemKind;
  readonly initial?: StatusValue;
  readonly compact?: boolean;
  readonly onChange?: (value: StatusValue) => void;
  readonly onOpenItem?: (id: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <StatusPicker
      kind={kind}
      value={value}
      items={ITEMS}
      selfId={SELF}
      compact={compact}
      onOpenItem={onOpenItem}
      onChange={(next) => {
        onChange?.(next);
        setValue(next);
      }}
    />
  );
}

function trigger(): HTMLElement {
  return screen.getByRole('button', { name: /^To Do|^In Progress|^Done|^Canceled/ });
}

function statusItem(name: string): HTMLElement {
  return screen.getByRole('menuitemcheckbox', {
    name: (accessible) => accessible.startsWith(name),
  });
}

describe('StatusPicker', () => {
  it('offers the four statuses, the current one checked, Canceled saying it asks why', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    const menu = screen.getByRole('menu', { name: 'Status' });
    const names = within(menu)
      .getAllByRole('menuitemcheckbox')
      .map((item) => item.textContent);
    expect(names).toEqual([
      'To Do',
      'In Progress',
      'Done',
      'CanceledClosed without doing it; asks why',
    ]);
    expect(statusItem('To Do').getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(statusItem('To Do'));
  });

  it('sets a status other than Canceled in one pick, and closes', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(trigger());
    await user.click(statusItem('In Progress'));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      status: 'in_progress',
      cancelReason: null,
      duplicateOfId: null,
    });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger().textContent).toContain('In Progress');
  });

  it('asks why on Canceled, and takes the reason from the keyboard', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.tab();
    await user.keyboard('{Enter}');
    await user.keyboard('{End}{Enter}');
    expect(onChange).not.toHaveBeenCalled();

    const reasons = screen.getByRole('menu', { name: 'Why is it canceled?' });
    expect(within(reasons).getByRole('group', { name: 'Why is it canceled?' })).toBeTruthy();
    expect(document.activeElement).toBe(statusItem("Won't do"));
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      status: 'canceled',
      cancelReason: 'wont_do',
      duplicateOfId: null,
    });
    expect(screen.queryByRole('menu')).toBeNull();
    // The full trigger says why.
    expect(trigger().textContent).toContain("(won't do)");
  });

  it("offers Can't reproduce on a Bug only", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness kind="bug" />);
    await user.click(trigger());
    await user.click(statusItem('Canceled'));
    expect(statusItem("Can't reproduce")).toBeTruthy();
    unmount();

    render(<Harness kind="request" />);
    await user.click(trigger());
    await user.click(statusItem('Canceled'));
    expect(statusItem("Won't do")).toBeTruthy();
    expect(statusItem('Duplicate…')).toBeTruthy();
    expect(screen.queryByRole('menuitemcheckbox', { name: /Can't reproduce/ })).toBeNull();
  });

  it('goes Back to the statuses without changing anything', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(trigger());
    await user.click(statusItem('Canceled'));
    await user.click(screen.getByRole('menuitem', { name: 'Back' }));
    expect(screen.getByRole('menu', { name: 'Status' })).toBeTruthy();

    // And by keyboard: End is Back.
    await user.click(statusItem('Canceled'));
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Back' }));
    await user.keyboard('{Enter}');
    expect(screen.getByRole('menu', { name: 'Status' })).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('asks which work item a duplicate points at: never itself, never a canceled one', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(trigger());
    await user.click(statusItem('Canceled'));
    await user.click(statusItem('Duplicate…'));

    const listbox = screen.getByRole('listbox', { name: 'Which work item covers it?' });
    const offered = within(listbox)
      .getAllByRole('option')
      .map((option) => option.textContent)
      .join(' | ');
    expect(offered).toContain('B-17');
    expect(offered).toContain('RQ-22');
    expect(offered).not.toContain('B-25'); // canceled
    expect(offered).not.toContain('B-30'); // itself
    expect(within(listbox).getAllByRole('option')).toHaveLength(2);
    expect(
      screen.getByText('It stays in the list, closed, pointing at the one that survives.'),
    ).toBeTruthy();

    // Focus is in the search: find it by number and take it with Enter.
    expect(document.activeElement).toBe(screen.getByRole('combobox'));
    await user.keyboard('17{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      status: 'canceled',
      cancelReason: 'duplicate',
      duplicateOfId: B17,
    });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('shows "duplicate of" the one that survives, which opens it', async () => {
    const user = userEvent.setup();
    const onOpenItem = vi.fn();
    render(
      <Harness
        initial={{ status: 'canceled', cancelReason: 'duplicate', duplicateOfId: B17 }}
        onOpenItem={onOpenItem}
      />,
    );
    expect(screen.getByText(/duplicate of/)).toBeTruthy();
    expect(trigger().textContent).not.toContain('(');
    await user.click(screen.getByRole('link', { name: /B-17/ }));
    expect(onOpenItem).toHaveBeenCalledExactlyOnceWith(B17);
  });

  it('steps back from the duplicate question to the reasons', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    await user.click(statusItem('Canceled'));
    await user.click(statusItem('Duplicate…'));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('menu', { name: 'Why is it canceled?' })).toBeTruthy();
  });

  it('changes nothing when closed half way, and opens at the statuses again', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(trigger());
    await user.click(statusItem('Canceled'));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger());

    await user.keyboard('{Enter}');
    expect(screen.getByRole('menu', { name: 'Status' })).toBeTruthy();
  });

  it('as a row control, says why in its hover title and nowhere else', () => {
    render(
      <Harness
        compact
        initial={{ status: 'canceled', cancelReason: 'duplicate', duplicateOfId: B17 }}
      />,
    );
    expect(trigger().getAttribute('title')).toBe('Canceled: duplicate of B-17');
    expect(screen.queryByText(/duplicate of/)).toBeNull();
  });
});
