// @vitest-environment jsdom

// The bar an edited record shows: its two buttons by name, pressed by pointer
// and by keyboard; the key hint in the platform's words while the button's
// own name stays "Save"; and a save in flight that cannot be clicked twice.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SaveBar } from './save-bar';

const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15';
const WINDOWS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function onPlatform(userAgent: string): void {
  vi.spyOn(globalThis.navigator, 'userAgent', 'get').mockReturnValue(userAgent);
}

describe('SaveBar', () => {
  it('says there are unsaved changes and offers Discard changes and Save', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const onDiscard = vi.fn();
    render(<SaveBar onSave={onSave} onDiscard={onDiscard} />);

    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('is driven by keyboard: Tab to each button, Enter or Space to press it', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const onDiscard = vi.fn();
    render(<SaveBar onSave={onSave} onDiscard={onDiscard} />);

    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Discard changes' }));
    await user.keyboard('{Enter}');
    expect(onDiscard).toHaveBeenCalledTimes(1);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Save' }));
    await user.keyboard(' ');
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('hints ⌘S on macOS and says so to assistive tech', () => {
    onPlatform(MAC_UA);
    render(<SaveBar onSave={vi.fn()} onDiscard={vi.fn()} />);
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save.textContent).toContain('⌘S');
    expect(save.getAttribute('aria-keyshortcuts')).toBe('Meta+S');
  });

  it('hints Ctrl S elsewhere', () => {
    onPlatform(WINDOWS_UA);
    render(<SaveBar onSave={vi.fn()} onDiscard={vi.fn()} />);
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save.textContent).toContain('Ctrl S');
    expect(save.getAttribute('aria-keyshortcuts')).toBe('Control+S');
  });

  it('holds both buttons still while saving', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const onDiscard = vi.fn();
    render(<SaveBar onSave={onSave} onDiscard={onDiscard} saving />);

    const saving = screen.getByRole('button', { name: 'Saving…' });
    const discard = screen.getByRole('button', { name: 'Discard changes' });
    expect(saving).toHaveProperty('disabled', true);
    expect(discard).toHaveProperty('disabled', true);
    await user.click(saving);
    await user.click(discard);
    expect(onSave).not.toHaveBeenCalled();
    expect(onDiscard).not.toHaveBeenCalled();
  });
});
