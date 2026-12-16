import type { ComponentProps } from 'react';

import { cn } from '@/shared/lib/utils';

/**
 * Small status/entity chip. Color comes from src/shared/lib/status.ts maps via
 * `className`; the base carries the shared shape so pill geometry stays
 * identical everywhere.
 */
function Pill({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      data-slot="pill"
      className={cn('inline-block rounded px-2 py-0.5 text-xs font-medium', className)}
      {...props}
    />
  );
}

export { Pill };
