// Pure mapping from (step, records, phases) → node visual state. Isolated
// from the React component so it's straight to unit-test and the diagram
// stays declarative (P6-D17). Split per step kind keeps each helper's
// cognitive complexity small.

import { verdictPartsOf } from '@/change-requests/lib/delivery';
import {
  cyclesRunFor,
  gateValidatorsFor,
  leftOutOfRound,
  lensSkipReason,
} from '@/change-requests/lib/gateValidators';
import { stepRecords } from '@/change-requests/lib/panel';
import {
  deriveOutcome,
  deriveRecordOutcomeDetail,
  type RecordOutcome,
} from '@/change-requests/lib/recordOutcome';
import type { StepRecordsInput } from '@/change-requests/lib/runTree';
import type { ActivityRecordRow, PhaseRow, WorkflowStepRow } from '../../lib/snapshotTypes';

export type NodeState =
  | 'pending'
  | 'active'
  | 'success'
  | 'failed'
  | 'waiting'
  | 'blocked'
  // A person stepped into the step's run and it stopped for them (04-join-any-session): it waits
  // on their carry-on. Not `waiting` (a ticket) and not `blocked` (a fault).
  | 'stepped_in'
  // Git-derived done-ness: files are in git but fail the step's validator.
  | 'invalid'
  // Design-stage req §10: the step did not run and never will on this CR —
  // the triage routed around it. Distinct from `pending`, which promises the
  // step is still coming; a rail that shows "Solution Architect — pending" on
  // a completed CR is lying about work that was consciously skipped.
  | 'skipped'
  // `preview_deploy` waits for a preview lease
  // (_plans/rogo-preview-cap-and-build.md, 4.5): in line behind other CRs'
  // previews, and it continues by itself. Not `waiting`, which means "needs
  // you" — nobody has to act. Set only by `crStepState`, from the snapshot's
  // `previewWait`.
  | 'queued';

/**
 * Node state is DERIVED from the record's git projection (`deliveredSha`,
 * `outputData.deliverable`) and the open tickets — never from `record.status`
 * read as truth (git-derived done-ness). `waitingActivityTypes` (the open
 * tickets at this scope) stays as the cross-check: an open ticket is a wait
 * on a person whatever the record says.
 *
 * Read over the step records (`stepRecords`, review-panels 5.1): a panel
 * member's run is never the step's state, and a panel whose consolidator has
 * no record yet speaks through its stand-in — running while its members run,
 * failed when one failed.
 */
export function deriveStepStatus(
  step: WorkflowStepRow,
  // The step's records in the current run (`runTree.ts`), or a scope's.
  allRecords: StepRecordsInput,
  phasesForChildStep: PhaseRow[],
  waitingActivityTypes?: ReadonlySet<string>,
): NodeState {
  const records = stepRecords(allRecords);
  switch (step.kind) {
    case 'activity': {
      const ticketOpen = waitingActivityTypes?.has(step.activityType) === true;
      return deriveActivityState(step.activityType, records, ticketOpen);
    }
    case 'gate_cycle': {
      // The validators THIS LEVEL wanted, not the union across levels: at L3
      // design review runs four, and the union would mark L1/L2 missing when
      // they were never owed.
      const validators = [
        ...gateValidatorsFor(step, 'rounds' in allRecords ? allRecords : records),
      ];
      // A validator's OWN delivery failing its contract (git-derived,
      // `deliverable.state`) must not hide behind a blanket "waiting" just
      // because its ticket stays open for retry — the ticket-open check
      // below is a fallback for "no record at all yet", not an override of
      // an outcome the reconciler already projected.
      const stuckInvalid = validators.some((v) => {
        const latest = latestByType(v, records);
        return (
          latest !== undefined && deriveRecordOutcomeDetail(latest).outcome === 'delivered-invalid'
        );
      });
      if (!stuckInvalid && validators.some((v) => waitingActivityTypes?.has(v) === true)) {
        return 'waiting';
      }
      return deriveGateCycleState(step.config.producerActivityType, validators, records);
    }
    case 'child_workflow': {
      return deriveChildWorkflowState(phasesForChildStep);
    }
    case 'branch': {
      // Filtered out before it ever reaches a view (`renderableSteps`); the
      // arm exists so the switch stays exhaustive.
      return 'pending';
    }
  }
}

function latestByType(
  activityType: string,
  records: ActivityRecordRow[],
): ActivityRecordRow | undefined {
  return records
    .filter((r) => r.activityType === activityType)
    .toSorted(byCreatedAtAsc)
    .at(-1);
}

function deriveActivityState(
  activityType: string,
  records: ActivityRecordRow[],
  ticketOpen: boolean,
): NodeState {
  const latest = latestByType(activityType, records) ?? null;
  return outcomeToNodeState(deriveOutcome(latest, ticketOpen).outcome);
}

/**
 * One record's own state — what a row that IS a single activity shows.
 *
 * A gate's reviewers each get their own rail row, and those rows used to be
 * scored through `deriveStepStatus` with the gate step: that runs the
 * multi-validator aggregate over a one-record list, so three or five of the
 * gate's validators always counted missing and every reviewer row came out
 * `blocked` — a warning triangle next to its own headline reading "approved".
 * A row speaking for one reviewer reads that reviewer, and the gate's own row
 * stays the only one that aggregates.
 */
export function deriveRecordState(record: ActivityRecordRow): NodeState {
  // A verdict that sent the work back is not a pass, however cleanly the
  // activity itself ran — `invalid` is the vocabulary's "delivered, did not
  // pass", and keeps it apart from the `blocked` a reviewer with NO record gets.
  if (isRejected(record)) return 'invalid';
  return outcomeToNodeState(deriveRecordOutcomeDetail(record).outcome);
}

