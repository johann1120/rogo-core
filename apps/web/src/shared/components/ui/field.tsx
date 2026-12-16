// A label stacked on its control, with room for a hint underneath.
//
// Exists so the GAP between a label and its input is decided once. Left to
// each screen it was `mb-1` here, `gap-2` there, nothing somewhere else —
// which reads as three different forms even when the colours all match.
//
// `Field` owns the spacing only. Association is still `Label htmlFor` + the
// control's `id`, which `Label` makes mandatory.

import type { ComponentProps } from 'react';

import { cn } from '@/shared/lib/utils';

function Field({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="field" className={cn('flex flex-col gap-1.5', className)} {...props} />;
}

// The line under a control: a hint, or what went wrong.
function FieldHint({
  className,
  tone = 'muted',
  ...props
}: ComponentProps<'p'> & { readonly tone?: 'muted' | 'error' }) {
  return (
    <p
      data-slot="field-hint"
      className={cn(
        'text-xs',
        tone === 'error' ? 'text-destructive' : 'text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}

export { Field, FieldHint };
