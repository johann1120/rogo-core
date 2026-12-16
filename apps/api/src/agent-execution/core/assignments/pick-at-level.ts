// The one precedence rule between assignment rows at ONE scope level
// (five-signal-design-triage Phase 3). Both resolvers — Prisma and the
// in-memory fake — call this, so "which row wins at a level" has a single
// answer:
//
//   1. a row keyed on the assurance level the CR's triage resolved, when one
//      was told;
//   2. else the every-level row (`assuranceLevel: null`);
//   3. a row keyed on some OTHER level never applies.
//
// Scope precedence (change_request → … → global) stays with the callers; this
// only settles the rows that share a level.

import type { ActivityAgent, AssignmentLevel } from '../../../shared/core/domain/types.js';

export function pickAtLevel(
  rowsAtLevel: readonly ActivityAgent[],
  told: AssignmentLevel | undefined,
): ActivityAgent | null {
  if (told !== undefined) {
    const keyed = rowsAtLevel.find((row) => row.assuranceLevel === told);
    if (keyed) return keyed;
  }
  return rowsAtLevel.find((row) => row.assuranceLevel === null) ?? null;
}
