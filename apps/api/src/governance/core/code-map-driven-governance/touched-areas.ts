// What a set of changed files actually touched, and what that earns
// (review-levels Phase 2).
//
// The developer's own output is the only place the changed-file set exists
// before the code review runs, so this is where `touchedAreas` and the level
// bump it implies are derived. Pure: an already-compiled index in, an answer
// out — the compile itself happens in the adapter that has the worktree.
//
// UNCLAIMED is a first-class answer, not an absence. A file no area covers
// is the plan's "everything unlabelled lands on L2", and saying so out loud
// is what stops an unmapped repo from silently earning the L1 discount.

import type { CompiledAreaIndex } from '@rogo/api-schemas';

import type { AssuranceLevel } from '../../../change-requests/core/domain/assurance-level.js';

import { UNCLAIMED } from './containment.js';
import { resolveLabels } from './labels.js';

export interface TouchedAreas {
  // Declared area ids — every id of every changed file — sorted, plus the
  // literal `unclaimed` when any changed file belongs to no area. Sorted so the hoisted value is deterministic —
  // it rides in a durable step result the workflow replays against.
  areas: string[];
  // The level the touched code alone demands. `null` when it demands nothing
  // in particular, so a caller raises by `max` rather than assigning.
  level: AssuranceLevel | null;
}

export function touchedAreasOf(
  index: CompiledAreaIndex,
  filePaths: readonly string[],
): TouchedAreas {
  const areas = new Set<string>();
  let full = false;
  for (const filePath of filePaths) {
    const labels = resolveLabels(index, filePath);
    // Every functional area the file belongs to — a folder may carry several
    // (functional-area-hierarchy 2.2). Unclaimed by the map's own rule: in the
    // central format that includes a file only the root's policy governs.
    if (labels.unclaimed) areas.add(UNCLAIMED);
    else for (const id of labels.areas) areas.add(id);
    // "A touched area declares `rigor: full`" — the one escalation the code
    // map itself can trigger.
    if (labels.rigor === 'full') full = true;
  }
  return {
    areas: [...areas].toSorted((a, b) => a.localeCompare(b)),
    level: full ? 3 : null,
  };
}
