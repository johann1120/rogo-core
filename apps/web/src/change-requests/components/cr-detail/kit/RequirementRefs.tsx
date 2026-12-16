'use client';

// A run of requirement ids as chips — `satisfies: R1, R3`, the uncovered
// list, a verification row's target. `RequirementChip` is the ONE
// clickable-requirement component in the app and already falls back to inert
// mono text when there is no snapshot to resolve against, so this only lays
// the chips out; it never prints an id as prose. Renders nothing for no ids.

import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';

import { RequirementChip } from './RequirementChip';

export function RequirementRefs({
  ids,
  snapshot,
  className,
}: {
  readonly ids: readonly string[];
  readonly snapshot?: CrSnapshot | undefined;
  readonly className?: string;
}) {
  if (ids.length === 0) return null;
  return (
    <span
      className={['inline-flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5', className]
        .filter((c) => c !== undefined)
        .join(' ')}
      data-testid="requirement-refs"
    >
      {ids.map((id, i) => (
        <RequirementChip key={`${String(i)}-${id}`} id={id} snapshot={snapshot} />
      ))}
    </span>
  );
}
