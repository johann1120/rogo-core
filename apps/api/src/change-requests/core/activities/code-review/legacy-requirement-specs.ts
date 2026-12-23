// Code review's re-run of `code.requirement-specs` for a LEGACY developer record — the one place it
// survives (plan-review-on-the-shared-doer-reviewer-base 4.1). A developer delivery recorded since
// Phase 4 saves the check's full result, which code review reads and never runs again
// (`contract.ts`, `savedRequirementSpecsOf`). A record delivered before it saved no result for the
// check, or one without its findings (`unsavedCheckReasonOf`, the reader's legacy rule), so for it
// code review keeps what it did before: the check on the tree under review, with the facts read as
// they were — the named specs only, never a design's named tests, which that record's submit was
// not held to. That keeps an in-flight change request from being sent back for a record the old code
// wrote.
//
// It serves records delivered before Phase 4 only, and goes when they have drained — nothing new
// may call it.

import { checkOf } from '../../levels/checks.js';
import { REQUIREMENT_SPECS_CHECK_ID } from '../../structured-contract/checks/requirement-specs.js';
import type { GateContextInput } from '../../structured-contract/index.js';
import { developerLevel } from '../developer/level.js';
import { requirementSpecFactsFor } from '../requirement-specs-facts.js';
import type { CodeReviewGateContext } from './gate.js';

/**
 * The check on the tree under review (`pathExists`), as code review ran it before Phase 4: the
 * verification source the developer's delivery is held to — the detailed design's `verification`
 * when one ran, else the plan steps' `verifies` (5.1, by the declarations), each read from the
 * outputs the review was handed where it holds them. Null when nothing can be told (no snapshot, no
 * plan phase, no link source).
 */
export async function legacyRequirementSpecsOf(
  input: GateContextInput,
  pathExists: ((relPath: string) => boolean) | null,
): Promise<CodeReviewGateContext['requirementSpecs']> {
  if (pathExists === null) return null;
  const facts = await requirementSpecFactsFor({
    levelId: developerLevel.id,
    changeRequestId: input.changeRequestId,
    worktreePath: input.worktreePath,
    crDocsDir: input.crDocsDir,
    planPhaseId: input.planPhaseId,
    handed: input.priorOutputs,
    ...(input.upstream !== undefined && { upstream: input.upstream }),
  });
  if (facts.delivery === null) return null;
  const asRecorded = {
    ...facts.delivery,
    links: facts.delivery.links.map(({ requirementId, specs }) => ({ requirementId, specs })),
  };
  const result = checkOf(REQUIREMENT_SPECS_CHECK_ID).run(asRecorded, {
    lastPhase: facts.lastPhase,
    pathExists,
    manifest: facts.manifest,
  });
  return result;
}
