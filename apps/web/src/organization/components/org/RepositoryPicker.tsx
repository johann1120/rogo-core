'use client';

// Choosing one repository (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2, "Shared components"): a `Button` that names the choice, opening a
// `Popover` over a single `Combobox` — search, ↑↓, Enter, Esc — in place of
// the compose card's inline `<Select>`. Picking closes it and focus returns to
// the trigger.
//
// The rest of the props go to the trigger, so a caller can name it
// (`aria-label`), test it (`data-testid`) or disable it.

import { type ComponentProps, useRef, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Combobox } from '@/shared/components/ui/combobox';
import { ChevronDownIcon } from '@/shared/components/ui/icons';
import { Popover } from '@/shared/components/ui/popover';
import { cn } from '@/shared/lib/utils';

export interface RepositoryChoice {
  readonly id: string;
  readonly name: string;
  readonly defaultBranch?: string;
}

export type RepositoryPickerProps = Omit<
  ComponentProps<'button'>,
  'value' | 'onChange' | 'children' | 'type' | 'ref'
> & {
  readonly repositories: readonly RepositoryChoice[];
  readonly value: string | null;
  readonly onChange: (repositoryId: string) => void;
  /** What the trigger says before a choice; "Choose a repository" by default. */
  readonly placeholder?: string;
};

export function RepositoryPicker({
  repositories,
  value,
  onChange,
  placeholder = 'Choose a repository',
  className,
  onClick,
  ...props
}: RepositoryPickerProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const chosen = repositories.find((repository) => repository.id === value);

  return (
    <>
      <Button
        {...props}
        ref={triggerRef}
        type="button"
        variant="outline"
        size="sm"
        aria-haspopup="listbox"
        aria-expanded={open}
        className={cn('max-w-full justify-between gap-1.5 font-normal', className)}
        onClick={(event) => {
          onClick?.(event);
          setOpen((was) => !was);
        }}
      >
        <span className={cn('min-w-0 truncate', chosen === undefined && 'text-muted-foreground')}>
          {chosen?.name ?? placeholder}
        </span>
        <ChevronDownIcon className="text-muted-foreground" />
      </Button>
      <Popover open={open} onOpenChange={setOpen} anchorRef={triggerRef} width={320}>
        <Combobox
          options={repositories.map((repository) => ({
            value: repository.id,
            label: repository.name,
            // Its id finds it too: a link or a test knows a repository by id.
            keywords: [repository.id],
            ...(repository.defaultBranch === undefined ? {} : { aside: repository.defaultBranch }),
          }))}
          value={chosen === undefined ? null : chosen.id}
          onValueChange={(repositoryId) => {
            setOpen(false);
            if (repositoryId !== value) onChange(repositoryId);
          }}
          placeholder="Find a repository"
          label="Repositories"
          emptyText="No repository matches."
        />
      </Popover>
    </>
  );
}
