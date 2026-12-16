// Reading a change request's functional-area classification off the CR row.
//
// There are two area keys in `metadata` and they are NOT interchangeable
// (`apps/api/src/change-requests/core/domain/cr-areas.ts` is the authority):
//
//   metadata.areas           the CR's functional area list (its projection,
//                            15-functional-domain-gates); for a CR from
//                            before it, the ANALYST's classification — one or more
//                            `primary` plus any `touched`, gate-checked
//                            against the repository's compiled code map, and
//                            what every downstream step actually runs on.
//   metadata.requestedAreas  what the OWNER guessed at create time. A hint to
//                            the analyst, nothing more.
//
// Every surface reads `areas`. A CR that has not run intake has no
// classification, and the honest rendering of that is an empty list — never a
// fall back to the guess.

import type { AreaAssignment } from '@/governance/components/areas/AreaTags';

interface WithMetadata {
  readonly metadata?: Record<string, unknown> | undefined;
}

/** The analyst's classification, defensively parsed. `[]` when absent. */
export function classifiedAreasOf(cr: WithMetadata): AreaAssignment[] {
  const raw = cr.metadata?.['areas'];
  if (!Array.isArray(raw)) return [];
  const out: AreaAssignment[] = [];
  for (const entry of raw as unknown[]) {
    if (entry === null || typeof entry !== 'object') continue;
    const { area, role, reason, status } = entry as Record<string, unknown>;
    if (typeof area !== 'string' || area === '') continue;
    if (role !== 'primary' && role !== 'touched') continue;
    out.push({
      area,
      role,
      reason: typeof reason === 'string' ? reason : '',
      ...((status === 'existing' || status === 'new' || status === 'amend') && { status }),
    });
  }
  return out;
}

/** Who last corrected the classification by hand, or `null` if nobody has. */
export function areasEditedBy(cr: WithMetadata): string | null {
  const who = cr.metadata?.['areasEditedBy'];
  return typeof who === 'string' && who !== '' ? who : null;
}
