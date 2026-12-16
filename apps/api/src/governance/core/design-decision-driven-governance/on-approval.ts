// The promotion trigger (design-stage req §24): an approved design review is
// the moment a proposed decision becomes precedent.
//
// It hangs off the approval itself rather than off a workflow step, so it
// happens exactly when a human says yes and nothing about the workflow's
// shape has to change to accommodate it. Everything it needs it reads
// through ports; everything it decides is the pure fold in `promote.ts`.
//
// Best-effort by design: a decision store that could not be updated must
// never fail a review a human already approved. It reports what happened and
// lets the caller log it.

import type { ProposedDecision } from '@rogo/api-schemas';
import {
  proposedDecisionSchema,
  readDoerDelivery,
  readReviewerVerdict,
  storedDesignReviewVerdictSchema,
} from '@rogo/api-schemas';
import { slug } from '@rogo/api-schemas/primitives';
import type { AgentArtifact } from '../../../agent-execution/core/domain/agent.js';
import type { ActivityOutput } from '../../../change-requests/core/domain/activity-output.js';
import { reviewDecisionOf } from '../../../change-requests/core/domain/activity-output.js';
import { getPriorOutputReader } from '../../../change-requests/core/ports/PriorOutputReader.port.js';

import { getDecisionMemory } from '../ports/DecisionMemory.port.js';
import { promoteDecisions } from './promote.js';

export interface PromotionTrigger {
  changeRequestId: string;
  crNumber: number;
  worktreePath: string;
  // The activity whose result just landed, and what it decided.
  activityType: string;
  activityRole: string;
  outputData: Record<string, unknown> | null;
  date: string;
}

export interface PromotionOutcome {
  ran: boolean;
  artifacts: AgentArtifact[];
  acceptedIds: string[];
  supersededIds: string[];
  warnings: string[];
}

const IDLE: PromotionOutcome = {
  ran: false,
  artifacts: [],
  acceptedIds: [],
  supersededIds: [],
  warnings: [],
};

// Which activity approved is read from DATA — the reviewer role plus a design
// stage — never from a hard-coded activity-type string (the P7-D3 rule).
// Shared with the code map's promotion (`code-map-driven-governance/on-approval`),
// which hangs off the same moment.
export function approvedDesignReview(input: PromotionTrigger): boolean {
  if (input.activityRole !== 'reviewer') return false;
  if (!input.activityType.startsWith('design_review')) return false;
  return approved(input.outputData);
}

export async function promoteOnApproval(input: PromotionTrigger): Promise<PromotionOutcome> {
  if (!approvedDesignReview(input)) return IDLE;

  const design = await getPriorOutputReader().latestOutput(
    input.changeRequestId,
    'solution_architect',
  );
  // req §21 — a must-answer question the reviewer answered IS a decision.
  // Left in the verdict record it would be invisible to the next change
  // request, which is exactly the re-litigation the store exists to stop.
  const proposed = [...proposedDecisionsOf(design), ...answeredQuestionDecisions(input.outputData)];
  if (proposed.length === 0) return IDLE;

  // The decisions as this change request's branch sees them in the store (one-cr-store 9.6).
  const store = await getDecisionMemory().index({
    changeRequestId: input.changeRequestId,
    worktreePath: input.worktreePath,
  });
  const result = promoteDecisions({
    crNumber: input.crNumber,
    store: store.decisions,
    proposed,
    date: input.date,
  });
  return { ran: true, ...result, warnings: [...store.warnings, ...result.warnings] };
}

// Reuses the one place that knows what a verdict looks like — reviewers and
// system validators spell it differently, and a second reading of that would
// eventually disagree with the gate's.
function approved(outputData: Record<string, unknown> | null): boolean {
  if (outputData === null) return false;
  return reviewDecisionOf(outputData as unknown as ActivityOutput)?.decision === 'approved';
}

// The design's decisions, as the design persisted them. Anything that does
// not parse is skipped rather than thrown on: a malformed decision must not
// block an approval, and the store's own compiler reports the same way.
function proposedDecisionsOf(design: Record<string, unknown> | null) {
  const payload = design === null ? null : readDoerDelivery(design).read.payloads.stored;
  if (payload === null || typeof payload !== 'object') return [];
  const raw = (payload as Record<string, unknown>)['decisions'];
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) => proposedDecisionSchema.safeParse(entry))
    .filter((parsed) => parsed.success)
    .map((parsed) => parsed.data);
}

// The reviewer's answers, as decisions. Slug and title come from the question
// id and the answer itself: the question text lives in the design, and a
// decision that quoted it would go stale the moment the design was revised.
function answeredQuestionDecisions(outputData: Record<string, unknown> | null): ProposedDecision[] {
  // The review's verdict as its record holds it (the `structuredVerdict` copy in the legacy
  // layout, the payload in the delivery layout).
  const verdict =
    outputData === null ? null : readReviewerVerdict(outputData).read.payloads.verdictOnly;
  if (verdict === null || typeof verdict !== 'object') return [];
  const parsed = storedDesignReviewVerdictSchema.safeParse(verdict);
  if (!parsed.success) return [];
  return parsed.data.mustAnswer.map((answer) => ({
    // Stored as the decision's file name: `q-answer` for an id with no ASCII letter or digit.
    slug: `q-${slug(answer.questionId, { fallback: 'answer' })}`,
    title: `Answered: ${answer.questionId}`,
    context: `Raised as a must-answer question on the design and settled at design review.`,
    // One string: a decision is a statement, not a list. Nothing on this path
    // checks `decision`'s 400 cap today, and joining changes nothing there.
    decision: answer.answer.join(' '),
    consequences: 'The design proceeds on this answer; changing it reopens the design.',
    // An answer given at review is a considered call, but not an
    // irreversible one — a later change request may revisit it by
    // superseding this decision.
    reversibility: 'two_way' as const,
    areas: [],
    tags: ['review-answer'],
  }));
}
