// @vitest-environment jsdom

// A list of actions driven from the keyboard first: focus lands on it when it
// mounts, the arrows move (and wrap), Home/End jump, Enter/Space pick. Also
// covers `Kbd`, the key hint an item carries.

import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Kbd } from './kbd';
import { Menu, type MenuEntry } from './menu';

afterEach(cleanup);

const NEW_ITEMS: MenuEntry[] = [
  { kind: 'heading', id: 'plan', label: 'Plan' },
  { id: 'initiative', label: 'Initiative', description: 'An outcome worth months of work' },
  { id: 'epic', label: 'Epic', description: 'A deliverable inside an initiative', kbd: 'E' },
  { kind: 'separator', id: 'sep' },
  { id: 'bug', label: 'Bug', disabled: true },
  { id: 'delete', label: 'Delete', danger: true, kbd: '⌫' },
];

function item(name: string): HTMLElement {
  return screen.getByRole('menuitem', { name: (accessible) => accessible.startsWith(name) });
}

describe('Menu', () => {
  it('is a menu of items, and focuses the first one when it mounts', () => {
    render(<Menu aria-label="New" items={NEW_ITEMS} onSelect={vi.fn()} />);
    expect(screen.getByRole('menu', { name: 'New' })).toBeTruthy();
    expect(screen.getAllByRole('menuitem')).toHaveLength(4);
    expect(document.activeElement).toBe(item('Initiative'));
  });

  it('is one tab stop', () => {
    render(<Menu aria-label="New" items={NEW_ITEMS} onSelect={vi.fn()} />);
    const stops = screen.getAllByRole('menuitem').filter((el) => el.tabIndex === 0);
    expect(stops).toEqual([item('Initiative')]);
  });

  it('focuses the checked item instead, and marks the choices', () => {
    render(
      <Menu
        aria-label="Sort"
        items={[
          { id: 'newest', label: 'Newest', checked: false },
          { id: 'oldest', label: 'Oldest', checked: true },
        ]}
        onSelect={vi.fn()}
      />,
    );
    const oldest = screen.getByRole('menuitemcheckbox', { name: 'Oldest' });
    expect(document.activeElement).toBe(oldest);
    expect(oldest.getAttribute('aria-checked')).toBe('true');
    expect(
      screen.getByRole('menuitemcheckbox', { name: 'Newest' }).getAttribute('aria-checked'),
    ).toBe('false');
  });

  it('moves with the arrows, wrapping, skipping disabled items; Home and End jump', async () => {
    const user = userEvent.setup();
    render(<Menu aria-label="New" items={NEW_ITEMS} onSelect={vi.fn()} />);
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(item('Epic'));
    await user.keyboard('{ArrowDown}');
    // Bug is disabled: skipped.
    expect(document.activeElement).toBe(item('Delete'));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(item('Initiative'));
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(item('Delete'));
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(item('Initiative'));
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(item('Delete'));
  });

  it('picks with Enter, Space and a click, never a disabled item', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Menu aria-label="New" items={NEW_ITEMS} onSelect={onSelect} />);
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenLastCalledWith('initiative');
    await user.keyboard('{ArrowDown} ');
    expect(onSelect).toHaveBeenLastCalledWith('epic');
    await user.click(item('Delete'));
    expect(onSelect).toHaveBeenLastCalledWith('delete');
    await user.click(item('Bug'));
    expect(onSelect).toHaveBeenCalledTimes(3);
  });

  it('keeps the keys it moves by from a document-level shortcut listener', async () => {
    const user = userEvent.setup();
    const shortcuts = vi.fn();
    document.addEventListener('keydown', shortcuts);
    try {
      render(<Menu aria-label="New" items={NEW_ITEMS} onSelect={vi.fn()} />);
      await user.keyboard('{ArrowDown}{End}');
      expect(shortcuts).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', shortcuts);
    }
  });

  it('shows each item’s explanation and key hint, and a heading’s items as a named group', () => {
    render(<Menu aria-label="New" items={NEW_ITEMS} onSelect={vi.fn()} />);
    const epic = item('Epic');
    expect(epic.textContent).toContain('A deliverable inside an initiative');
    const hint = epic.querySelector('kbd');
    expect(hint?.textContent).toBe('E');
    expect(hint?.dataset['slot']).toBe('kbd');

    const plan = screen.getByRole('group', { name: 'Plan' });
    expect(within(plan).getAllByRole('menuitem')).toEqual([item('Initiative'), epic]);
    // The separator ends the group: Delete sits outside it.
    expect(within(plan).queryAllByRole('menuitem')).not.toContain(item('Delete'));
    expect(screen.getByRole('separator')).toBeTruthy();
    expect(item('Delete').className).toContain('text-destructive');
  });
});

describe('Kbd', () => {
  it('is a <kbd> that merges the caller className', () => {
    render(<Kbd className="ml-2">⌘S</Kbd>);
    const kbd = screen.getByText('⌘S');
    expect(kbd.tagName).toBe('KBD');
    expect(kbd.className).toContain('ml-2');
    expect(kbd.className).toContain('border-b-2');
  });
});
