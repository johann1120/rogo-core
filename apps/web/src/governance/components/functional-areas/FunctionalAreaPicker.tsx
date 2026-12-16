'use client';

// The one way to pick functional areas (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2, "Shared components"): the work item pane, the intake compose card
// and a change request's area editor.
//
// The chosen areas are chips, the first one the primary (a star); every other
// chip can be made primary, and any removed. "Add" opens a `Popover` over a
// multiple `Combobox` of the catalog the caller passes — the areas of the
// chosen projects' repositories, from `GET /api/functional-areas`:
//   - each repository a group, its tree indented, children under their parent
//   - level 3 folded under its level 2 behind "Show N more" until a search,
//     which finds every level and shows each row's parent path
//     (_plans/functional-areas/functional-area-hierarchy.md, step 4.3)
//   - the cross-cutting areas of every repository in one group, last
//   - a repository with no code map says so, in a row that cannot be picked
//   - picking a child does not pick its parent: a child is its own area, and
//     a parent and its child may both be picked
// A chosen id the map has since renamed or split ticks the row of what it
// became, and its chip reads as that.
// A chosen area its repository's map no longer declares is a warning chip,
// "not in the code map", and stays until someone removes it (decision 12).
// The picker never drops an area on its own; the caller decides what a
// change of project removes.

import type { RepositoryFunctionalAreas, WorkItemFunctionalArea } from '@rogo/api-schemas';
import { useRef, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Combobox, type ComboboxOption } from '@/shared/components/ui/combobox';
import { PlusIcon } from '@/shared/components/ui/icons';
import { Popover } from '@/shared/components/ui/popover';
import { RelativeTime } from '@/shared/components/ui/relative-time';
import { cn } from '@/shared/lib/utils';

import {
  ancestorPath,
  areaKey,
  chosenKeys,
  foldsOf,
  oldestRefresh,
  pathOf,
  rechoose,
  resolveArea,
  spansRepositories,
  splitCrossCutting,
  type TreeRow,
  treeOrder,
} from './areaTree';
import { FunctionalAreaChip } from './FunctionalAreaChips';

const CROSS_CUTTING = 'Cross-cutting';
const NO_CODE_MAP = 'No code map yet, so there are no functional areas to pick.';
const NO_AREAS = 'Its code map declares no functional areas yet.';

export interface FunctionalAreaPickerProps {
  /** The areas of the chosen projects' repositories. */
  readonly repositories: readonly RepositoryFunctionalAreas[];
  /** The chosen areas, the first the primary. */
  readonly value: readonly WorkItemFunctionalArea[];
  readonly onChange: (next: WorkItemFunctionalArea[]) => void;
  /** The trigger's id, for the `Label` that names the field. */
  readonly id?: string;
  /** What the trigger says while there are no repositories to pick from. */
  readonly disabledText?: string;
  /** Read only for now (a save in flight): the chips stay, nothing can change. */
  readonly disabled?: boolean;
  readonly className?: string;
}

interface Catalog {
  readonly options: ComboboxOption[];
  /** Every pickable option's area, by its value. */
  readonly byKey: ReadonlyMap<string, WorkItemFunctionalArea>;
}

