// The design-review verdict (design-stage req §§18–23).
//
// One shape, three producers: a human reviewing in the web surface, the
// headless `design_review_l1` agent, and the hermetic Null path. The workflow
// gate itself never sees this — it needs only `approved`/`rejected` — so the
// structured verdict travels BESIDE that channel, on the review record, where
// "what exactly did I approve, and on what conditions" stays answerable long
// after the string summary has been read and forgotten.

import { z } from 'zod';
import {
  documentConformanceSchema,
  UPSTREAM_CONFORMANCE_DESCRIPTION,
  upstreamConformanceSchema,
} from '../../governance/documents.js';
import { findingObligationIdSchema } from '../../governance/obligations.js';
import { facts, legacyFacts, legacyFactsInRows } from '../../shared/common.js';
import {
  AGENT_REVIEW_COMMENT_KINDS,
  claimChallengesShape,
  closedRowsShape,
  findingEscapeShape,
  findingTargetShape,
  REVIEW_COMMENT_KINDS,
  reviewerProtocolShape,
  reviewFindingProtocolShape,
} from '../review-protocol.js';

export const reviewCommentSchema = z.object({
  id: z.string().min(1).max(40), // 'c1', …
  doc: z.string().min(1).max(200), // 'design/design.md'
  // A renderer-stamped anchor. Sections are identified by their heading, so a
  // comment survives everything except the section being renamed — which is
  // exactly when a comment SHOULD be re-read rather than silently carried.
  sectionId: z.string().min(1).max(200),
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
      'What weight this comment carries. It labels the comment; it does not decide ' +
        'the outcome — the verdict does, so a comment kind never sends a design back ' +
        'on its own.\n' +
        'must_fix: the design fails an obligation on the list, disputed in ' +
        'upstreamConformance. It names that obligation (obligationId) and says in toHold ' +
        'what would make it hold.\n' +
        "question: a person's question to the designer. An agent reviewer's is refused — " +
        'dispute the obligation it fails, or drop it.\n' +
        'suggestion: a concern outside this change (outOfScope: true); it never blocks and ' +
        "goes on the follow-up list. An agent reviewer's in-scope suggestion is refused.\n" +
        "note_down: a defect below this review's level — a detail the next level decides. It " +
        'never blocks and never sends the design back: it is passed down into the brief of the ' +
        'level below.',
    ),
  // The condition this objection points at, when it rides an approve_with_conditions. Until
  // design-review-convergence 8.3 every L2+ `must_fix` had to name one ("yes, if"); `toHold`
  // carries that now, at every level. Kept so stored comments parse.
  conditionId: z.string().min(1).max(40).optional(),
  // The obligation it is about (design-review-convergence 7.4): a `must_fix` names one disputed.
  obligationId: findingObligationIdSchema(),
  // The review protocol's per-finding fields (8.2): the thread it continues, what would make it
  // hold, how sure the reviewer is, and whether it is out of scope.
  ...reviewFindingProtocolShape,
  // The one part of the design it is about (verified-review-cycle 5.2).
  ...findingTargetShape(
    '`summary`, `narrative side-effects`, `file src/a.ts`, `component P2`, `decision D1`, ' +
      '`claim k3`',
  ),
  // A finding refused as blocking on a part that did not change, kept as an escape
  // (verified-review-cycle 5.7).
  ...findingEscapeShape,
});
export type ReviewComment = z.infer<typeof reviewCommentSchema>;

// What an AGENT reviewer may write (obligation-list-review 1.2): no question, and a suggestion only
// for a concern outside this change. The submit tool and the contract's submit schema take this;
// stored reviews and a person's verdict keep `reviewCommentSchema`'s every kind.
export const agentReviewCommentSchema = reviewCommentSchema.extend({
  kind: z
    .enum(AGENT_REVIEW_COMMENT_KINDS)
    .default('must_fix')
    .describe(
      'What this comment is. It labels the comment; the verdict decides the outcome.\n' +
        'must_fix: the design fails an obligation on your list. Name it (obligationId), ' +
        'dispute it in upstreamConformance, and say in toHold what would make it hold. A ' +
        'defect at your level no obligation covers is no comment: dispute the obligation it ' +
        'fails, or drop it; a defect below your level is a note_down.\n' +
        'suggestion: only a concern outside this change, with outOfScope: true — it never ' +
        'blocks and goes on the follow-up list, not to the designer. An in-scope suggestion ' +
        'is refused.\n' +
        'note_down: a defect below your level — a detail the next level decides, not this ' +
        'design. It names no obligation, never blocks and never sends the design back: Rogo ' +
        'passes it down into the brief of the level below. A revise needs a must_fix; ' +
        'note_downs alone are an approve.',
    ),
});

