// @vitest-environment jsdom

// Asking before leaving unsaved changes. Pinned: clean leaves at once; dirty
// holds the way out until Discard, Save or staying; a save that did not go
// through keeps the person on the form; `confirmLeave` reaches the dirty
// editor from anywhere; the tab-close prompt is armed only while dirty; and,
// end to end, the pane's shape — a row clicked in the list beside it, the
// dialog, focus on Save, Enter.

import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Button } from '@/shared/components/ui/button';
import { ConfirmDialog } from '@/shared/components/ui/confirm-dialog';
import { Input } from '@/shared/components/ui/input';

import { confirmLeave, type UnsavedGuardOptions, useUnsavedGuard } from './useUnsavedGuard';

beforeEach(() => {
  // jsdom has no `reportError`; a browser does.
  vi.stubGlobal('reportError', vi.fn());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderGuard(options: Partial<UnsavedGuardOptions> = {}) {
  return renderHook((props: UnsavedGuardOptions) => useUnsavedGuard(props), {
    initialProps: { dirty: true, onSave: vi.fn(() => true), ...options },
  });
}

function unload(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  globalThis.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('useUnsavedGuard', () => {
  it('goes at once when there is nothing to lose', () => {
    const { result } = renderGuard({ dirty: false });
    const next = vi.fn();
    act(() => {
      result.current.confirm(next);
    });
    expect(next).toHaveBeenCalledTimes(1);
    expect(result.current.pending).toBe(false);
  });

  it('holds the way out while dirty, and staying drops it', () => {
    const { result } = renderGuard();
    const next = vi.fn();
    act(() => {
      result.current.confirm(next);
    });
    expect(result.current.pending).toBe(true);
    expect(next).not.toHaveBeenCalled();
    act(() => {
      result.current.cancel();
    });
    expect(result.current.pending).toBe(false);
    expect(next).not.toHaveBeenCalled();
  });

  it('discards, then goes', () => {
    const order: string[] = [];
    const { result } = renderGuard({ onDiscard: () => order.push('discard') });
    act(() => {
      result.current.confirm(() => order.push('next'));
    });
    act(() => {
      result.current.discard();
    });
    expect(order).toEqual(['discard', 'next']);
    expect(result.current.pending).toBe(false);
  });

  it('saves, then goes — saving while the save is in flight', async () => {
    const inFlight: { resolve?: (saved: boolean) => void } = {};
    const onSave = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          inFlight.resolve = resolve;
        }),
    );
    const next = vi.fn();
    const { result } = renderGuard({ onSave });
    act(() => {
      result.current.confirm(next);
    });
    act(() => {
      result.current.save();
    });
    expect(result.current.saving).toBe(true);
    expect(next).not.toHaveBeenCalled();

    await act(async () => {
      inFlight.resolve?.(true);
      await Promise.resolve();
    });
    expect(next).toHaveBeenCalledTimes(1);
    expect(result.current.saving).toBe(false);
    expect(result.current.pending).toBe(false);
  });

  it('stays on the form when the save did not go through', async () => {
    const next = vi.fn();
    const { result } = renderGuard({ onSave: () => false });
    act(() => {
      result.current.confirm(next);
    });
    await act(async () => {
      result.current.save();
      await Promise.resolve();
    });
    expect(next).not.toHaveBeenCalled();
    expect(result.current.pending).toBe(false);
  });

  it('stays, and reports the error, when the save throws', async () => {
    const next = vi.fn();
    const failure = new Error('network down');
    const { result } = renderGuard({
      onSave: () => {
        throw failure;
      },
    });
    act(() => {
      result.current.confirm(next);
    });
    await act(async () => {
      result.current.save();
      await Promise.resolve();
    });
    expect(next).not.toHaveBeenCalled();
    expect(globalThis.reportError).toHaveBeenCalledWith(failure);
  });

  it('is asked by confirmLeave from anywhere, only while dirty', () => {
    const next = vi.fn();
    const { result, rerender, unmount } = renderGuard();
    act(() => {
      confirmLeave(next);
    });
    expect(result.current.pending).toBe(true);
    expect(next).not.toHaveBeenCalled();

    act(() => {
      result.current.cancel();
    });
    rerender({ dirty: false, onSave: () => true });
    confirmLeave(next);
    expect(next).toHaveBeenCalledTimes(1);

    rerender({ dirty: true, onSave: () => true });
    unmount();
    confirmLeave(next);
    expect(next).toHaveBeenCalledTimes(2);
  });

  it('arms the tab-close prompt only while dirty', () => {
    const { rerender, unmount } = renderGuard();
    expect(unload()).toBe(true);
    rerender({ dirty: false, onSave: () => true });
    expect(unload()).toBe(false);
    rerender({ dirty: true, onSave: () => true });
    unmount();
    expect(unload()).toBe(false);
  });
});

// The pane's shape: the draft and the guard inside, a row list beside it that
// navigates through `confirmLeave`, and the dialog the pane renders.
function Pane({ onSaved }: { readonly onSaved: (title: string) => void }) {
  const [saved, setSaved] = useState('Facts are lost');
  const [draft, setDraft] = useState(saved);
  const guard = useUnsavedGuard({
    dirty: draft !== saved,
    onSave: () => {
      setSaved(draft);
      onSaved(draft);
      return true;
    },
  });
  return (
    <section aria-label="pane">
      <Input
        aria-label="Title"
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
        }}
      />
      <ConfirmDialog
        open={guard.pending}
        onClose={guard.cancel}
        title="Save your changes first?"
        actions={[
          { label: 'Discard changes', variant: 'outline', onClick: guard.discard },
          { label: 'Save', onClick: guard.save, autoFocus: true },
        ]}
      >
        <p>The work item you are editing has changes that are not saved.</p>
      </ConfirmDialog>
    </section>
  );
}

function Page({ onSaved }: { readonly onSaved: (title: string) => void }) {
  const [open, setOpen] = useState('B-17');
  return (
    <>
      <Button
        onClick={() => {
          confirmLeave(() => {
            setOpen('B-18');
          });
        }}
      >
        Open B-18
      </Button>
      <p>showing {open}</p>
      <Pane key={open} onSaved={onSaved} />
    </>
  );
}

describe('useUnsavedGuard in the pane', () => {
  it('asks before another row opens, focus on Save, and Enter saves and goes', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(<Page onSaved={onSaved} />);

    await user.click(screen.getByRole('textbox', { name: 'Title' }));
    await user.keyboard(' on restart');
    await user.click(screen.getByRole('button', { name: 'Open B-18' }));

    expect(document.querySelector('dialog')?.open).toBe(true);
    expect(screen.getByText('showing B-17')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Save' }));

    await user.keyboard('{Enter}');
    expect(onSaved).toHaveBeenCalledWith('Facts are lost on restart');
    expect(screen.getByText('showing B-18')).toBeTruthy();
  });

  it('opens the row at once when nothing changed', async () => {
    const user = userEvent.setup();
    render(<Page onSaved={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Open B-18' }));
    expect(document.querySelector('dialog')?.open).toBe(false);
    expect(screen.getByText('showing B-18')).toBeTruthy();
  });
});
