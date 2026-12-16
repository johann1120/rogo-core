// The one banner for a blocked or failed change request
// (failures-always-visible 2.3, 2.4): what failed, where and why, read from the
// snapshot's `problem` — stored, so a fresh tab says it with no live event —
// and what to do about it, by kind. Hidden while a person's ticket is the way
// forward: the ticket panel owns that wait.
//
// A review gate that ran out of cycles says what its reviewers said
// (_plans/reason-lists-headline-first.md Phase 3): each rejecting review's
// lists on `Brief` — the summary as the line, the rest folded — instead of the
// gate's own "N cycles exhausted" reason, which says nothing a reader can act
// on. Every other reason (a session cap, a post-run failure, a thrown step) is
// server-written and shows as it is.
//
// What the failure was decided on — the problem's `evidence`, a judge's reply
// read from the record's stored cause chain (run-logging-and-error-handling
// 2.11) — sits folded under the reason, so a fresh tab shows it too.

import type { ReactNode } from 'react';
import { activityLabel, activityLabels } from '@/change-requests/lib/activityLabel';
import { BASE_VERIFICATION_TITLE } from '@/change-requests/lib/baseVerification';
import { Banner } from '@/shared/components/ui/banner';
import { Brief } from '@/shared/components/ui/brief';
import { AGENT_VOICE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import type { CrProblem, CrSnapshot, WorkflowStepRow } from '../../lib/snapshotTypes';
import { EvidenceFold } from './EvidenceFold';
import { gateLabelFor } from './GateExhaustedBanner';

// A reason's first line is its headline; past it (a non-converging review's
// whole revise brief, findings and claim diffs) it folds, so the banner never
// takes over the page.
const HEADLINE_MAX = 300;

export function splitReason(reason: string): { headline: string; rest: string } {
  const trimmed = reason.trim();
  const newline = trimmed.indexOf('\n');
  const first = newline === -1 ? trimmed : trimmed.slice(0, newline).trim();
  if (first.length > HEADLINE_MAX) {
    return { headline: `${first.slice(0, HEADLINE_MAX).trimEnd()}…`, rest: trimmed };
  }
  return { headline: first, rest: newline === -1 ? '' : trimmed.slice(newline + 1).trim() };
}

function shortRest(rest: string): boolean {
  return !rest.includes('\n') && rest.length <= HEADLINE_MAX;
}

// The step a problem is about, as the rail names it. A park of a review gate
// is named by its gate — "Final review (merge gate)" — whatever record the api
// found for it: a gate's park names no activity, so the problem's
// `activityType` is the record's, a validator's, and naming the park by it
// said "Blocked at CR Reviewer" for the merge gate. What makes it a gate park
// is the step itself: the definition's step at the park's `stepIndex` (the
// phase definition's for a phase's park) is a `gate_cycle`; the parked gate
// the park's `cr.blocked` named is the fallback for a definition that does
// not hold it. Any other park is named by its activity.
export function problemStepLabel(
  state: Pick<
    CrSnapshot,
    'problem' | 'parkedGate' | 'workflowDefinition' | 'phaseWorkflowDefinition' | 'activities'
  >,
): string | null {
  const problem = state.problem ?? null;
  if (problem === null) return null;
  // A base park stops the CR at whatever step was running when the base check settled; it is the
  // base check's, not that step's (prod CR-3 read "Blocked at Design Triage").
  if (isBaseParkReason(problem.reason)) return BASE_VERIFICATION_TITLE;
  // The gate step found is the one parked: its own label, never another gate of its producer's.
  const gate = gateStepOf(state, problem);
  if (gate !== null) {
    const own = gate.config.label;
    return own !== undefined && own !== ''
      ? own
      : gateLabelFor(state, gate.config.producerActivityType, problem.phaseId);
  }
  const parked = state.parkedGate;
  if (parked !== null && problem.stepIndex !== null && parked.stepIndex === problem.stepIndex) {
    return gateLabelFor(state, parked.producer, parked.phaseId);
  }
  if (problem.activityType !== null) {
    return activityLabel(activityLabels(state), problem.activityType);
  }
  return null;
}

// The base check's parks end on one of two fixed sentences (api `core/verification/base-park.ts`):
// a red base "…then restart this change request.", an unchecked one "Resume to run the base checks
// again." — the problem carries no park reason of its own.
export function isBaseParkReason(reason: string | null): boolean {
  if (reason === null) return false;
  const text = reason.trim();
  return (
    (text.startsWith('The base `') && text.endsWith('then restart this change request.')) ||
    text.endsWith('Resume to run the base checks again.')
  );
}

function gateStepOf(
  state: Pick<CrSnapshot, 'workflowDefinition' | 'phaseWorkflowDefinition'>,
  problem: CrProblem,
): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> | null {
  if (problem.stepIndex === null) return null;
  const steps =
    problem.phaseId === null ? state.workflowDefinition.steps : state.phaseWorkflowDefinition.steps;
  const step = steps.find((s) => s.stepIndex === problem.stepIndex);
  return step?.kind === 'gate_cycle' ? step : null;
}

// What Resume does, by what parked it. Resume runs the step again on a new
// record (failures-always-visible 0.4), so the advice never promises a retry
// of the push alone.
// A failed run's one line: nothing more runs on it. A park says nothing of what to do itself —
// its offers do (`offered`, _plans/next-actions.md 4.5).
const FAILED_ADVICE = 'The run has ended; nothing more runs on it.';

export function ProblemBanner({
  problem,
  offered = null,
  stepLabel,
  reviewerLabel = (activityType) => activityType,
}: {
  readonly problem: CrProblem;
  // What the park offers, rendered (`<OfferedActions>`), under the reason; a failed run has none.
  readonly offered?: ReactNode;
  // The step it parked on, as the rail names it; null when not known.
  readonly stepLabel: string | null;
  // A reviewer's name as the rail shows it.
  readonly reviewerLabel?: (activityType: string) => string;
}) {
  const title = problem.kind === 'failed' ? '✗ Failed' : '⚠ Blocked';
  const where = stepLabel === null ? '' : ` at ${stepLabel}`;
  const reviews = problem.reviews ?? [];
  const reason =
    reviews.length === 0 && problem.reason !== null ? splitReason(problem.reason) : null;
  const said = reason === null || reason.headline === '' ? '.' : `: ${reason.headline}`;
  return (
    <Banner
      tone={problem.kind === 'failed' ? 'destructive' : 'warning'}
      className="basis-full"
      data-testid="cr-problem"
    >
      <div className="flex flex-col">
        <p>
          {title}
          {where}
          {said}
        </p>
        {reason !== null &&
          reason.rest !== '' &&
          (shortRest(reason.rest) ? (
            // One short line past the headline — what to do next, say — is read, not folded.
            <p data-testid="cr-problem-next">{reason.rest}</p>
          ) : (
            <EvidenceFold evidence={reason.rest} summary="Full reason" testId="cr-problem-reason" />
          ))}
        {problem.evidence !== undefined && (
          <EvidenceFold evidence={problem.evidence} testId="cr-problem-evidence" />
        )}
        {reviews.length > 0 && (
          <ul className="flex flex-col gap-1.5 py-1" data-testid="cr-problem-reviews">
            {reviews.map((review) => (
              <li key={review.activityRecordId} className="flex flex-col gap-0.5">
                <span className="text-xs font-medium">
                  {reviewerLabel(review.activityType)} sent it back
                </span>
                {review.lists.length > 0 && (
                  <div className={cn('flex flex-col gap-0.5', AGENT_VOICE)}>
                    {review.lists.map((list, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: a review's lists carry no id; position is the only identity
                      <Brief key={i} items={list} />
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {problem.kind === 'failed' ? <p>{FAILED_ADVICE}</p> : offered}
      </div>
    </Banner>
  );
}
