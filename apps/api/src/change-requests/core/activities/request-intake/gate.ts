// The request-intake contract's gate context and PURE, synchronous submit
// gate (architecture-review Phase 12). The rules are the assessment's own
// eight (core/intake/assessment/gate.ts) — this file only binds them to the
// contract shape:
//   - `draft` is the session's live draft (asked questions, recorded
//     decisions, the previous submission for the stable-ID rule), bound by
//     `bindDraft` for a live session or hydrated from the record for a
//     finalize/null host;
//   - `listing` is the worktree's typed listing the host took before the
//     run (`snapshotWorktree`), so the gate itself does no I/O;
//   - `factSheet` rides here for the renderers (facts.md), computed once.

import type { Listing } from '../../../../shared/core/domain/citation/index.js';
import type { AssessmentFactSheet } from '../../intake/assessment/facts.js';
import { submitGateFindings, submitGateReason } from '../../intake/assessment/gate.js';
import type { AssessmentSessionState } from '../../intake/assessment/state.js';
import type { GateFinding } from '../../structured-contract/gate-findings.js';

import type { SubmitAssessmentInput } from './schema.js';

export interface RequestIntakeGateContext {
  knownAreaIds?: string[];
  // Null: the listing could not be taken. Absent: no worktree, the citation
  // rule is skipped.
  listing?: Listing | null;
  // Null when the CR could not be resolved (a hermetic conformance run): the
  // facts document then says so instead of inventing numbers.
  factSheet: AssessmentFactSheet | null;
  draft: AssessmentSessionState;
}

export function requestIntakeGateReason(
  payload: SubmitAssessmentInput,
  ctx: RequestIntakeGateContext,
): string | null {
  return submitGateReason({
    payload,
    state: ctx.draft,
    knownAreaIds: ctx.knownAreaIds,
    listing: ctx.listing,
  });
}

// The same judgement, typed: the failing rule's name as its code
// (design-review-convergence 1.1).
export function requestIntakeGateFindings(
  payload: SubmitAssessmentInput,
  ctx: RequestIntakeGateContext,
): GateFinding[] {
  return submitGateFindings({
    payload,
    state: ctx.draft,
    knownAreaIds: ctx.knownAreaIds,
    listing: ctx.listing,
  });
}
