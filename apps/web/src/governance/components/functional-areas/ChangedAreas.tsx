'use client';

// What a work item's change requests changed, per functional area
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 5c, R26): the
// pane's "Changed so far" line under the areas the person picked. Each chip is
// an area with its file count; one no change request declared is marked "not
// declared" — a fact, not a finding (the scope verdict never blocks). An
// Initiative's is the union over its Epics.
//
// The names come from the catalog the caller passes, as for every area chip.

import type { InFlightWorkItemAreas, RepositoryFunctionalAreas } from '@rogo/api-schemas';
import { countOf } from '@rogo/api-schemas/primitives';

import { cn } from '@/shared/lib/utils';

import { resolveArea, spansRepositories } from './areaTree';

const NOT_DECLARED = 'Changed, but no change request declared it';

export interface ChangedAreasProps {
  readonly repositories: readonly RepositoryFunctionalAreas[];
  /** Null while it is being read, or when it could not be. */
  readonly changed: InFlightWorkItemAreas['changed'] | null;
  readonly className?: string;
}

export function ChangedAreas({ repositories, changed, className }: ChangedAreasProps) {
  if (changed === null) return null;
  if (changed.length === 0) {
    return (
      <span className={cn('text-[13px] text-muted-foreground', className)}>
        Nothing committed yet
      </span>
    );
  }
  const multi = spansRepositories(
    changed.map((c) => ({ repositoryId: c.repositoryId, functionalAreaId: c.areaId })),
  );
  return (
    <span className={cn('flex flex-wrap items-center gap-1', className)}>
      {changed.map((change) => {
        const resolved = resolveArea(repositories, {
          repositoryId: change.repositoryId,
          functionalAreaId: change.areaId,
        });
        return (
          <span
            key={resolved.key}
            data-slot="changed-area"
            data-undeclared={change.undeclared ? 'true' : undefined}
            title={change.undeclared ? `${resolved.title}\n${NOT_DECLARED}` : resolved.title}
            className={cn(
              'inline-flex h-6 max-w-full min-w-0 items-center gap-1 whitespace-nowrap rounded-sm px-2 text-xs font-medium',
              change.undeclared ? 'bg-warning/10 text-warning' : 'bg-muted',
            )}
          >
            {multi && resolved.repositoryName !== null ? (
              <span className="font-normal text-muted-foreground">{resolved.repositoryName} /</span>
            ) : null}
            <span className="min-w-0 truncate">{resolved.label}</span>
            <span className="font-normal opacity-80">{countOf(change.files, 'file')}</span>
            {change.undeclared ? <span className="font-normal">not declared</span> : null}
          </span>
        );
      })}
    </span>
  );
}
