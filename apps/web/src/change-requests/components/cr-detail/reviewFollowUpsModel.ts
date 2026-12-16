// Which of a change request's work item proposals are one review's follow-ups
// (design-review-convergence 8.5; kept by obligation-list-review-and-scoped-revision decision 5).
//
// A review follow-up is keyed `review/<crId>/<stepId>/<ref>` (`followUpKey`, the api's
// `review-protocol/follow-ups.ts`): the gate step it was raised at — `phase-<n>--<stepId>` for a
// phase's gate — and the thread or finding it came from; `proposedBy` is the reviewer's activity
// type. A gate that cycles files under its own step id; a gate that runs once (the final review's,
// `max_cycles: 1`) has no protocol position, so the api files under the run's own step id, the
// gate's joined to the reviewer's type (`default-cr-8--cr_reviewer`, the engine's `fileFollowUps`). A review card shows the follow-ups its type raised at its own gate. They are the gate's as
// they stand now — pending, accepted or declined today — so they show on the latest delivery of
// that reviewer only, never once per cycle.

import type { WorkItemProposalWire } from '@rogo/api-schemas';

import { phaseNumberOf } from '../../lib/recordPhase';
import { runTreeReader } from '../../lib/runTree';
import type { ActivityRecordRow, CrSnapshot, WorkflowStepRow } from '../../lib/snapshotTypes';

export interface FollowUpKey {
  readonly stepId: string;
  readonly ref: string;
}

/** A review follow-up's key, parsed; null for any other proposal of the change request. */
export function followUpKeyOf(proposal: WorkItemProposalWire, crId: string): FollowUpKey | null {
  const prefix = `review/${crId}/`;
  if (!proposal.key.startsWith(prefix)) return null;
  const [stepId = '', ...rest] = proposal.key.slice(prefix.length).split('/');
  const ref = rest.join('/');
  return stepId === '' || ref === '' ? null : { stepId, ref };
}

// The step a reviewer runs at, in its scope: the gate whose validator it is, else its own step.
function stepIdOf(activityType: string, steps: readonly WorkflowStepRow[]): string | null {
  const gate = steps.find(
    (step) =>
      step.kind === 'gate_cycle' && step.config.validatorActivityTypes.includes(activityType),
  );
  if (gate !== undefined) return gate.id;
  return steps.find((step) => step.activityType === activityType)?.id ?? null;
}

/**
 * The step id a review's follow-ups name: its gate's, prefixed `phase-<n>--` in a phase — at a gate
 * that runs once, with the reviewer's type joined to it (`filedAtGate`). Null when the snapshot
 * names no step for it — its follow-ups are then matched by their reviewer alone.
 */
export function followUpStepIdOf(record: ActivityRecordRow, snapshot: CrSnapshot): string | null {
  if (record.phaseId === null) {
    return stepIdOf(record.activityType, snapshot.workflowDefinition.steps);
  }
  const stepId = stepIdOf(record.activityType, snapshot.phaseWorkflowDefinition.steps);
  const phase = phaseNumberOf(record, snapshot);
  return stepId === null || phase === null ? null : `phase-${String(phase)}--${stepId}`;
}

// Whether the record is the latest of its type — its seat — in its workflow step in the current
// run (`runTree.ts`), or, where the tree does not place it, in its scope (its phase, or the CR's
// own steps).
function isLatestOfItsType(record: ActivityRecordRow, snapshot: CrSnapshot): boolean {
  const scope =
    runTreeReader(snapshot).stepOfRecord(record.id)?.records ??
    (record.phaseId === null
      ? snapshot.crActivityRecords
      : (snapshot.phases.find((p) => p.phase.id === record.phaseId)?.activityRecords ?? []));
  return scope.findLast((r) => r.activityType === record.activityType)?.id === record.id;
}

// Whether a follow-up's step id is the review's gate: the gate's own id (a gate that cycles), or the
// review's run step id under it, `<gate>--<type>` (a gate that runs once).
function filedAtGate(keyStepId: string, gateStepId: string, activityType: string): boolean {
  return keyStepId === gateStepId || keyStepId === `${gateStepId}--${activityType}`;
}

/** The follow-ups one review raised at its gate, oldest first; none on an earlier delivery. */
export function followUpsOfReview(
  proposals: readonly WorkItemProposalWire[],
  record: ActivityRecordRow,
  snapshot: CrSnapshot,
): WorkItemProposalWire[] {
  if (!isLatestOfItsType(record, snapshot)) return [];
  const crId = snapshot.changeRequest.id;
  const stepId = followUpStepIdOf(record, snapshot);
  return proposals
    .filter((proposal) => {
      const key = followUpKeyOf(proposal, crId);
      return (
        key !== null &&
        proposal.proposedBy === record.activityType &&
        (stepId === null || filedAtGate(key.stepId, stepId, record.activityType))
      );
    })
    .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

const TITLE_PREFIX = 'Review follow-up: ';

/** The follow-up's own words: its draft title without the prefix every review follow-up wears. */
export function followUpText(proposal: WorkItemProposalWire): string {
  const { title } = proposal.draft;
  return title.startsWith(TITLE_PREFIX) ? title.slice(TITLE_PREFIX.length) : title;
}
