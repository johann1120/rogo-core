'use client';

// Pick one work item (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2): an Epic's Initiative, and — through `workItemOption` — the work
// item a duplicate points at. The trigger shows the chosen one as its kind,
// number and title; the panel is a `Combobox` searched by number (`B-17`,
// `#17` or `17`) or by title.
//
// `noneLabel` adds a first option meaning "none" ("No initiative"), which the
// trigger then shows while nothing is chosen. `filter` narrows the choices
// (the customer's Initiatives); the chosen one is found among all `items`.

import type { WorkItemRef as WorkItemRefData } from '@rogo/api-schemas';
import { type ReactNode, useRef, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Combobox, type ComboboxOption } from '@/shared/components/ui/combobox';
import { ChevronDownIcon } from '@/shared/components/ui/icons';
import { Popover } from '@/shared/components/ui/popover';
import { WORK_ITEM_STATUS } from '@/shared/lib/status';

import { KindIcon } from './KindIcon';

// The "none" option's value; no work item id is empty.
const NONE = '';

/** A work item as a `Combobox` option: kind and number before the title, status at the end. */
export function workItemOption(item: WorkItemRefData): ComboboxOption {
  return {
    value: item.id,
    label: item.title,
    keywords: [item.displayNumber, String(item.number), `#${String(item.number)}`],
    icon: (
      <span className="inline-flex shrink-0 items-center gap-1.5">
        <KindIcon kind={item.kind} size={13} labelled />{' '}
        <span className="min-w-9 font-mono text-xs text-muted-foreground">
          {item.displayNumber}
        </span>{' '}
      </span>
    ),
    aside: WORK_ITEM_STATUS[item.status].label,
  };
}

function WorkItemPicker({
  items,
  value,
  onChange,
  noneLabel,
  filter,
  id,
  placeholder = 'Choose a work item',
  invalid = false,
  'aria-label': ariaLabel,
}: {
  readonly items: readonly WorkItemRefData[];
  /** The chosen work item's id, or null for none. */
  readonly value: string | null;
  readonly onChange: (id: string | null) => void;
  /** Offer "none" first, in these words ("No initiative"). */
  readonly noneLabel?: string | undefined;
  /** Which of `items` are offered. */
  readonly filter?: ((item: WorkItemRefData) => boolean) | undefined;
  /** The trigger's id, for the `Label` that names it. */
  readonly id?: string | undefined;
  /** Shown while nothing is chosen and there is no `noneLabel`. */
  readonly placeholder?: string | undefined;
  readonly invalid?: boolean | undefined;
  readonly 'aria-label'?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const chosen = value === null ? undefined : items.find((item) => item.id === value);
  const offered = filter === undefined ? items : items.filter((item) => filter(item));
  const options: ComboboxOption[] = [
    ...(noneLabel === undefined ? [] : [{ value: NONE, label: noneLabel }]),
    ...offered.map((item) => workItemOption(item)),
  ];
  const selected = value ?? (noneLabel === undefined ? null : NONE);

  let shown: ReactNode;
  if (chosen !== undefined) {
    shown = (
      <>
        <KindIcon kind={chosen.kind} size={13} labelled />{' '}
        <span className="shrink-0 font-mono text-xs text-muted-foreground">
          {chosen.displayNumber}
        </span>{' '}
        <span className="min-w-0 truncate">{chosen.title}</span>
      </>
    );
  } else if (value === null) {
    shown = <span className="text-muted-foreground">{noneLabel ?? placeholder}</span>;
  } else {
    shown = <span className="text-warning">deleted work item</span>;
  }

  return (
    <>
      <Button
        ref={triggerRef}
        id={id}
        type="button"
        variant="pick"
        size="pick"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-invalid={invalid ? true : undefined}
        className="-ml-2 max-w-[calc(100%+0.5rem)]"
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        {shown}
        <ChevronDownIcon className="text-muted-foreground" />
      </Button>
      <Popover open={open} onOpenChange={setOpen} anchorRef={triggerRef} width={380}>
        <Combobox
          options={options}
          value={selected}
          placeholder="Search by number or title"
          onValueChange={(next) => {
            onChange(next === NONE ? null : next);
            setOpen(false);
          }}
        />
      </Popover>
    </>
  );
}

export { WorkItemPicker };
