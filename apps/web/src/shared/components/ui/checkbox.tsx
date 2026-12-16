// The one checkbox under apps/web. A real `<input type="checkbox">` — so a
// click on the label, Space, a form and a screen reader all treat it as the
// platform's own — kept `sr-only` behind a drawn box, because the native box
// cannot take the design's colours in every browser. The label wraps the
// input, which is the association, so `label` needs no `id` (pass `id` when a
// `Label` elsewhere names it instead, or `aria-label` when there is no text).
//
// `CheckboxIndicator` is the drawn box alone, for a row that is already the
// control — a `Combobox` option carries `aria-selected`, and a second input
// inside it would be a second tab stop saying the same thing.

import type { ComponentProps, ReactNode } from 'react';

import { cn } from '@/shared/lib/utils';

/** The check glyph: the ticked box, a checked `Menu` item, the chosen `Combobox` option. */
function CheckMark({ className }: { readonly className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn('size-3.5 shrink-0', className)}
    >
      <path d="m3.5 8.25 3 3 6-6.5" />
    </svg>
  );
}

function CheckboxIndicator({
  checked,
  className,
}: {
  readonly checked: boolean;
  readonly className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      data-slot="checkbox-indicator"
      data-state={checked ? 'checked' : 'unchecked'}
      className={cn(
        'inline-grid size-3.5 shrink-0 place-items-center rounded-sm border-[1.5px] border-muted-foreground/70 text-primary-foreground',
        checked && 'border-primary bg-primary',
        className,
      )}
    >
      {checked ? <CheckMark className="size-2.75" /> : null}
    </span>
  );
}

function Checkbox({
  checked,
  onCheckedChange,
  label,
  className,
  ...props
}: Omit<
  ComponentProps<'input'>,
  'type' | 'checked' | 'defaultChecked' | 'onChange' | 'children'
> & {
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly label?: ReactNode;
}) {
  return (
    <label
      data-slot="checkbox"
      className={cn(
        'relative inline-flex cursor-pointer select-none items-center gap-1.5 text-[13px] has-disabled:cursor-not-allowed has-disabled:opacity-50',
        className,
      )}
    >
      <input
        type="checkbox"
        className="peer sr-only"
        checked={checked}
        onChange={(event) => {
          onCheckedChange(event.target.checked);
        }}
        {...props}
      />
      <CheckboxIndicator
        checked={checked}
        className="peer-focus-visible:ring-2 peer-focus-visible:ring-ring/50"
      />
      {label}
    </label>
  );
}

export { Checkbox, CheckboxIndicator, CheckMark };
