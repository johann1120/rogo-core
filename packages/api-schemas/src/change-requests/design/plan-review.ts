// `submit_plan_review` — the plan reviewer's verdict (design-stage req §13).
//
// Shaped like the design review, and for the same reason: the workflow gate
// reads only approved/rejected, but "what was approved, and what did the plan
// still leave uncovered" has to survive somewhere a person can read later.
//
// The one thing this verdict CANNOT do is claim coverage. Coverage is
// computed from the planning triage's phases and checked by the gate — an
// approval that overlooked an uncovered requirement is exactly the failure
// this activity exists to prevent.

import { z } from 'zod';
import {
  documentConformanceSchema,
  UPSTREAM_CONFORMANCE_DESCRIPTION,
  upstreamConformanceSchema,
} from '../../governance/documents.js';
import { findingObligationIdSchema } from '../../governance/obligations.js';
import { facts, legacyFacts } from '../../shared/common.js';
import {
  AGENT_REVIEW_COMMENT_KINDS,
  closedRowsShape,
  findingTargetShape,
  REVIEW_COMMENT_KINDS,
  reviewerProtocolShape,
  reviewFindingProtocolShape,
} from '../review-protocol.js';

export const planReviewCommentSchema = z.object({
  id: z.string().min(1).max(40),
  // The phase the comment is about, or (absent) the plan as a whole — but a send-back dispute's
  // finding needs an anchor (`obligation-ledger-rule.ts` `findingNeeds`), so a dispute of the
  // whole plan names the first phase it affects.
  phaseId: z
    .string()
    .min(1)
    .max(20)
    .optional()
    .describe(
      'The phase the comment is about (`P2`). A must_fix that disputes an obligation always ' +
        'names one — when the plan as a whole fails that obligation, the first phase the ' +
        'failure affects: a dispute with no phase points nowhere, and the send-back is refused.',
    ),
  // A step of that phase, when the comment is about one step (design-review-convergence 8.2: a
  // plan's anchors are phases and steps).
  stepId: z
    .string()
    .min(1)
    .max(20)
    .optional()
    .describe(
      "A step of the comment's phase (its `id` in the plan, e.g. `S2`), when the comment is " +
        'about that step alone. Needs `phaseId`.',
    ),
  comment: facts({
    // `entry` keeps the 2000 the single string shipped with — caps are never
    // lowered, so a comment stored before the list still parses as one entry.
    entry: 2000,
    describe:
      'What must change and why, one fact per entry — one sentence each. Never one ' +
      'paragraph; never facts joined with semicolons.',
  }),
  kind: z
    .enum(REVIEW_COMMENT_KINDS)
    .default('must_fix')
    .describe(
      'What weight this comment carries — a label on the comment, not the outcome; ' +
        'the verdict is what sends the plan back.\n' +
        'must_fix: the plan fails an obligation on the list, disputed in ' +
        'upstreamConformance. It names that obligation (obligationId) and says in toHold ' +
        'what would make it hold.\n' +
        "question: a person's question to the planner. An agent reviewer's is refused — " +
        'dispute the obligation it fails, or drop it.\n' +
        'suggestion: a concern outside this change (outOfScope: true); it never blocks and ' +
        "goes on the follow-up list. An agent reviewer's in-scope suggestion is refused.\n" +
        "note_down: a defect below this review's level — a detail the developer decides. It " +
        'never blocks and never sends the plan back: it is passed down into the brief of the ' +
        'level below.',
    ),
  // The obligation it is about (design-review-convergence 7.4): a `must_fix` names one disputed.
  obligationId: findingObligationIdSchema(),
  // The review protocol's per-finding fields (design-review-convergence 8.2).
  ...reviewFindingProtocolShape,
  // The one part of the plan it is about (verified-review-cycle 5.2).
  ...findingTargetShape('`P2`, `P2.S1`, `summary`, `claim k1`'),
});

