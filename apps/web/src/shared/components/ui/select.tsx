// The one definition of a dropdown. A native <select>, styled to match
// `Input` — deliberately NOT a Radix/JS re-implementation: that needs focus
// trapping, scroll locking and positioning, which is a dependency tree for a
// control the platform already ships (and does better on touch devices).
//
// Trade-off owned: the open menu is drawn by the OS, so its font and colours
// are not ours. The closed control — the part on the page — matches.

import type { ComponentProps } from 'react';

import { cn } from '@/shared/lib/utils';

function Select({ className, ...props }: ComponentProps<'select'>) {
  return (
    <select
      data-slot="select"
      className={cn(
        'rounded-md border bg-card px-3 py-1.5 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive',
        className,
      )}
      {...props}
    />
  );
}

export { Select };
