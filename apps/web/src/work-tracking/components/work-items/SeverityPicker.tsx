'use client';

// A Bug's severity (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2): a `Menu` of the four levels, Critical to Low, each with its bars
// and its meaning under it, so the choice is made by what the level means and
// not by a guess at the word.

import type { Severity } from '@rogo/api-schemas';
import { useRef, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { ChevronDownIcon } from '@/shared/components/ui/icons';
import { Menu, type MenuEntry } from '@/shared/components/ui/menu';
import { Popover } from '@/shared/components/ui/popover';
import { SEVERITY, SEVERITY_ORDER } from '@/shared/lib/status';

import { SeverityMark } from './SeverityMark';

function isSeverity(id: string): id is Severity {
  return (SEVERITY_ORDER as readonly string[]).includes(id);
}

function SeverityPicker({
  value,
  onChange,
  id,
  invalid = false,
  'aria-label': ariaLabel,
}: {
  readonly value: Severity;
  readonly onChange: (value: Severity) => void;
  /** The trigger's id, for the `Label` that names it. */
  readonly id?: string | undefined;
  readonly invalid?: boolean | undefined;
  readonly 'aria-label'?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  const valueLabel = SEVERITY[value].label;
  const items: MenuEntry[] = SEVERITY_ORDER.map((severity) => {
    // eslint-disable-next-line security/detect-object-injection -- closed literal map
    const { label, description } = SEVERITY[severity];
    return {
      id: severity,
      label,
      description,
      icon: <SeverityMark severity={severity} />,
      checked: value === severity,
    };
  });

  return (
    <>
      <Button
        ref={triggerRef}
        id={id}
        type="button"
        variant="pick"
        size="pick"
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-invalid={invalid ? true : undefined}
        className="-ml-2"
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        <SeverityMark severity={value} />
        <span>{valueLabel}</span>
        <ChevronDownIcon className="text-muted-foreground" />
      </Button>
      <Popover open={open} onOpenChange={setOpen} anchorRef={triggerRef} width={330}>
        <Menu
          aria-label="Severity"
          items={items}
          onSelect={(picked) => {
            if (isSeverity(picked)) onChange(picked);
            setOpen(false);
          }}
        />
      </Popover>
    </>
  );
}

export { SeverityPicker };
