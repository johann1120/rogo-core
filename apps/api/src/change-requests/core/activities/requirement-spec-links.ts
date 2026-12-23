// The requirement → spec links the central check holds the work to (design-levels-adoption 7.2,
// `structured-contract/checks/requirement-specs.ts`), read from what the change request recorded —
// told, never sniffed. Each reader is a verification source's own (plan-review-on-the-shared-doer-
// reviewer-base 5.1): its level's doer adapter declares it (`verificationOf`,
// `review-protocol/adapter.ts`), and which source a delivery is held to is chosen by the
// declarations (`requirement-specs-facts.ts`), never here:
//
//   - the detailed design's `verification` (`verificationLinksOf`): per requirement id (R-ids and
//     D-ids), the spec files that will show it (`specs`) and the tests in them, by title (`cases`);
//   - where no detailed design ran (a depth that skips it, design-levels-adoption 9.3), the plan
//     steps' `verifies` (`planLinksOf`) — the requirement ids a step's specs show — beside the step's
//     specs: its `verifiedBy.specs` and the spec files among its `files` (by the default spec
//     patterns; the reader is pure). A plan that names any `verifies` is a plan written to carry
//     them, so a requirement one of its phases satisfies that no step verifies is a link with no
//     spec — what the check reports as unnamed. A current planner told the detailed design was
//     skipped owes these links even when every step omits them; an older plan that names none links
//     nothing.
//
// Read loosely: an entry without a requirement id names nothing, a spec that is not a string is
// dropped, and each spec is named once per requirement, its path normalised as a verification
// manifest names it (`specManifestPath`). A plan step's `verifies` is read whether the stored plan
// carries it on the step or under `verifiedBy`, so the reader holds before and after 9.3 lands it;
// the plan is the planner's stored payload or the plan file, which carry its phases alike.
//
// Pure: the payloads are data.

import type { PlanFile } from '@rogo/api-schemas';
import { isRecord, normalizeRepoPath } from '@rogo/api-schemas/primitives';

import { specManifestPath } from '../../../shared/core/domain/spec-path.js';
import { DEFAULT_SPEC_PATTERNS, isSpecPath } from '../../../shared/core/domain/spec-patterns.js';
import type { RequirementSpecLink } from '../structured-contract/checks/requirement-specs.js';

/** Every link a delivered detailed design's `verification` names, in its order. */
export function verificationLinksOf(designPayload: unknown): RequirementSpecLink[] {
  if (!isRecord(designPayload)) return [];
  const verification: unknown = designPayload['verification'];
  if (!Array.isArray(verification)) return [];
  const links = new Links();
  for (const entry of verification) {
    if (!isRecord(entry)) continue;
    const requirementId = entry['requirementId'];
    if (typeof requirementId !== 'string' || requirementId.trim() === '') continue;
    links.add(requirementId, entry['specs'], entry['cases']);
  }
  return links.list();
}

/**
 * Every link the plan's steps carry through `verifies`, in plan order, then — when links are
 * required or any step names one — every requirement a phase satisfies that no step verifies,
 * with no spec. The default keeps a legacy plan with no links unchanged.
 */
export function planLinksOf(plan: unknown, planLinksRequired = false): RequirementSpecLink[] {
  const links = new Links();
  const phases = recordsOf(isRecord(plan) ? plan['phases'] : undefined);
  for (const step of phases.flatMap((phase) => recordsOf(phase['steps']))) {
    addStepLinks(links, step);
  }
  if (links.size() === 0 && !planLinksRequired) return [];
  for (const phase of phases) {
    for (const requirementId of stringsOf(phase['satisfies'])) links.add(requirementId, []);
  }
  return links.list();
}

/**
 * Whether the planner was told the detailed design was skipped (its told parameters as stored):
 * the plan it delivered then owes its links even when every step omits them.
 */
export function toldDetailedDesignSkipped(told: unknown): boolean {
  return isRecord(told) && told['detailedDesign'] === 'skipped';
}

// One step's links: each requirement it `verifies` (on the step or under `verifiedBy`) to its specs —
// its `verifiedBy.specs` and the spec files among its own files.
function addStepLinks(links: Links, step: Readonly<Record<string, unknown>>): void {
  const verifiedBy: unknown = step['verifiedBy'];
  const specs = [
    ...stringsOf(isRecord(verifiedBy) ? verifiedBy['specs'] : undefined),
    ...stringsOf(step['files']).filter((path) => isSpecPath(specPath(path), DEFAULT_SPEC_PATTERNS)),
  ];
  const verifies = [
    ...stringsOf(step['verifies']),
    ...stringsOf(isRecord(verifiedBy) ? verifiedBy['verifies'] : undefined),
  ];
  for (const requirementId of verifies) links.add(requirementId, specs);
}

function recordsOf(value: unknown): Readonly<Record<string, unknown>>[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is Record<string, unknown> => isRecord(entry))
    : [];
}

/** The spec files every phase's plan steps list in `verifiedBy.specs`, normalised. */
export function plannedManifestSpecs(plan: Pick<PlanFile, 'phases'> | null): string[] {
  return (plan?.phases ?? []).flatMap((phase) =>
    phase.steps.flatMap((step) => (step.verifiedBy?.specs ?? []).map((spec) => specPath(spec))),
  );
}

/** A spec path as a manifest and the check name it: normalised, `./` dropped. */
export function specPath(spec: string): string {
  return normalizeRepoPath(spec) ?? specManifestPath(spec);
}

// The links by requirement, each spec once, in first-seen order.
class Links {
  private readonly byId = new Map<string, { specs: string[]; cases: string[] }>();

  add(requirementId: string, specs: unknown, cases?: unknown): void {
    const id = requirementId.trim();
    const link = this.byId.get(id) ?? { specs: [], cases: [] };
    for (const spec of stringsOf(specs)) {
      const path = specPath(spec);
      if (path !== '' && !link.specs.includes(path)) link.specs.push(path);
    }
    for (const title of stringsOf(cases)) {
      const named = title.trim();
      if (!link.cases.includes(named)) link.cases.push(named);
    }
    this.byId.set(id, link);
  }

  size(): number {
    return this.byId.size;
  }

  list(): RequirementSpecLink[] {
    return [...this.byId].map(([requirementId, link]) => ({
      requirementId,
      specs: link.specs,
      ...(link.cases.length > 0 && { cases: link.cases }),
    }));
  }
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
    : [];
}
