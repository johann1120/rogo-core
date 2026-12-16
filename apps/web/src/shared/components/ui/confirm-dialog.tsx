'use client';

// A question before something that cannot be taken back: "Delete RQ-22?",
// "Save your changes first?". Built on `Dialog`, so Esc, the backdrop, the
// focus trap and focus return are the browser's.
//
// The body says what will happen. The actions are buttons named by what they
// do ("Delete request", "Cancel it instead", "Discard changes"), never OK and
// Cancel, and the safe way out is always one of them. Focus lands on that safe
// action — the one marked `autoFocus`, else the first that is not
// destructive — so Enter can never delete by accident. With no safe action at
// all, focus stays on the dialog's own Close.

import { type ReactNode, useEffect, useId, useRef } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Dialog } from '@/shared/components/ui/dialog';
import { cn } from '@/shared/lib/utils';

export interface ConfirmAction {
  // What the button does, e.g. "Delete RQ-22". Unique within a dialog — two
  // buttons with one name would be one too many — so it is also the key.
  readonly label: string;
  readonly onClick: () => void;
  readonly variant?: 'default' | 'destructive' | 'outline' | 'secondary' | 'ghost' | 'success';
  // This action takes focus when the dialog opens. Give it to the safe one.
  readonly autoFocus?: boolean;
  readonly disabled?: boolean;
}

function focusIndex(actions: readonly ConfirmAction[]): number {
  const marked = actions.findIndex((a) => a.autoFocus === true);
  if (marked !== -1) return marked;
  return actions.findIndex((a) => a.variant !== 'destructive' && a.disabled !== true);
}

export function ConfirmDialog({
  open,
  onClose,
  title,
  actions,
  className,
  children,
}: {
  readonly open: boolean;
  // Every way out that is not an action: Esc, the backdrop, the header's ×.
  readonly onClose: () => void;
  readonly title: ReactNode;
  readonly actions: readonly ConfirmAction[];
  readonly className?: string;
  // What will happen, in a sentence or two, and what is kept.
  readonly children: ReactNode;
}) {
  const titleId = useId();
  const bodyId = useId();
  const safeRef = useRef<HTMLButtonElement>(null);
  const safe = focusIndex(actions);

  // `Dialog`'s own effect has already called `showModal()` by now (a child's
  // effects run before its parent's), which put focus on the first button in
  // the dialog — its ×. This moves it on to the safe action.
  useEffect(() => {
    if (open) safeRef.current?.focus();
  }, [open]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={<span id={titleId}>{title}</span>}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      className={cn('w-[min(31rem,90vw)]', className)}
    >
      <div className="flex flex-col gap-4">
        <div id={bodyId} className="flex flex-col gap-2.5 text-sm">
          {children}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          {actions.map((action, i) => (
            <Button
              key={action.label}
              ref={i === safe ? safeRef : undefined}
              type="button"
              size="sm"
              variant={action.variant ?? 'default'}
              disabled={action.disabled}
              onClick={action.onClick}
            >
              {action.label}
            </Button>
          ))}
        </div>
      </div>
    </Dialog>
  );
}
