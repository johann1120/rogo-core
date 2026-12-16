// The release plan's review-protocol adapter (design-review-convergence 8.2): the plan states its
// decisions in the protocol's own fields. What changed between
// two plans is named by its parts (`parts.ts`): a phase by its id, a step as `<phase>.<step>` —
// the plan's anchors — its own `summary` and `deviations`, and a claim by id (`claim k3`); the
// parts a revise edits. Its claims (verified-review-cycle 11.2) are what the repository has today
// that the plan relies on, read by the framework through `claimsOf` — checked at the submit gate,
// verified, shown to every plan reviewer — exactly as the detailed design's.

import { sectionSlug } from '@rogo/api-schemas/primitives';
import type { Locator } from '../../../../shared/core/domain/citation/index.js';
import {
  CLAIMS_SECTION,
  isClaimLocator,
  matchName,
  parseLocator,
} from '../../../../shared/core/domain/citation/index.js';
import type { DoerProtocolAdapter } from '../../review-protocol/adapter.js';
import { changedKeys, decisionsIn, namedBy } from '../../review-protocol/adapter.js';
import { planLinksOf, toldDetailedDesignSkipped } from '../requirement-spec-links.js';

import type { ReleasePlanGateContext } from './gate.js';
import {
  applyPlanEdits,
  phasesWithoutSteps,
  planClaimsOf,
  planFieldsOf,
  planPartsOf,
  planPartValue,
  planStepsOf,
} from './parts.js';
import { CURRENT_BEHAVIOUR_DOC } from './renderers.js';
import type { SubmitReleasePlanInput } from './schema.js';

export const releasePlanProtocol: DoerProtocolAdapter<
  SubmitReleasePlanInput,
  ReleasePlanGateContext
> = {
  side: 'doer',
  anchorKinds: ['phase', 'step'],
  contextOf: (ctx) => ctx.reviewProtocol,
  decisionsOf: decisionsIn,
  whatChanged: (prev, next) => [
    ...changedKeys(phasesWithoutSteps(prev), phasesWithoutSteps(next), (phase) => phase.id),
    ...changedKeys(planStepsOf(prev), planStepsOf(next), (entry) => entry.key),
    // The plan's own fields (obligation-list-review-and-scoped-revision 3.2): a revise that
    // changes them changes a part like any other.
    ...changedKeys(planFieldsOf(prev), planFieldsOf(next), (entry) => entry.field),
    // Its claims, each by `claim <id>` (verified-review-cycle 11.2).
    ...changedKeys(planClaimsOf(prev), planClaimsOf(next), (entry) => entry.key),
  ],
  partsAt: planPartsAt,
  // A revise edits these parts (obligation-list-review-and-scoped-revision 3.2, `parts.ts`).
  partsOf: planPartsOf,
  apply: applyPlanEdits,
  partValue: planPartValue,
  // What the repository has today that the plan relies on (verified-review-cycle 11.2); a plan
  // stored before claims states none.
  claimsOf: (payload) => payload.claims ?? [],
  // A fallback verification source (plan-review-on-the-shared-doer-reviewer-base 5.1, design-levels-
  // adoption 9.3): its steps' `verifies` beside their specs, read only where no detailed design ran —
  // and then the only requirement → spec link. A plan told the detailed design was skipped owes the
  // links even where every step omits them.
  verificationOf: (payload, told) => planLinksOf(payload, toldDetailedDesignSkipped(told)),
  verificationNames: "the plan's steps name",
  verificationFallback: true,
};

// A plan anchor is a part (`plan-review/gate.ts`): a phase id names the phase and its steps, a
// `<phase>.<step>` names the step. Read as the citation reader reads it (`parseLocator`, D1): the
// `#` section (`<plan file>#P1.S5`, `plan.md#P2`, `#P2`); else a path with no `/` is the id itself
// (`P2`, `P1.S5`); else the name after a dash. The id matches a phase id or a step key by the
// reader's one rule (`matchName`: `sectionSlug`, so `p1.s5` is `P1.S5`); a bare step id (`S5`) is
// no part — it is ambiguous across phases. Two parts with the id's slug are both named: a bound
// that holds either. A claim anchor (`claim:k3`, verified-review-cycle 1.4) names that claim's
// part, `claim k3` — stated yet or not; one naming another producer's claim
// (`claim:detailed_design/k3`) names none of the plan's parts. The claims' own document
// (`planning/current-behaviour.md#Current behaviour`) names every claim.
function planPartsAt(anchor: string, plan: SubmitReleasePlanInput): string[] {
  const cited = parseLocator(anchor);
  if (isClaimLocator(cited)) {
    const { id, producer } = cited.claim;
    return producer === undefined || producer === ACTIVITY ? [`claim ${id}`] : [];
  }
  if (namesCurrentBehaviour(cited)) return ['claim *'];
  const id = planIdOf(cited);
  if (id === undefined) return [];
  const phases = new Set(plan.phases.map((phase) => phase.id));
  const keys = [...phases, ...planStepsOf(plan).map((entry) => entry.key)];
  return namedBy(matchName(id, keys)).flatMap((key) =>
    phases.has(key) ? [key, `${key}.*`] : [key],
  );
}

// The plan id a locator names: its section, else its path when that has no `/` (a bare `P2`, a
// `P1.S5`), else its name.
function planIdOf(locator: Locator): string | undefined {
  if (locator.section !== undefined) return locator.section;
  if (locator.path !== null && !locator.path.includes('/')) return locator.path;
  return locator.name;
}

// Whether a locator names the claims' own document or its one section: the document by its path
// (`…/planning/current-behaviour.md`, with or without the section), or the section alone
// (`#Current behaviour`).
function namesCurrentBehaviour(locator: Locator): boolean {
  const onDoc =
    locator.path !== null &&
    (locator.path === CURRENT_BEHAVIOUR_DOC || locator.path.endsWith(`/${CURRENT_BEHAVIOUR_DOC}`));
  if (onDoc) return true;
  return (
    locator.path === null &&
    locator.section !== undefined &&
    sectionSlug(locator.section) === sectionSlug(CLAIMS_SECTION)
  );
}

// Its activity type: the producer a claim of its own may be cited with.
const ACTIVITY = 'release_planner';