export const reviewConditionSchema = z.object({
  id: z.string().min(1).max(40), // 'cond-1', …
  condition: z.string().min(1).max(500),
  // Where the condition gets checked. `planning` conditions are discharged by
  // a phase in the planning triage (gate P6); `final_review` ones ride to the
  // end. A condition with no checkpoint is a wish.
  checkAt: z
    .enum(['planning', 'final_review'])
    .default('final_review')
    .describe(
      'Where this condition is discharged. A condition with no real checkpoint is a ' +
        'wish.\n' +
        'planning: it is settled by how the work is sliced — an ordering, a migration ' +
        'that must come first, work that has to be its own phase. The planning triage ' +
        'must land it in a phase; a plan that leaves it unplaced is refused.\n' +
        'final_review: it can only be judged against the finished change, so it rides ' +
        'to the end and is checked there.',
    ),
  // The disputed `explain` obligation this condition discharges (design-review-convergence 7.5):
  // an approve_with_conditions that disputes one names it on a condition.
  obligationId: z
    .string()
    .min(3)
    .max(90)
    .optional()
    .describe(
      'The `explain` obligation you disputed that this condition settles (`<documentId>#<n>`). ' +
        'Every disputed `explain` obligation is named by one condition.',
    ),
});
export type ReviewCondition = z.infer<typeof reviewConditionSchema>;

export const mustAnswerResponseSchema = z.object({
  questionId: z.string().min(1).max(40),
  // A string until 2026-09-25; `storedDesignReviewVerdictSchema` still reads
  // one, and a person's answer arrives wrapped as a one-entry list.
  answer: facts({
    entry: 2000,
    describe: 'The answer, one fact per entry — it is recorded as a decision.',
  }),
});

export const designReviewVerdictSchema = z
  .object({
    verdict: z
      .enum(['approve', 'approve_with_conditions', 'revise'])
      .describe(
        'The outcome for this design revision. Two of the three let the pipeline ' +
          'proceed; only revise sends the design back.\n' +
          'approve: the design is sound as it stands. Every must-answer question the ' +
          'design raised has to be answered in mustAnswer first — an approval that ' +
          'leaves one open is refused. Approving also promotes the design decisions ' +
          'into decision memory, where later change requests read them.\n' +
          'approve_with_conditions: sound, provided specific things happen — the work ' +
          'proceeds now and each condition is checked at its checkpoint. Requires at ' +
          'least one condition; use it in preference to revise whenever the objection ' +
          'is dischargeable later rather than a reason to redesign.\n' +
          'revise: not ready. It costs a full producer cycle, requires a prepared mandatory completion condition or at least one ' +
          'section-anchored comment that is not a note_down, and it is the ONLY verdict that counts as an ' +
          'outstanding must-fix: when the cycles run out on a revise the change ' +
          'request blocks rather than proceeding. So do not spend a revise on ' +
          'something a condition could carry, and never revise for a document the ' +
          'design was never asked to write — say what THIS design must change.',
      ),
    // The design revision this verdict applies to (req §18): the producer
    // cycle the reviewer actually saw. Echoed here so the record is
    // self-describing, and checked by the route so a verdict cannot land on a
    // revision that has already moved on.
    revisionId: z.number().int().min(1),
    conditions: z.array(reviewConditionSchema).default([]),
    comments: z.array(reviewCommentSchema).default([]),
    // Answers to the design's must-answer questions (req §21). They are
    // recorded as decisions, because an answer that only lives in a review
    // comment is an answer the next change request cannot find.
    mustAnswer: z.array(mustAnswerResponseSchema).default([]),
    // The reviewer's own rows on its delivered documents (doc-catalog Phase 5). No longer owed
    // since the obligation ledger (design-review-convergence 7.2): a reviewer attests its
    // producer's list instead. Kept, with its default, so stored payloads still parse.
    documentConformance: z.array(documentConformanceSchema).default([]),
    // The reviewer's attestation of the producer's list, one row per obligation (7.4).
    upstreamConformance: z
      .array(upstreamConformanceSchema)
      .default([])
      .describe(UPSTREAM_CONFORMANCE_DESCRIPTION),
    // The review protocol (8.2): closes of the threads the designer replied to, questions,
    // coverage. Optional, so a verdict stored before them parses.
    ...reviewerProtocolShape,
    // A round-2-or-later answer to each finding of the reviewer's last verdict
    // (verified-review-cycle 5.5). Optional; the protocol rule says when it is owed.
    ...closedRowsShape,
  })
  // A prepared completion condition may supply a send-back reason. The context-dependent
  // finding requirement is enforced by the gate, outside this payload's shape.
  // "Approved, with conditions" and no conditions is just "approved".
  .refine((v) => v.verdict !== 'approve_with_conditions' || v.conditions.length > 0, {
    message: 'approve_with_conditions requires at least one condition',
  });
