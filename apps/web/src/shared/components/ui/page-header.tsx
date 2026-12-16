// A page's header — the same on every page (_plans/ui-consistency-pass.md):
// the title (and, beside it, what it is — a live dot, a status), a one-line
// description under it, and the things you can do at its right end. The most
// likely next action is the default (ink) button, the others outline to its
// left. It stays at the top while the page scrolls, so they never scroll away.
//
// A server component: actions that need the browser are client components
// passed in.

import type { ReactNode } from 'react';

import { cn } from '@/shared/lib/utils';

export function PageHeader({
  title,
  back,
  meta,
  description,
  actions,
  sticky = true,
  wrapTitle = true,
  className,
}: {
  readonly title: ReactNode;
  /** A way back, before the title: "← RQ-22". */
  readonly back?: ReactNode;
  /** Beside the title: a live dot, a status. */
  readonly meta?: ReactNode;
  /** One line under the title saying what the page is for. */
  readonly description?: ReactNode;
  /** The actions, the main one last (rightmost). */
  readonly actions?: ReactNode;
  /** Off where the header already sits inside a sticky block. */
  readonly sticky?: boolean;
  /** Disable wrapping to keep the title and its help button on one row. */
  readonly wrapTitle?: boolean;
  readonly className?: string;
}) {
  return (
    <header
      data-slot="page-header"
      className={cn(
        'flex flex-wrap items-start justify-between gap-x-4 gap-y-2',
        sticky && 'sticky top-0 z-10 -my-2 bg-background py-2',
        className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <div
          className={cn(
            'flex min-w-0',
            wrapTitle ? 'flex-wrap' : 'flex-nowrap',
            'items-center gap-x-3 gap-y-1',
          )}
        >
          {back}
          <h1 className="min-w-0 text-xl font-semibold tracking-tight">{title}</h1>
          {meta}
        </div>
        {description === undefined ? null : (
          <div className="max-w-[72ch] text-sm text-muted-foreground">{description}</div>
        )}
      </div>
      {actions === undefined ? null : (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{actions}</div>
      )}
    </header>
  );
}