function catalogOf(repositories: readonly RepositoryFunctionalAreas[]): Catalog {
  const multiRepository = repositories.length > 1;
  const options: ComboboxOption[] = [];
  const crossCutting: ComboboxOption[] = [];
  const byKey = new Map<string, WorkItemFunctionalArea>();

  for (const repository of repositories) {
    const { repositoryId, repositoryName } = repository;
    if (repository.areas.length === 0) {
      options.push({
        value: `none:${repositoryId}`,
        label: repository.hasCodeMap ? NO_AREAS : NO_CODE_MAP,
        group: repositoryName,
        disabled: true,
        keywords: [repositoryName],
      });
      continue;
    }
    const toOption = (
      { area, depth }: TreeRow,
      group: string,
      aside: string,
      foldedUnder: string | undefined,
    ): ComboboxOption => {
      const value = { repositoryId, functionalAreaId: area.id };
      const key = areaKey(value);
      byKey.set(key, value);
      const path = ancestorPath(repository.areas, area.id);
      return {
        value: key,
        label: area.name,
        description: area.purpose,
        aside,
        depth,
        group,
        // While a search hides the tree, the row says where it sits.
        ...(path === '' ? {} : { context: path }),
        ...(foldedUnder === undefined
          ? {}
          : { collapsedUnder: areaKey({ repositoryId, functionalAreaId: foldedUnder }) }),
        // A search for the parent, the repository or the id finds the area too.
        keywords: [
          area.id,
          repositoryName,
          ...pathOf(repository.areas, area.id)
            .slice(0, -1)
            .map((ancestor) => ancestor.name),
        ],
      };
    };
    const split = splitCrossCutting(repository.areas);
    const functional = treeOrder(split.functional);
    const functionalFolds = foldsOf(functional);
    for (const row of functional) {
      options.push(toOption(row, repositoryName, row.area.id, functionalFolds.get(row.area.id)));
    }
    const concerns = treeOrder(split.crossCutting);
    const concernFolds = foldsOf(concerns);
    for (const row of concerns) {
      crossCutting.push(
        toOption(
          row,
          CROSS_CUTTING,
          multiRepository ? `${repositoryName} / ${row.area.id}` : row.area.id,
          concernFolds.get(row.area.id),
        ),
      );
    }
  }
  return { options: [...options, ...crossCutting], byKey };
}

export function FunctionalAreaPicker({
  repositories,
  value,
  onChange,
  id,
  disabledText = 'Choose a project first',
  disabled = false,
  className,
}: FunctionalAreaPickerProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const unavailable = repositories.length === 0;
  const { options, byKey } = catalogOf(repositories);
  const showRepository = repositories.length > 1 || spansRepositories(value);
  const refreshed = oldestRefresh(repositories);

  // The combobox appends a pick and filters out an unpick, so the first area
  // stays the primary. A chosen area the catalog no longer offers is still in
  // its value, and so still in what comes back; a former id stays as it was
  // until the row of what it became is unpicked.
  const pick = (keys: string[]) => {
    onChange(rechoose(repositories, value, keys, (key) => byKey.get(key)));
  };

  // The chip that had focus goes (removed) or loses its button (made primary),
  // so focus moves to the trigger rather than falling to the page.
  const change = (next: WorkItemFunctionalArea[]) => {
    onChange(next);
    triggerRef.current?.focus();
  };

  let triggerText = 'Add';
  if (unavailable) triggerText = disabledText;
  else if (value.length === 0) triggerText = 'Add functional areas';

  return (
    <div
      data-slot="functional-area-picker"
      className={cn('flex flex-wrap items-center gap-1 py-0.5', className)}
    >
      {value.map((area, index) => {
        const others = value.filter((_, i) => i !== index);
        return (
          <FunctionalAreaChip
            key={areaKey(area)}
            resolved={resolveArea(repositories, area)}
            primary={index === 0}
            showRepository={showRepository}
            disabled={disabled}
            onRemove={() => {
              change(others);
            }}
            onMakePrimary={
              index === 0
                ? undefined
                : () => {
                    change([area, ...others]);
                  }
            }
          />
        );
      })}
      <Button
        ref={triggerRef}
        id={id}
        type="button"
        variant="ghost"
        size="sm"
        disabled={disabled || unavailable}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="h-6 gap-1 px-1.5 font-normal text-muted-foreground hover:text-foreground"
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        <PlusIcon className="size-3" />
        {triggerText}
      </Button>
      <Popover
        open={open && !unavailable && !disabled}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        width={400}
      >
        <Combobox
          multiple
          options={options}
          value={chosenKeys(repositories, value)}
          onValueChange={pick}
          placeholder="Find a functional area"
          label="Functional areas"
          emptyText="No functional area matches."
          footer={
            <>
              From each repository’s code map, refreshed{' '}
              {refreshed === null ? (
                'recently'
              ) : (
                <RelativeTime iso={refreshed} fallback="recently" />
              )}
              . The first functional area you pick is the primary one.
            </>
          }
        />
      </Popover>
    </div>
  );
}
