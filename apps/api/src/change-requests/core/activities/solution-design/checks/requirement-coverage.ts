// `architect.requirement-coverage` — every requirement is placed (design-levels-adoption 1.3: moved
// behind the check registry from the architect's gate, rule 2, unchanged; req §6, computed, never
// asserted). The universe is the intake's requirements plus whatever the design derived for
// itself; every id in it is either satisfied by a component or explicitly not addressed, never
// both, and every id named is one the universe has. Silence is the failure mode it exists to kill.
//
// Pure.

import type { Check, CheckResult } from '../../../doer-reviewer/check.js';
import { flag, itemsOf } from '../../../doer-reviewer/check.js';
import { unknownRequirementIds } from '../../../structured-contract/prior-outputs.js';

// What it reads of a design: its derived requirements, what each component satisfies and what it
// says it does not address.
export interface CoverageDelivery {
  derivedRequirements: readonly { id: string }[];
  components: readonly { satisfies: readonly string[] }[];
  notAddressed: readonly { id: string }[];
}

// The intake's R-ids; empty when no set was recorded, which the membership half reads as "cannot
// check".
export interface CoverageContext {
  requirementIds: readonly string[];
}

export type CoverageFinding =
  | { rule: 'coverage_gap'; ids: string[] }
  | { rule: 'coverage_double'; ids: string[] }
  | { rule: 'coverage_unknown'; ids: string[]; known: string[] };

export const architectRequirementCoverageCheck: Check<
  CoverageDelivery,
  CoverageContext,
  CoverageFinding
> = {
  id: 'architect.requirement-coverage',
  describe:
    "every requirement (the intake's and the derived) is satisfied by a component or explicitly not addressed, never both, and none is unknown",
  mode: 'blocking',
  completion: { source: 'requirement', proof: 'analysis' },
  run: (delivery, context) => resultOf(delivery, context),
};

function resultOf(payload: CoverageDelivery, ctx: CoverageContext): CheckResult<CoverageFinding> {
  const derived = payload.derivedRequirements.map((requirement) => requirement.id);
  const universe = new Set([...ctx.requirementIds, ...derived]);
  const claimed = new Set(payload.components.flatMap((component) => component.satisfies));
  const finding = coverageFinding(payload, ctx);
  const findings = finding === null ? [] : [finding];
  const flagged = new Map<string, string[]>();
  for (const found of findings) flag(flagged, found.ids, found.rule);
  return {
    checkId: architectRequirementCoverageCheck.id,
    findings,
    items: itemsOf(
      'part',
      [...universe, ...claimed, ...payload.notAddressed.map((entry) => entry.id)],
      flagged,
    ),
  };
}

// The first finding wins: membership presupposes presence.
function coverageFinding(payload: CoverageDelivery, ctx: CoverageContext): CoverageFinding | null {
  const derived = payload.derivedRequirements.map((requirement) => requirement.id);
  const universe = new Set([...ctx.requirementIds, ...derived]);
  const claimed = new Set(payload.components.flatMap((component) => component.satisfies));
  const notAddressed = new Set(payload.notAddressed.map((entry) => entry.id));

  const gap = [...universe].filter((id) => !claimed.has(id) && !notAddressed.has(id));
  if (gap.length > 0) return { rule: 'coverage_gap', ids: gap };

  const both = [...claimed].filter((id) => notAddressed.has(id));
  if (both.length > 0) return { rule: 'coverage_double', ids: both };

  // Membership — and the skip when nothing upstream recorded a requirement
  // set — is the shared rule's (`unknownRequirementIds`). The design's own
  // derived ids are its to register (rule 8), so only what is NOT its own is
  // checked against the intake's set.
  const derivedSet = new Set(derived);
  const outside = unknownRequirementIds(
    [...claimed, ...notAddressed].filter((id) => !derivedSet.has(id)),
    ctx.requirementIds,
  );
  return outside === null ? null : { rule: 'coverage_unknown', ids: outside, known: [...universe] };
}
