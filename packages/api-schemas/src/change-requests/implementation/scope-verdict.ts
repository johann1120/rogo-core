// The phase_committer scope verdict (code-map plan Phase 7; requirements
// R5.5–R5.6) — shared shape between the API (which computes it in
// `core/governance/code-map-driven-governance/containment.ts` and parses it back out of
// `outputData` in `output-parsers.ts`) and the web (`ScopePanel`, which used
// to hand-duplicate this schema). `unavailable` is the arm `commit.ts` adds
// when the phase diff could not even be read — `checkContainment` itself
// never returns it, only the commit handler's wrapper does.

import { z } from 'zod';

export const containedFileSchema = z.object({
  path: z.string(),
  status: z.enum(['in-scope', 'out-of-scope']),
  // The first of `areas`, or `unclaimed`.
  area: z.string(),
  // Every functional area the file belongs to (a folder may carry several,
  // functional-area-hierarchy 2.2); empty when unclaimed. Absent on a verdict
  // recorded before it existed — read `area` there.
  areas: z.array(z.string()).optional(),
});
export type ContainedFile = z.infer<typeof containedFileSchema>;

export const scopeVerdictSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('unclassified'),
    reason: z.string(),
    changedFiles: z.number(),
  }),
  z.object({
    kind: z.literal('checked'),
    expectedAreas: z.array(z.string()),
    files: z.array(containedFileSchema),
    inScope: z.number(),
    outOfScope: z.number(),
    unexpectedAreas: z.array(z.string()),
  }),
  z.object({
    kind: z.literal('unavailable'),
    reason: z.string(),
  }),
]);
export type ScopeVerdictWire = z.infer<typeof scopeVerdictSchema>;

// The CR functional area list judged against what the change wrote
// (_plans/mvp-rework/15-functional-domain-gates.md): computed by the phase commit over the whole
// CR's diff and the map compiled from the worktree. `phase` findings fail the commit (fail closed);
// `beforePr` findings are read by the `cr_reviewer` merge gate, which refuses an approval while
// the last commit's check carries any. `unavailable`: the check could not be computed — the
// commit failed on it rather than pass blind.
export const FUNCTIONAL_AREA_CHECK_RULES = [
  'planned_functional_area_missing',
  'map_lint_new_findings',
  'map_amend_lowers_floor',
  'functional_area_off_list',
  'new_functional_area_not_created',
  'functional_area_listed_unused',
] as const;

export const functionalAreaCheckFindingSchema = z.object({
  rule: z.enum(FUNCTIONAL_AREA_CHECK_RULES),
  message: z.string(),
  items: z.array(z.string()),
});
export type FunctionalAreaCheckFinding = z.infer<typeof functionalAreaCheckFindingSchema>;

export const functionalAreaCheckSchema = z.object({
  phase: z.array(functionalAreaCheckFindingSchema),
  beforePr: z.array(functionalAreaCheckFindingSchema),
  // New lint warnings: recorded, never refused (a definition is coverless between phases).
  lintWarnings: z.array(z.string()).default([]),
});
export type FunctionalAreaCheck = z.infer<typeof functionalAreaCheckSchema>;