// What an AGENT reviewer may write (obligation-list-review 1.2): no question, and a suggestion only
// for a concern outside this change. Stored reviews and a person's verdict keep every kind.
export const agentPlanReviewCommentSchema = planReviewCommentSchema.extend({
  kind: z
    .enum(AGENT_REVIEW_COMMENT_KINDS)
    .default('must_fix')
    .describe(
      'What this comment is — a label, not the outcome; the verdict sends the plan back.\n' +
        'must_fix: the plan fails an obligation on your list. Name it (obligationId), dispute ' +
        'it in upstreamConformance, and say in toHold what would make it hold. A defect at ' +
        'your level no obligation covers is no comment: dispute the obligation it fails, or ' +
        'drop it; a defect below your level is a note_down.\n' +
        'suggestion: only a concern outside this change, with outOfScope: true — it never ' +
        'blocks and goes on the follow-up list, not to the planner. An in-scope suggestion is ' +
        'refused.\n' +
        'note_down: a defect below your level — a detail the developer decides, not this plan. ' +
        'It names no obligation, never blocks and never sends the plan back: Rogo passes it ' +
        'down into the brief of the level below. A verdict other than approve needs a comment ' +
        'that is not a note_down; revise may instead rely on a prepared mandatory completion condition.',
    ),
});

/**
 * Where a plan review comment points: `P2.S1` for a step, `P2` for a phase, null for the plan as
 * a whole — the same `<phase>.<step>` key the plan's own anchors use (`plan.yaml#P2.S3`).
 */
export function planReviewCommentAnchor(comment: {
  phaseId?: string | undefined;
  stepId?: string | undefined;
}): string | null {
  if (comment.phaseId === undefined) return null;
  return comment.stepId === undefined ? comment.phaseId : `${comment.phaseId}.${comment.stepId}`;
}

// The verdict set widens with the level (review-levels Phase 5), and the
// GATE — which is told the level — is what refuses one the level has not
// earned. Keeping them in one enum means a stored payload from any level
// still parses, which a per-level schema could not promise.
//
//   L1  approve · revise
//   L2  + defer  — Stage-Gate's "recycle": the plan is fine, now is not the
//                  time. Not `revise`, which says the plan is wrong.
//   L3  + hold   — cannot be judged yet; something outside the plan is open.
//       + kill   — this should not be built. The only tier that can say it.
export const PLAN_REVIEW_VERDICTS = ['approve', 'revise', 'defer', 'hold', 'kill'] as const;
export const planReviewVerdictSchema = z
  .enum(PLAN_REVIEW_VERDICTS)
  .describe(
    'The outcome for this plan. Only approve lets the work start; every other value ' +
      'sends the plan back. It needs at least one comment (not a note_down) or, for revise, ' +
      'a prepared mandatory completion condition.\n' +
      'approve: the slicing is buildable as written. Any requirement the plan does ' +
      'not cover must be named in acceptedOutOfScope with your reason — you own that ' +
      'call; an approval that steps around a computed gap is refused.\n' +
      'revise: approval is blocked by a planning defect or a prepared mandatory completion condition. This is the verdict for a ' +
      'plan that can be fixed by planning it differently, and the only one that does ' +
      'not owe an out-of-scope accounting, because the plan is going back anyway.\n' +
      'defer: the plan is sound, but now is not the time — it waits on something ' +
      'outside it. Not revise: nothing about the plan is wrong.\n' +
      'hold: it cannot be judged yet, because something outside the plan is still ' +
      'open. Say what would settle it.\n' +
      'kill: this should not be built at all. The heaviest thing a review can say — ' +
      "it ends the change request's plan, not just this revision.\n" +
      'Verdicts are earned by review level: approve and revise are always available, ' +
      'defer from level 2, hold and kill from level 3. A verdict above the level this ' +
      'review is running at is refused — if the plan genuinely needs one, say so in a ' +
      'comment and let the escalation come from the gate.',
  );
export type PlanReviewVerdict = z.infer<typeof planReviewVerdictSchema>;

