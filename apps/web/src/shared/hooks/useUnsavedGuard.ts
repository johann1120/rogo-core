'use client';

// Asks before a person leaves changes they have not saved.
//
// Two ways out are covered. Closing or reloading the tab gets the browser's
// own "Leave site?" prompt (`beforeunload`) while `dirty`. Leaving within the
// app — another row, closing the pane, another customer — goes through
// `confirm(next)`: clean, `next` runs at once; dirty, it is held as `pending`
// and the caller shows a `ConfirmDialog` from it, whose actions are
// `discard()` (drop the changes, then go), `save()` (save, and go only if the
// save went through) and `cancel()` (stay).
//
// The editor that owns the draft calls the hook; what navigates is often
// elsewhere — the list beside the pane, the tenant switcher in the header. So
// a guard that is dirty also registers itself, and `confirmLeave(next)` asks
// it from anywhere, with no provider and no prop threading. Registration
// lives in an effect (browser only), so the server never holds a guard.
//
//   const guard = useUnsavedGuard({ dirty, onSave: save });
//   <Button onClick={() => guard.confirm(close)}>Close</Button>
//   <ConfirmDialog open={guard.pending} onClose={guard.cancel} … />
//   // elsewhere: onClick={() => confirmLeave(() => openRow(id))}

import { useEffect, useState } from 'react';

type Next = () => void;
type Ask = (next: Next) => void;

// The dirty guards, newest last. A modal dialog means only one asks at a time.
const askers: Ask[] = [];

// Leave, asking first if some editor on the page has unsaved changes.
export function confirmLeave(next: Next): void {
  const pending = askers.toReversed();
  const visit = (index: number): void => {
    const ask = pending.at(index);
    if (ask === undefined) next();
    else
      ask(() => {
        visit(index + 1);
      });
  };
  visit(0);
}

export interface UnsavedGuardOptions {
  // The draft differs from what was loaded — computed by the caller in render.
  readonly dirty: boolean;
  // Save the draft. Resolve `true` when it saved; `false` (a validation error,
  // a refused save) keeps the person on the form, with the dialog closed so
  // they can see why.
  readonly onSave: () => boolean | Promise<boolean>;
  // Drop the draft, when leaving alone does not already (the pane unmounting).
  readonly onDiscard?: () => void;
}

export interface UnsavedGuard {
  // Run `next` now if clean; if dirty, hold it and ask.
  readonly confirm: (next: Next) => void;
  // A navigation is waiting on the person: show the dialog.
  readonly pending: boolean;
  // The save the dialog started is in flight.
  readonly saving: boolean;
  readonly discard: () => void;
  readonly save: () => void;
  readonly cancel: () => void;
}

export function useUnsavedGuard({ dirty, onSave, onDiscard }: UnsavedGuardOptions): UnsavedGuard {
  const [pending, setPending] = useState<Next | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!dirty) return;
    const ask: Ask = (next) => {
      setPending(() => next);
    };
    askers.push(ask);
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
    };
    globalThis.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      askers.splice(askers.indexOf(ask), 1);
      globalThis.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [dirty]);

  const confirm = (next: Next): void => {
    if (dirty) setPending(() => next);
    else next();
  };

  const discard = (): void => {
    setPending(null);
    onDiscard?.();
    pending?.();
  };

  const save = (): void => {
    if (saving) return;
    const next = pending;
    setSaving(true);
    void (async () => {
      let saved = false;
      try {
        saved = await onSave();
      } catch (error) {
        // A save that throws has not saved; the person stays, and the error
        // still reaches the page's error reporting.
        reportError(error);
      }
      setSaving(false);
      setPending(null);
      if (saved) next?.();
    })();
  };

  const cancel = (): void => {
    setPending(null);
  };

  return { confirm, pending: pending !== null, saving, discard, save, cancel };
}
