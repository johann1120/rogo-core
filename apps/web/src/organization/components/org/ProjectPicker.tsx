'use client';

// Picks a work item's project, or an Epic's projects
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 2, decision
// 3). The trigger shows the choice as org paths; the panel is a `Combobox`
// of the customer's projects grouped by product, each with its repositories
// beside it. Single choice closes on the pick; `multiple` toggles and stays
// open.
//
// A chosen project the customer no longer has shows as "removed project"
// (decision 12). With several projects it is also listed, ticked, under
// "Removed", so the operator can untick it; a single choice is replaced by
// the next pick.

import type { ChoiceProduct } from '@rogo/api-schemas';
import { useRef, useState } from 'react';
import { OrgPaths } from '@/organization/components/org/OrgPath';
import { Button } from '@/shared/components/ui/button';
import { Combobox, type ComboboxOption } from '@/shared/components/ui/combobox';
import { ChevronDownIcon } from '@/shared/components/ui/icons';
import { Popover } from '@/shared/components/ui/popover';
import { cn } from '@/shared/lib/utils';

function projectOptions(
  products: readonly ChoiceProduct[],
  value: readonly string[],
  multiple: boolean,
): ComboboxOption[] {
  const options: ComboboxOption[] = products.flatMap((product) =>
    product.projects.map((project) => ({
      value: project.id,
      label: project.name,
      group: product.name,
      keywords: [product.name],
      aside:
        project.repositories.length > 0
          ? project.repositories.map((repository) => repository.name).join(', ')
          : undefined,
    })),
  );
  if (!multiple) return options;
  const known = new Set(options.map((option) => option.value));
  const removed = value
    .filter((id) => !known.has(id))
    .map((id) => ({ value: id, label: 'removed project', group: 'Removed' }));
  return [...options, ...removed];
}

export function ProjectPicker({
  products,
  value,
  onChange,
  multiple = false,
  id,
  invalid = false,
  className,
}: {
  /** The customer's products with their projects and repositories (`/api/work-items/choices`). */
  readonly products: readonly ChoiceProduct[];
  /** The chosen project ids; one at most unless `multiple`. */
  readonly value: readonly string[];
  readonly onChange: (projectIds: string[]) => void;
  /** An Epic's projects: several, toggled, the panel stays open. */
  readonly multiple?: boolean;
  /** The trigger's id, for the `Label htmlFor` naming it. */
  readonly id?: string;
  readonly invalid?: boolean;
  readonly className?: string;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const options = projectOptions(products, value, multiple);

  const placeholder = multiple ? 'Choose projects' : 'Choose a project';

  return (
    <span className={cn('inline-flex min-w-0', className)}>
      <Button
        ref={anchorRef}
        id={id}
        type="button"
        variant="pick"
        size="pick"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-invalid={invalid ? true : undefined}
        className="-ml-2 min-w-0 max-w-[calc(100%+0.5rem)]"
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        {value.length > 0 ? (
          <OrgPaths products={products} projectIds={value} />
        ) : (
          <span className="text-muted-foreground">{placeholder}</span>
        )}
        <ChevronDownIcon className="text-muted-foreground" />
      </Button>
      <Popover open={open} onOpenChange={setOpen} anchorRef={anchorRef} width={300}>
        {multiple ? (
          <Combobox
            multiple
            options={options}
            value={value}
            onValueChange={onChange}
            placeholder="Find a project"
            emptyText={options.length === 0 ? 'This customer has no projects.' : undefined}
            footer="An Epic can span several projects."
          />
        ) : (
          <Combobox
            options={options}
            value={value[0] ?? null}
            onValueChange={(projectId) => {
              onChange([projectId]);
              setOpen(false);
            }}
            placeholder="Find a project"
            emptyText={options.length === 0 ? 'This customer has no projects.' : undefined}
            footer="A request, bug or tech debt item names one project."
          />
        )}
      </Popover>
    </span>
  );
}