export type DesignReviewVerdict = z.infer<typeof designReviewVerdictSchema>;

// An agent reviewer's verdict: `designReviewVerdictSchema` with `agentReviewCommentSchema`
// comments, every refinement kept. What the contract's submit tool parses; never a reader's.
export const agentDesignReviewVerdictSchema = designReviewVerdictSchema.safeExtend({
  comments: z.array(agentReviewCommentSchema).default([]),
});

// The reviewers of a claim-stating design (verified-review-cycle 3.5; the high-level design's too
// since 11.1): the same verdict, and the claim challenges of a reviewer of a claim-stating doer
// (`claimChallengesShape`). `designReviewVerdictSchema` stays without them, the shape a verdict
// stored before claims reads with. A person's verdict and a stored one read through
// `storedDetailedDesignReviewVerdictSchema`.
export const detailedDesignReviewVerdictSchema =
  designReviewVerdictSchema.safeExtend(claimChallengesShape);
export const agentDetailedDesignReviewVerdictSchema =
  agentDesignReviewVerdictSchema.safeExtend(claimChallengesShape);
export type DetailedDesignReviewVerdict = z.infer<typeof detailedDesignReviewVerdictSchema>;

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

// A verdict as STORED: one written before `comment` or `mustAnswer[].answer`
// became a list still parses. Readers of records use this; the submit tool and
// the human verdict route keep the strict schema.
export const storedDesignReviewVerdictSchema = z.preprocess(
  (raw) => legacyFactsInRows(withListComments(raw), 'mustAnswer', ['answer']),
  designReviewVerdictSchema,
);

// A detailed design's review as STORED: as `storedDesignReviewVerdictSchema`, its challenges kept.
export const storedDetailedDesignReviewVerdictSchema = z.preprocess(
  (raw) => legacyFactsInRows(withListComments(raw), 'mustAnswer', ['answer']),
  detailedDesignReviewVerdictSchema,
);

// What the gate interpreter reads. The mapping is deliberately lossy and
// deliberately here: two of the three verdicts approve, and the conditions
// ride on the record rather than in the string.
export function verdictDecision(verdict: DesignReviewVerdict['verdict']): 'approved' | 'rejected' {
  return verdict === 'revise' ? 'rejected' : 'approved';
}

// A deterministic plain-text rendition of the verdict, for the string channel
// the workflow, the event log and the CR history already surface. Rendered
// once, here, so every one of those reads the same sentence.
export function renderVerdictSummary(verdict: DesignReviewVerdict): string {
  const lines: string[] = [];
  switch (verdict.verdict) {
    case 'approve': {
      lines.push(`Approved (revision ${String(verdict.revisionId)}).`);
      break;
    }
    case 'approve_with_conditions': {
      lines.push(
        `Approved with ${String(verdict.conditions.length)} condition(s) (revision ${String(verdict.revisionId)}).`,
      );
      break;
    }
    case 'revise': {
      lines.push(
        `Revision requested (revision ${String(verdict.revisionId)}) — ${String(verdict.comments.length)} comment(s).`,
      );
      break;
    }
  }
  for (const condition of verdict.conditions) {
    lines.push(`[condition @${condition.checkAt}] ${condition.id}: ${condition.condition}`);
  }
  for (const comment of verdict.comments) {
    lines.push(`[${comment.sectionId}] ${comment.kind}: ${comment.comment.join(' ')}`);
  }
  for (const answer of verdict.mustAnswer) {
    lines.push(`[answered ${answer.questionId}] ${answer.answer.join(' ')}`);
  }
  return lines.join('\n');
}
