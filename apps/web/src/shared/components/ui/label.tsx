// The one definition of a form label — same pattern as `Button` and `Pill`:
// semantic tokens through `cn`, nothing else.
//
// A label needs BOTH halves of what the a11y rule asks for: a `for` naming
// its control, and visible text content. So `htmlFor` is a required prop and
// `children` is rendered explicitly rather than arriving through the spread —
// a self-closing <label {...props} /> has no text the linter (or a screen
// reader tree) can see.
//
// `htmlFor` is REQUIRED, not optional. A label that names no control is a
// caption pretending to be a label: screen readers announce nothing when the
// input takes focus, and clicking the text does not focus the field. Making
// it required means every call site must say which control it labels, so the
// a11y rule is satisfied by construction rather than silenced.
//
// The uppercase/tracked treatment fixes a real bug: at this size a muted
// label and a muted value rendered identically, so nothing on screen said
// which one you could click.

import type { ComponentProps } from 'react';

import { cn } from '@/shared/lib/utils';

function Label({
  className,
  htmlFor,
  children,
  ...props
}: ComponentProps<'label'> & { readonly htmlFor: string }) {
  return (
    <label
      data-slot="label"
      htmlFor={htmlFor}
      className={cn(
        'select-none text-xs font-medium uppercase tracking-wide text-muted-foreground',
        className,
      )}
      {...props}
    >
      {children}
    </label>
  );
}

export { Label };
