// What a list or a pane shows when there is nothing in it: what is missing,
// a line on why or what to do, and the actions that start something. One
// definition so "nothing yet" and "nothing matches" read the same on every
// screen, instead of an inline muted paragraph each time.

import type { ComponentProps, ReactNode } from 'react';

import { cn } from '@/shared/lib/utils';

function EmptyState({
  icon,
  title,
  description,
  actions,
  className,
  ...props
}: {
  readonly icon?: ReactNode;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly actions?: ReactNode;
} & Omit<ComponentProps<'div'>, 'title' | 'children'>) {
  return (
    <div
      data-slot="empty-state"
      className={cn('flex max-w-[40rem] flex-col items-start gap-4 px-8 py-10', className)}
      {...props}
    >
      {icon !== undefined && (
        <div aria-hidden="true" className="text-muted-foreground">
          {icon}
        </div>
      )}
      <div className="flex flex-col gap-1">
        <h2 className="text-balance font-semibold text-lg">{title}</h2>
        {description !== undefined && (
          <p className="text-muted-foreground text-sm">{description}</p>
        )}
      </div>
      {actions !== undefined && (
        <div className="flex w-full flex-wrap items-center gap-2">{actions}</div>
      )}
    </div>
  );
}

export { EmptyState };
