// A key hint: the key a shortcut is on, drawn as a key cap (the heavier bottom
// edge). A `<kbd>`, so assistive tech reads it as keyboard input.

import type { ComponentProps } from 'react';

import { cn } from '@/shared/lib/utils';

function Kbd({ className, ...props }: ComponentProps<'kbd'>) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        'inline-flex shrink-0 items-center rounded-sm border border-b-2 bg-card px-1 py-0.5 font-mono text-[11px] font-medium leading-none text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}

export { Kbd };
