'use client';

// Functional areas, read only (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2, "Shared components"): the Work Items list and pane, the Initiative
// roll-up and a change request's areas. A work item stores ids (R25); the
// names come from the catalog the caller passes, the functional area store's
// `GET /api/functional-areas`.
//
// A chip shows the area's name, and its full path (`Agents › Harnesses`), id,
// repository and purpose on hover; a child whose name repeats elsewhere in its
// map shows its path, so two "Sessions" are never one. An area that has left
// its repository's code map stays, marked "not in the code map" (decision
// 12). `compact` is the list's cell: the first name and "+n", the ids on hover.
//
// `FunctionalAreaChip` is the one chip, also drawn by `FunctionalAreaPicker`
// with its remove and make-primary buttons.

import type { RepositoryFunctionalAreas, WorkItemFunctionalArea } from '@rogo/api-schemas';
import type { ReactNode } from 'react';

import { Button } from '@/shared/components/ui/button';
import { StarIcon, XIcon } from '@/shared/components/ui/icons';
import { areaRoleChip } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { type ResolvedArea, resolveArea, spansRepositories } from './areaTree';

const PRIMARY_LABEL = 'Primary functional area';

// The primary chip's mark: filled, and named for a screen reader and on hover.
function PrimaryMark() {
  return (
    <span
      role="img"
      aria-label={PRIMARY_LABEL}
      title={PRIMARY_LABEL}
      className="inline-flex shrink-0"
    >
      <StarIcon fill="currentColor" className="size-2.75" />
    </span>
  );
}

export interface FunctionalAreaChipProps {
  readonly resolved: ResolvedArea;
  /** Drawn with the brand accent and a star. */
  readonly primary?: boolean;
  /** Prefix the repository's name: only when the areas span more than one repository. */
  readonly showRepository?: boolean;
  /** A line added to the hover, such as why the area was chosen. */
  readonly note?: string | undefined;
  readonly onRemove?: (() => void) | undefined;
  readonly onMakePrimary?: (() => void) | undefined;
  readonly disabled?: boolean;
}

export function FunctionalAreaChip({
  resolved,
  primary = false,
  showRepository = false,
  note,
  onRemove,
  onMakePrimary,
  disabled = false,
}: FunctionalAreaChipProps) {
  const { label, stale, repositoryName } = resolved;
  const title = note === undefined || note === '' ? resolved.title : `${resolved.title}\n${note}`;
  let tone = 'bg-muted';
  if (stale) {
    tone =
      'bg-warning/10 text-warning outline-1 -outline-offset-1 outline-dashed outline-warning/45';
  } else if (primary) {
    tone = areaRoleChip('primary');
  }
  return (
    <span
      data-slot="functional-area-chip"
      data-stale={stale ? 'true' : undefined}
      data-primary={primary ? 'true' : undefined}
      title={title}
      className={cn(
        'group inline-flex h-6 max-w-full min-w-0 items-center gap-1 whitespace-nowrap rounded-sm px-2 text-xs font-medium',
        tone,
      )}
    >
      {primary ? <PrimaryMark /> : null}
      {onMakePrimary === undefined ? null : (
        // Folded away until the chip is hovered, but never `display: none`:
        // it keeps its place in the tab order, and opens when focused.
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          aria-label={`Make ${label} the primary functional area`}
          title="Make primary"
          className="h-4 w-0 overflow-hidden rounded-sm p-0 opacity-0 hover:bg-foreground/10 hover:opacity-100 focus-visible:w-4 focus-visible:opacity-100 group-hover:w-4 group-hover:opacity-60"
          onClick={onMakePrimary}
        >
          <StarIcon className="size-2.75" />
        </Button>
      )}
      {showRepository && repositoryName !== null ? (
        <span className="font-normal text-muted-foreground">{repositoryName} /</span>
      ) : null}
      <span className="min-w-0 truncate">{label}</span>
      {stale ? <span className="font-normal">not in the code map</span> : null}
      {onRemove === undefined ? null : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          aria-label={`Remove ${label}`}
          className="size-4 rounded-sm p-0 opacity-60 hover:bg-foreground/10 hover:opacity-100"
          onClick={onRemove}
        >
          <XIcon className="size-2.75" />
        </Button>
      )}
    </span>
  );
}

export interface FunctionalAreaChipsProps {
  /** The catalog the names come from: the repositories these areas belong to. */
  readonly repositories: readonly RepositoryFunctionalAreas[];
  readonly areas: readonly WorkItemFunctionalArea[];
  /** The list's cell: the first name and "+n", every id on hover. */
  readonly compact?: boolean;
  /** Shown for no areas; "—" by default. */
  readonly emptyText?: ReactNode;
  /** How many of the leading areas are primary (a work item has one, the first). */
  readonly primaryCount?: number;
  /** A line added to one chip's hover, such as the reason it was chosen. */
  readonly describe?: (area: WorkItemFunctionalArea) => string | undefined;
  readonly className?: string;
}

export function FunctionalAreaChips({
  repositories,
  areas,
  compact = false,
  emptyText = '—',
  primaryCount = 0,
  describe,
  className,
}: FunctionalAreaChipsProps) {
  const entries = areas.map((area) => ({ area, resolved: resolveArea(repositories, area) }));
  const resolved = entries.map((entry) => entry.resolved);
  const first = resolved.at(0);

  if (first === undefined) {
    return (
      <span data-slot="functional-area-chips" className={cn('text-muted-foreground', className)}>
        {emptyText}
      </span>
    );
  }

  if (compact) {
    const ids = resolved
      .map((r) => {
        const where = r.repositoryName === null ? r.id : `${r.repositoryName} / ${r.id}`;
        return r.stale ? `${where} (not in the code map)` : where;
      })
      .join(', ');
    return (
      <span
        data-slot="functional-area-chips"
        title={ids}
        className={cn(
          'flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap text-muted-foreground',
          className,
        )}
      >
        <span
          data-stale={first.stale ? 'true' : undefined}
          className={cn('truncate', first.stale && 'text-warning')}
        >
          {first.label}
        </span>
        {resolved.length > 1 ? (
          <span className="text-xs">+{String(resolved.length - 1)}</span>
        ) : null}
      </span>
    );
  }

  const showRepository = spansRepositories(areas);
  return (
    <span
      data-slot="functional-area-chips"
      className={cn('flex flex-wrap items-center gap-1 py-0.5', className)}
    >
      {entries.map(({ area, resolved: entry }, index) => (
        <FunctionalAreaChip
          key={entry.key}
          resolved={entry}
          primary={index < primaryCount}
          showRepository={showRepository}
          note={describe?.(area)}
        />
      ))}
    </span>
  );
}