// The lowest level at which each verdict may be used. Read by the gate; the
// schema stays permissive so any level's stored payload parses.
export const PLAN_REVIEW_VERDICT_MIN_LEVEL: Readonly<Record<PlanReviewVerdict, 1 | 2 | 3>> = {
  approve: 1,
  revise: 1,
  defer: 2,
  hold: 3,
  kill: 3,
};

// Only an approval approves. Everything else sends the plan back, defers it,
// holds it or ends it — all of which are `rejected` to the gate interpreter.
export function planReviewDecision(verdict: PlanReviewVerdict): 'approved' | 'rejected' {
  return verdict === 'approve' ? 'approved' : 'rejected';
}

export const submitPlanReviewSchema = z.object({
  verdict: planReviewVerdictSchema,
  comments: z.array(planReviewCommentSchema).default([]),
  // Requirement ids the reviewer accepts as deliberately out of this plan's
  // scope, each with the reason they accepted. This is the ONLY way an
  // uncovered requirement gets past the gate — a reviewer has to name it
  // and own the call, rather than approving around a computed gap.
  acceptedOutOfScope: z
    .array(
      z.object({
        id: z.string().regex(/^[RD]\d+$/),
        // Raised from 300 on the evidence — `acceptedOutOfScope.N.reason`
        // overran it (contract-submit-retry-loops Phase 2).
        reason: z.string().min(1).max(600),
      }),
    )
    .default([])
    .describe(
      'Requirement ids (R-ids and D-ids) the plan does not cover and you accept as ' +
        'deliberately out of scope, each with the reason you accepted it. This is ' +
        'the only way an uncovered requirement gets past the gate on any verdict ' +
        'other than revise, and it puts the call in your name rather than leaving ' +
        'the gap unremarked.',
    ),
  // The reviewer's own rows on its delivered documents (doc-catalog Phase 5). No longer owed
  // since the obligation ledger (design-review-convergence 7.2): a reviewer attests its
  // producers' lists instead. Kept, with its default, so stored payloads still parse.
  documentConformance: z.array(documentConformanceSchema).default([]),
  // The reviewer's attestation of the producers' lists, one row per obligation (7.4).
  upstreamConformance: z
    .array(upstreamConformanceSchema)
    .default([])
    .describe(UPSTREAM_CONFORMANCE_DESCRIPTION),
  // The review protocol (8.2): closes, questions, coverage. Optional, so stored verdicts parse.
  ...reviewerProtocolShape,
  // A round-2-or-later answer to each finding of the reviewer's last verdict
  // (verified-review-cycle 5.5). Optional; the protocol rule says when it is owed.
  ...closedRowsShape,
});
// Send-back reasons include prepared mandatory completion conditions. The gate owns
// that contextual rule; the payload never needs an invented comment for a system fact.
export type SubmitPlanReviewInput = z.infer<typeof submitPlanReviewSchema>;

// An agent reviewer's verdict: `submitPlanReviewSchema` with `agentPlanReviewCommentSchema`
// comments, every refinement kept. What the contract's submit tool parses; never a reader's.
export const agentSubmitPlanReviewSchema = submitPlanReviewSchema.safeExtend({
  comments: z.array(agentPlanReviewCommentSchema).default([]),
});

// Stored `comments[]` written before `comment` became a list: each comment's
// string upgraded to a one-entry list, everything else untouched.
function withListComments(raw: unknown): unknown {
  if (raw === null || typeof raw !== 'object' || !('comments' in raw)) return raw;
  const { comments } = raw;
  if (!Array.isArray(comments)) return raw;
  return {
    ...raw,
    comments: comments.map((entry: unknown) =>
      entry !== null && typeof entry === 'object' && 'comment' in entry
        ? { ...entry, comment: legacyFacts(entry.comment) }
        : entry,
    ),
  };
}

// A plan review as STORED: one written before `comment` became a list still
// parses. Readers of records use this; the submit tool keeps the strict schema.
export const storedPlanReviewSchema = z.preprocess(withListComments, submitPlanReviewSchema);
