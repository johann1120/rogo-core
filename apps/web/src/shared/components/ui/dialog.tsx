'use client';

// The ONLY overlay primitive under apps/web (lint-enforced, `no-restricted-
// syntax` in eslint.config.js — same shape as the `button` rule). Built on
// the native `<dialog>` + `showModal()`: focus trapping, Esc-to-close and the
// backdrop all come from the browser, not from a library.
//
// Controlled by `open`: the two effects below just keep the DOM's own modal
// state in sync with it, in both directions — `open` flipping calls
// `showModal()`/`close()`, and the browser closing it (Esc) flips `open` back
// through `onClose`. Content always scrolls INSIDE the dialog
// (`max-h-[90vh]` on the element, `overflow-auto` on the body) — the page
// behind it never scrolls.
//
// `confirmClose`: a dialog holding a draft asks before it goes — × and Esc call it with the close,
// which runs only if it says so (`confirmLeave`).

import { type ComponentProps, type ReactNode, useEffect, useRef } from 'react';

import { Button } from '@/shared/components/ui/button';
import { cn } from '@/shared/lib/utils';

const SIZE_CLASS = {
  content: 'w-fit max-w-[90vw]',
  wide: 'w-[min(90vw,64rem)]',
  // Nearly the whole screen: a form worked on beside its assistant.
  full: 'w-[96vw] max-w-[96vw]',
} as const;

export function Dialog({
  open,
  onClose,
  title,
  size = 'content',
  confirmClose,
  className,
  children,
  ...props
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title: ReactNode;
  readonly size?: keyof typeof SIZE_CLASS;
  readonly confirmClose?: (close: () => void) => void;
  readonly children: ReactNode;
} & Omit<ComponentProps<'dialog'>, 'open' | 'title' | 'children'>) {
  const ref = useRef<HTMLDialogElement>(null);
  // The element that had focus when the dialog opened — focus returns there
  // on close, native modal behaviour a manually-managed overlay loses.
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) {
      openerRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    // Fires for every close path — Esc (native 'cancel' then 'close'), the
    // header button below, or a caller closing `open` itself — so this is
    // the one place that reports the close and returns focus.
    const handleClose = () => {
      onClose();
      openerRef.current?.focus();
    };
    dialog.addEventListener('close', handleClose);
    return () => {
      dialog.removeEventListener('close', handleClose);
    };
  }, [onClose]);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null || confirmClose === undefined) return;
    const onCancel = (event: Event) => {
      event.preventDefault();
      confirmClose(() => {
        dialog.close();
      });
    };
    dialog.addEventListener('cancel', onCancel);
    return () => {
      dialog.removeEventListener('cancel', onCancel);
    };
  }, [confirmClose]);

  const requestClose = (): void => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (confirmClose === undefined) dialog.close();
    else
      confirmClose(() => {
        dialog.close();
      });
  };

  return (
    <dialog
      ref={ref}
      data-slot="dialog"
      className={cn(
        // `m-auto` centres a modal `<dialog>`: the base styles reset the UA's
        // `margin: auto`, which left every modal in the top-left corner.
        'm-auto max-h-[90vh] rounded-lg border bg-card p-0 text-foreground shadow-lg backdrop:bg-foreground/20',
        // eslint-disable-next-line security/detect-object-injection -- size is a closed `keyof typeof SIZE_CLASS` union
        SIZE_CLASS[size],
        className,
      )}
      {...props}
    >
      <div className="flex items-center justify-between gap-3 border-b px-4 py-2.5">
        <h2 className="min-w-0 truncate text-sm font-semibold">{title}</h2>
        <Button
          variant="ghost"
          size="sm"
          className="h-auto shrink-0 p-1"
          aria-label="Close"
          onClick={requestClose}
        >
          ×
        </Button>
      </div>
      <div className="max-h-[calc(90vh-2.75rem)] overflow-auto p-4">{children}</div>
    </dialog>
  );
}