// The one map from the shared raw fact (`RecordOutcome`, `lib/recordOutcome.ts`)
// to this surface's vocabulary. `waiting` only ever reaches here already
// decided by `deriveOutcome`/the gate's own ticket check above — this file
// never re-derives it from a record's raw status.
function outcomeToNodeState(outcome: RecordOutcome): NodeState {
  switch (outcome) {
    case 'none': {
      return 'pending';
    }
    case 'running': {
      return 'active';
    }
    case 'waiting': {
      return 'waiting';
    }
    case 'blocked': {
      return 'blocked';
    }
    case 'stepped_in': {
      return 'stepped_in';
    }
    case 'delivered-valid': {
      return 'success';
    }
    case 'delivered-invalid': {
      return 'invalid';
    }
    case 'ended':
    case 'failed': {
      return 'failed';
    }
  }
}

function deriveGateCycleState(
  producer: string,
  validators: string[],
  records: ActivityRecordRow[],
): NodeState {
  const allTypes = new Set<string>([producer, ...validators]);
  const relevant = records.filter((r) => allTypes.has(r.activityType));
  const validatorRows = relevant
    .filter((r) => validators.includes(r.activityType))
    .toSorted(byCreatedAtAsc);
  // The gate node IS the review. The producer has its own node, so a producer
  // record alone must not light the gate up: until a validator has run, the
  // review has not started, whatever the producer is doing.
  if (validatorRows.length === 0) return 'pending';
  // Only the STANDING row per activity speaks for the gate. This scan used to
  // read every row the gate ever wrote, so one failed attempt in cycle 1
  // painted the step red for good: on CR-1 the design review and the plan
  // review both stayed ✗ after cycle 3 approved and the workflow had long
  // since moved on. A superseded round is history, not the gate's state —
  // latest-per-type, the same reduction `worstPerValidator` below makes.
  const standing = [...allTypes]
    .map((t) => latestByType(t, relevant))
    .filter((r) => r !== undefined);
  if (standing.some((r) => r.status === 'failed')) return 'failed';
  // A record whose delivery failed reads `blocked` through its outcome too.
  if (
    standing.some(
      (r) => r.status === 'blocked' || deriveRecordOutcomeDetail(r).outcome === 'blocked',
    )
  ) {
    return 'blocked';
  }
  // Approval is `all`, so the gate is green only when EVERY validator it
  // wanted has delivered one. Reading the latest row alone said "approved" on
  // CR-8 while `design_review_l3` had produced nothing and the gate had sent
  // the producer round again — a green tick on a review that did not pass.
  const delivered = new Set(validatorRows.map((r) => r.activityType));
  // A reviewer the latest round never asked is not missing: its check failed
  // first, so the round went back to the producer without it and the gate is
  // turning, not stuck — or it is a concern lens the change did not need
  // (`leftOutOfRound`).
  const latestRound = cyclesRunFor(validators, validatorRows);
  const missing = validators.filter(
    (v) => !delivered.has(v) && leftOutOfRound(validators, v, latestRound, validatorRows) === null,
  );
  if (missing.length > 0) {
    // Mid-round the validators start at different moments, so some-missing is
    // ordinary progress while any sibling is still running. Once every row
    // that DID arrive has finished and one never did, the gate is stuck on it
    // — orange, matching the child row's own `blocked`, so the parent never
    // reads calmer than its worst child.
    const anyRunning = validatorRows.some((r) => r.status === 'in_progress');
    return anyRunning ? 'active' : 'blocked';
  }
  // A concern lens the change did not need has no row and owes none, so it
  // does not hold the gate short of green once everyone asked has approved.
  const asked = validators.filter(
    (v) => delivered.has(v) || lensSkipReason(validators, v, latestRound, validatorRows) === null,
  );
  const worstPerValidator = asked.map((v) => validatorRows.findLast((r) => r.activityType === v));
  // A validator's OWN submission failing its contract (git-derived,
  // `deliverable.state`) is a different fact from a negative verdict ON the
  // producer's work (`decision === 'rejected'`, scored below) — surface it
  // distinctly rather than let it read as still-turning ('active').
  if (
    worstPerValidator.some(
      (r) => r !== undefined && deriveRecordOutcomeDetail(r).outcome === 'delivered-invalid',
    )
  ) {
    return 'invalid';
  }
  // Through the outcome, not `status === 'success'`: a verdict whose delivery
  // failed never reached the branch (failures-always-visible 3.1).
  const allApproved = worstPerValidator.every(
    (r) =>
      r?.status === 'success' &&
      deriveRecordOutcomeDetail(r).outcome === 'delivered-valid' &&
      !isRejected(r),
  );
  return allApproved ? 'success' : 'active';
}

function deriveChildWorkflowState(phases: PhaseRow[]): NodeState {
  if (phases.length === 0) return 'pending';
  if (phases.some((p) => p.status === 'failed')) return 'failed';
  if (phases.some((p) => p.status === 'blocked')) return 'blocked';
  if (phases.every((p) => p.status === 'completed')) return 'success';
  return 'active';
}

function isRejected(r: ActivityRecordRow): boolean {
  return verdictPartsOf(r)?.decision === 'rejected';
}

function byCreatedAtAsc(a: ActivityRecordRow, b: ActivityRecordRow): number {
  const aStart = a.startedAt ?? '';
  const bStart = b.startedAt ?? '';
  if (aStart < bStart) return -1;
  if (aStart > bStart) return 1;
  return 0;
}
