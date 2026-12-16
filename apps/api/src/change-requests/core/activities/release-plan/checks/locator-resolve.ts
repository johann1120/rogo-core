// `planner.locator-resolve` — every path a plan names is a repository path, and every one it
// declares `existing` is there (design-levels-adoption 1.3: moved behind the check registry from
// the planner's gate, rule R8, unchanged). `new` is the escape hatch and is never looked up, which
// is why the status is declared rather than inferred: the planner states its claim about the repo
// and the check holds it to that claim — through the citation reader (`lookup`), so `./src/a.ts`,
// `src\a.ts` and `src//a.ts` are the file `src/a.ts`.
//
// The first phase with a bad path wins, as the rule always read. Pure: a listing that could not be
// taken refuses nothing — "we failed to look" is not evidence a path is invented.

import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import type { Listing } from '../../../../../shared/core/domain/citation/index.js';
import { lookup, structuredLocator } from '../../../../../shared/core/domain/citation/index.js';
import type { Check, CheckResult } from '../../../doer-reviewer/check.js';
import { flag, itemsOf } from '../../../doer-reviewer/check.js';
import type { SubmitReleasePlanInput } from '../schema.js';

export type PlanLocatorDelivery = Pick<SubmitReleasePlanInput, 'phases'>;

export interface PlanLocatorContext {
  listing: Listing | null;
}

export type PlanLocatorFinding =
  | { rule: 'path_not_repo_relative'; phaseId: string; paths: string[] }
  | { rule: 'file_missing'; phaseId: string; paths: string[] };

export const plannerLocatorResolveCheck: Check<
  PlanLocatorDelivery,
  PlanLocatorContext,
  PlanLocatorFinding
> = {
  id: 'planner.locator-resolve',
  describe:
    'every path a phase names is inside the repository, and every one declared existing is there',
  mode: 'blocking',
  run: (delivery, context) => resultOf(delivery, context),
};

function resultOf(
  payload: PlanLocatorDelivery,
  ctx: PlanLocatorContext,
): CheckResult<PlanLocatorFinding> {
  const finding = fileFinding(payload, ctx);
  const findings = finding === null ? [] : [finding];
  const flagged = new Map<string, string[]>();
  for (const found of findings) flag(flagged, found.paths, found.rule);
  return {
    checkId: plannerLocatorResolveCheck.id,
    findings,
    items: itemsOf(
      'part',
      payload.phases.flatMap((phase) => phase.files.map((file) => file.path)),
      flagged,
    ),
  };
}

function fileFinding(
  payload: PlanLocatorDelivery,
  ctx: PlanLocatorContext,
): PlanLocatorFinding | null {
  for (const phase of payload.phases) {
    const paths = phase.files.map((f) => f.path);
    const outside = paths.filter((p) => normalizeRepoPath(p) === null);
    if (outside.length > 0) {
      return { rule: 'path_not_repo_relative', phaseId: phase.id, paths: [...new Set(outside)] };
    }
    const missing = phase.files
      .filter((f) => f.status === 'existing')
      .map((f) => f.path)
      .filter((p) => !isThere(p, ctx.listing));
    if (missing.length > 0) {
      return { rule: 'file_missing', phaseId: phase.id, paths: [...new Set(missing)] };
    }
  }
  return null;
}

// Whether the listing says `path` is there; true when it cannot tell (no listing, a skipped folder).
function isThere(path: string, listing: Listing | null): boolean {
  return lookup(structuredLocator({ path }), { listing }, { need: 'path' }).found !== false;
}
