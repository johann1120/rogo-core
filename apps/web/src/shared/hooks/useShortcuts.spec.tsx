// @vitest-environment jsdom

// A screen's shortcuts on one document listener. Pinned: `mod` is the
// platform's key; a key the person is typing stays theirs (Escape and the
// modified combos excepted); Enter on a button presses the button; `false`
// lets an event through; a key something else handled, or one inside a modal
// dialog, is left alone; and the handler is always this render's, on a
// listener installed once and removed on unmount.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Button } from '@/shared/components/ui/button';
import { Input } from '@/shared/components/ui/input';
import { Textarea } from '@/shared/components/ui/textarea';

import { isEditableTarget, type ShortcutMap, useShortcuts } from './useShortcuts';

const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15';
const LINUX_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function onPlatform(userAgent: string): void {
  vi.spyOn(globalThis.navigator, 'userAgent', 'get').mockReturnValue(userAgent);
}

function Keys({ shortcuts }: { readonly shortcuts: ShortcutMap }) {
  useShortcuts(shortcuts);
  return (
    <>
      <Input aria-label="search" />
      <Textarea aria-label="notes" />
      <div data-testid="rich" contentEditable suppressContentEditableWarning />
      <Button>press</Button>
    </>
  );
}

// `fireEvent` returns false when the event was `preventDefault`ed.
function press(init: KeyboardEventInit, target: Element = document.body): boolean {
  return fireEvent.keyDown(target, init);
}

describe('useShortcuts', () => {
  it('reads mod as Ctrl off macOS, and prevents the default', () => {
    onPlatform(LINUX_UA);
    const save = vi.fn();
    render(<Keys shortcuts={{ 'mod+s': save }} />);
    expect(press({ key: 's', metaKey: true })).toBe(true);
    expect(save).not.toHaveBeenCalled();
    expect(press({ key: 's', ctrlKey: true })).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('reads mod as ⌘ on macOS', async () => {
    onPlatform(MAC_UA);
    const user = userEvent.setup();
    const save = vi.fn();
    render(<Keys shortcuts={{ 'mod+s': save }} />);
    await user.keyboard('{Control>}s{/Control}');
    expect(save).not.toHaveBeenCalled();
    await user.keyboard('{Meta>}s{/Meta}');
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('leaves a single key to the field being typed in, and takes it anywhere else', async () => {
    const user = userEvent.setup();
    const create = vi.fn();
    render(<Keys shortcuts={{ c: create, '/': create, j: create }} />);

    const fields = [
      screen.getByRole('textbox', { name: 'search' }),
      screen.getByRole('textbox', { name: 'notes' }),
      screen.getByTestId('rich'),
    ];
    for (const field of fields) {
      await user.click(field);
      await user.keyboard('cj/');
    }
    expect(create).not.toHaveBeenCalled();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'search' }).value).toBe('cj/');

    await user.click(document.body);
    await user.keyboard('c');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('still fires a modified combo, and Escape, while typing', async () => {
    onPlatform(LINUX_UA);
    const user = userEvent.setup();
    const save = vi.fn();
    const onEscape = vi.fn((event: KeyboardEvent) => isEditableTarget(event.target));
    render(<Keys shortcuts={{ 'mod+s': save, escape: onEscape }} />);
    await user.click(screen.getByRole('textbox', { name: 'notes' }));
    await user.keyboard('{Control>}s{/Control}{Escape}');
    expect(save).toHaveBeenCalledTimes(1);
    expect(onEscape).toHaveReturnedWith(true);
  });

  it('lets Enter press a focused button instead of firing', async () => {
    const user = userEvent.setup();
    const enter = vi.fn();
    render(<Keys shortcuts={{ enter }} />);
    screen.getByRole('button', { name: 'press' }).focus();
    await user.keyboard('{Enter}');
    expect(enter).not.toHaveBeenCalled();
    await user.click(document.body);
    await user.keyboard('{Enter}');
    expect(enter).toHaveBeenCalledTimes(1);
  });

  it('matches arrows and symbols, whatever Shift a symbol took', () => {
    const up = vi.fn();
    const help = vi.fn();
    render(<Keys shortcuts={{ arrowup: up, '?': help }} />);
    press({ key: 'ArrowUp' });
    press({ key: '?', shiftKey: true });
    expect(up).toHaveBeenCalledTimes(1);
    expect(help).toHaveBeenCalledTimes(1);
  });

  it('lets the event through when the handler returns false', () => {
    render(<Keys shortcuts={{ k: () => false }} />);
    expect(press({ key: 'k' })).toBe(true);
  });

  it('skips a combo mapped to undefined', () => {
    render(<Keys shortcuts={{ 'mod+s': undefined }} />);
    expect(press({ key: 's', ctrlKey: true })).toBe(true);
  });

  it('leaves alone a key something else already handled', () => {
    const j = vi.fn();
    render(<Keys shortcuts={{ j }} />);
    const event = new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true });
    event.preventDefault();
    document.body.dispatchEvent(event);
    expect(j).not.toHaveBeenCalled();
  });

  it('leaves alone a key inside an open modal dialog', () => {
    const j = vi.fn();
    render(<Keys shortcuts={{ j }} />);
    const dialog = document.createElement('dialog');
    const inside = document.createElement('p');
    dialog.append(inside);
    document.body.append(dialog);
    dialog.showModal();
    press({ key: 'j' }, inside);
    expect(j).not.toHaveBeenCalled();
    dialog.remove();
  });

  it("calls this render's handler on a listener installed once", () => {
    const add = vi.spyOn(document, 'addEventListener');
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<Keys shortcuts={{ j: first }} />);
    rerender(<Keys shortcuts={{ j: second }} />);
    press({ key: 'j' });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(add.mock.calls.filter(([type]) => type === 'keydown')).toHaveLength(1);
  });

  it('removes its listener on unmount', () => {
    const j = vi.fn();
    const { unmount } = render(<Keys shortcuts={{ j }} />);
    unmount();
    press({ key: 'j' });
    expect(j).not.toHaveBeenCalled();
  });
});
