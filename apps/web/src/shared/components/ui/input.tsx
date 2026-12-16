// The one definition of a text input. Border, radius and focus ring match
// `Button` so a control and a button sitting in the same row agree.
//
// `variant="title"` is a record's title edited in place (the work item pane):
// large type with no box until hovered or focused, and pulled out by its own
// padding so the text lines up with the content around it, not the border.
// `variant="ghost"` is the same idea at a property's size — a value in a
// `PropertyList` that reads as text until it is hovered or focused.

import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';

import { cn } from '@/shared/lib/utils';

const inputVariants = cva(
  'w-full rounded-md border outline-none transition-colors placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive',
  {
    variants: {
      variant: {
        default: 'bg-card px-3 py-1.5 text-sm',
        title:
          '-mx-2 -my-1 w-[calc(100%+1rem)] border-transparent bg-transparent px-2 py-1 font-semibold text-xl tracking-[-0.01em] hover:border-border focus-visible:border-ring',
        ghost:
          '-ml-2 h-[1.875rem] w-[calc(100%+0.5rem)] border-transparent bg-transparent px-2 text-[13px] hover:border-border focus-visible:border-ring',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

function Input({
  className,
  variant,
  ...props
}: ComponentProps<'input'> & VariantProps<typeof inputVariants>) {
  return (
    <input
      data-slot="input"
      data-variant={variant ?? 'default'}
      className={cn(inputVariants({ variant, className }))}
      {...props}
    />
  );
}

export { Input, inputVariants };
