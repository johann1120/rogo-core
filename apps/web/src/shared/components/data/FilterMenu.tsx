'use client';

// One filter in a list's toolbar, as a chip. Off, it is a dashed "+ Status"
// that asks to be used; on, it says what it holds — "Status: Open" — with a
// separate × beside it that clears it in one press. The chip opens a
// `Popover` over a multiple-choice `Combobox`: each option's `aside` is its
// count, supplied by the caller, and `top` carries presets above the list
// (Status's Open / Closed / All).
//
// The chip names a whole set of values.
// It stays a `Button` (outline, small) with the chip's border and type; the
// panel stays open while values are toggled, like any multiple choice.

import { countOf } from '@rogo/api-schemas/primitives';
import { type ReactNode, useRef, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Combobox, type ComboboxOption } from '@/shared/components/ui/combobox';
import { PlusIcon, XIcon } from '@/shared/components/ui/icons';
import { Popover } from '@/shared/components/ui/popover';
import { cn } from '@/shared/lib/utils';

export interface FilterMenuProps {
  /** The filter's name, as a person reads it: "Status", "Functional area". */
  readonly label: string;
  readonly values: readonly string[];
  /** The whole selection after a change; `[]` clears the filter. */
  readonly onChange: (values: string[]) => void;
  /** The choices, each with its count as `aside`. */
  readonly options: readonly ComboboxOption[];
  /** What the chip says when on. Default: the one option's label, or "n <label>s". */
  readonly summary?: (values: readonly string[]) => string;
  /** Above the list inside the panel: presets such as Open / Closed / All. */
  readonly top?: ReactNode;
  /** Under the list: what a choice matches ("…or one under it"). */
  readonly footer?: ReactNode;
  /** The panel's width in px. */
  readonly width?: number;
}

// A label's plural noun ("types", "statuses"): `es` after an `s`, which `countOf`'s default
// plural does not do.
function plural(label: string): string {
  const lower = label.toLowerCase();
  return lower.endsWith('s') ? `${lower}es` : `${lower}s`;
}

/** "Bug" for one value (the option's label, else the value itself); "3 types" for more. */
export function defaultFilterSummary(
  label: string,
  options: readonly ComboboxOption[],
  values: readonly string[],
): string {
  const [only] = values;
  if (values.length === 1 && only !== undefined) {
    return options.find((option) => option.value === only)?.label ?? only;
  }
  return countOf(values.length, label.toLowerCase(), plural(label));
}

export function FilterMenu({
  label,
  values,
  onChange,
  options,
  summary,
  top,
  footer,
  width = 260,
}: FilterMenuProps) {
  const [open, setOpen] = useState(false);
  const chipRef = useRef<HTMLButtonElement>(null);
  const on = values.length > 0;
  const said = on ? (summary?.(values) ?? defaultFilterSummary(label, options, values)) : '';

  return (
    <span
      data-slot="filter-menu"
      data-state={on ? 'on' : 'off'}
      className="inline-flex items-center"
    >
      <Button
        ref={chipRef}
        type="button"
        variant="outline"
        size="sm"
        aria-haspopup="listbox"
        aria-expanded={open}
        className={cn(
          'h-8 gap-1.5 px-2.5 text-[13px] font-normal',
          on
            ? 'rounded-r-none bg-card text-foreground'
            : 'border-dashed border-muted-foreground/45 text-muted-foreground hover:border-muted-foreground hover:bg-transparent hover:text-foreground',
        )}
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        {on ? (
          <>
            <span>{label}:</span>
            {/* The gap is the flex gap's; this space is for the accessible name. */}{' '}
            <span className="max-w-60 truncate font-medium">{said}</span>
          </>
        ) : (
          <>
            <PlusIcon className="size-3" />
            <span>{label}</span>
          </>
        )}
      </Button>
      {on ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Clear the ${label} filter`}
          className="h-8 w-7 rounded-l-none border-l-0 bg-card px-0 text-muted-foreground hover:text-foreground"
          onClick={() => {
            onChange([]);
            // The × goes away with the filter; the chip keeps the keyboard's place.
            chipRef.current?.focus();
          }}
        >
          <XIcon className="size-3" />
        </Button>
      ) : null}
      <Popover open={open} onOpenChange={setOpen} anchorRef={chipRef} width={width}>
        {top === undefined ? null : (
          <div data-slot="filter-menu-top" className="px-2.5 pt-2">
            {top}
          </div>
        )}
        <Combobox
          multiple
          options={options}
          value={values}
          onValueChange={onChange}
          placeholder={`Filter by ${label.toLowerCase()}`}
          footer={footer}
        />
      </Popover>
    </span>
  );
}
