// Current problems use the durable projection. Record payloads are dereferenced evidence only.
import {
  asFacts,
  type BaseConflictSummary,
  crCauseEntrySchema,
  readReviewerVerdict,
} from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import type { BaseConflictWithCounts } from '../../../change-requests/core/domain/base-conflict.js';
import { reasonForPeople } from '../../../change-requests/core/domain/completion-reason-text.js';
import type { LastPark } from '../../../change-requests/core/domain/park.js';
import { parkPolicy } from '../../../change-requests/core/next-actions/park.js';
import type { CrStateView, CrViewFailure } from '../../../change-requests/core/state/view.js';

export interface ProblemReview {
  activityType: string;
  activityRecordId: string;
  lists: string[][];
}

export interface CrProblem {
  kind: 'blocked' | 'failed';
  reason: string | null;
  stepIndex: number | null;
  phaseId: string | null;
  activityType: string | null;
  activityRecordId: string | null;
  // An exhausted review or structured blocked-step closer can be accepted; a crash, a delivery
  // failure or a session cap on a gate step is cleared by Resume.
  overridable: boolean;
  // The reviewers that rejected in the gate's last cycle, when the park is a
  // review gate that ran out of cycles; empty for every other problem.
  reviews: ProblemReview[];
  // The merge conflict with the target branch this park is
  // (_plans/merge-conflict-with-main.md 3.1): set only when the CR's open
  // merge conflict was raised by the record the park is about (`recordOf`) —
  // never through the gate's record ids, which a validator refused before it
  // ran never reaches. Null for every other problem, a later park of the same
  // CR included. A merge-conflict park is never overridable and has no
  // rejecting reviews: the reviewer never ran.
  conflict: BaseConflictSummary | null;
  at: string; // ISO
  // What kind of failure `reason` is (_plans/failure-logging-and-diagnosis.md, 6.4), from the
  // same evidence. Absent when the evidence recorded none: a change request failed or parked
  // before it was recorded, or a park that is not a failed call.
  failure?: CrViewFailure;
  // What the failure was decided on, from the problem's record's `error_detail` — the evidence of
  // the innermost link of its cause chain that carries one (a judge's reply, bounded at 4 KB and
  // secret-scrubbed; run-logging-and-error-handling 2.3, 2.11). Absent when the record kept none,
  // or the problem names no record.
  evidence?: string;
}

export interface ProblemRecord {
  id: string;
  phaseId: string | null;
  activityType: string;
  status: string;
  deliveryError?: string | null;
  inputData?: Record<string, unknown> | null;
  outputData?: Record<string, unknown> | null;
  // `activity_records.error_detail` as stored: the cause chain, outermost first.
  errorDetail?: unknown;
  createdAt: Date;
}

export interface ProblemInputs {
  view: CrStateView;
  records: readonly ProblemRecord[];
  baseConflict: BaseConflictWithCounts | null;
}

// Whether the park subject's policy offers Override on this view's park.
function offersOverride(view: CrStateView): boolean {
  const park = view.state.park;
  if (park === null) return false;
  const gate = view.parkedGate;
  return parkPolicy({
    changeRequestId: view.state.crId,
    generation: view.state.generation,
    park,
    gate:
      gate === null
        ? null
        : {
            producer: gate.producer,
            phaseId: gate.phaseId,
            stepIndex: gate.stepIndex,
            closer: gate.closer !== undefined,
          },
    redo: null,
    stepInId: null,
  }).includes('override');
}

export function currentParkOf(view: CrStateView): LastPark | null {
  return view.park;
}

export function problemOf(inputs: ProblemInputs): CrProblem | null {
  const { view } = inputs;
  const { state } = view;
  if (state.lifecycle.kind === 'terminal') {
    if (state.lifecycle.outcome !== 'failed') return null;
    return {
      kind: 'failed',
      reason: view.errorMessage,
      stepIndex: null,
      phaseId: null,
      activityType: null,
      activityRecordId: null,
      overridable: false,
      reviews: [],
      conflict: null,
      at: state.lifecycle.at,
      ...(view.failure === null ? {} : { failure: view.failure }),
    };
  }
  const park = state.park;
  if (
    park === null ||
    ['verdict_wait', 'ask_wait', 'stop_point', 'preview_wait', 'stepped_in'].includes(park.kind)
  )
    return null;
  const record = park.recordIds
    .toReversed()
    .map((id) => inputs.records.find((candidate) => candidate.id === id))
    .find((candidate) => candidate !== undefined);
  const conflict =
    park.kind !== 'exhausted' &&
    inputs.baseConflict !== null &&
    ((park.sourceRef?.kind === 'base_conflict' && park.sourceRef.id === inputs.baseConflict.id) ||
      (record !== undefined && inputs.baseConflict.recordIds.includes(record.id)))
      ? baseConflictSummaryOf(inputs.baseConflict)
      : null;
  return {
    kind: 'blocked',
    // A completion park's recorded reason is ids and route names; people read it rewritten.
    reason: reasonForPeople(view.errorMessage),
    stepIndex: view.park?.stepIndex ?? null,
    phaseId: state.position.phaseId,
    activityType: state.position.activityType,
    activityRecordId: record?.id ?? null,
    // Overridable exactly when the park offers Override (_plans/next-actions.md 4.4): the park
    // subject's own policy, never a second reading of the park kinds.
    overridable: conflict === null && offersOverride(view),
    reviews: conflict === null && park.kind === 'exhausted' ? rejectingReviews(inputs) : [],
    conflict,
    at: park.since,
    ...(view.failure === null ? {} : { failure: view.failure }),
    ...evidenceField(record?.errorDetail),
  };
}

// `{ evidence }` from a record's stored cause chain: the innermost link that carries evidence;
// `{}` when none does or what is stored is no chain. A link that does not parse is skipped.
function evidenceField(errorDetail: unknown): { evidence?: string } {
  if (!Array.isArray(errorDetail)) return {};
  const evidence = errorDetail
    .flatMap((entry) => {
      const parsed = crCauseEntrySchema.safeParse(entry);
      return parsed.success ? [parsed.data.evidence ?? ''] : [];
    })
    .findLast((text) => text !== '');
  return evidence === undefined ? {} : { evidence };
}

// Only the validator decisions named by this projected gate are current. A newer record from
// another cycle or generation cannot replace their verdicts or reopen an older problem.
export function rejectingReviews(
  inputs: Pick<ProblemInputs, 'view' | 'records'>,
  _park?: LastPark,
): ProblemReview[] {
  const park = inputs.view.state.park;
  if (park === null) return [];
  const gate = inputs.view.state.gates[park.stepKey];
  if (gate === undefined) return [];
  return Object.entries(gate.lastDecisions ?? gate.decisions).flatMap(
    ([activityType, decision]) => {
      if (decision.verdict !== 'rejected' && decision.verdict !== 'revise') return [];
      const record = inputs.records.find((candidate) => candidate.id === decision.recordId);
      return record === undefined
        ? []
        : [{ activityType, activityRecordId: record.id, lists: listsOf(record) }];
    },
  );
}

export function baseConflictSummaryOf(merge: BaseConflictWithCounts): BaseConflictSummary {
  return {
    id: merge.id,
    source: merge.source,
    activityType: merge.activityType,
    targetBranch: merge.targetBranch,
    targetSha: merge.targetSha,
    oursSha: merge.oursSha,
    commits: merge.commits.map((c) => ({ sha: c.sha, subject: c.subject })),
    commitsTotal: merge.commitsTotal,
    files: merge.counts.files.map((f) => ({ path: f.path, conflicts: f.conflicts })),
    conflicts: merge.counts.conflicts,
    proposed: merge.counts.proposed,
    decided: merge.counts.decided,
    proposalState: merge.proposalState,
    proposalError: merge.proposalError,
  };
}

function listsOf(r: ProblemRecord): string[][] {
  const output = r.outputData ?? null;
  // Through the delivery reader: the stored payload, else a legacy record's `structuredVerdict`
  // copy; the decision part's `comments` (a doer record's own, read the same way).
  const read = output === null ? null : readReviewerVerdict(output);
  const verdict =
    recordValue(read?.read.payloads.stored) ?? recordValue(read?.read.payloads.verdictOnly);
  if (verdict === null) return nonEmpty([asFacts(read?.comments)]);
  const comments = verdict['comments'];
  if (Array.isArray(comments) && comments.some((c) => recordValue(c) !== null)) {
    // A `note_down` is passed down to the level below, never a reason the work failed
    // (design-levels-adoption 8.1).
    const rows = comments
      .map((c) => recordValue(c))
      .filter((c): c is Record<string, unknown> => c !== null && c['kind'] !== 'note_down');
    const mustFix = rows.filter((c) => (c['kind'] ?? 'must_fix') === 'must_fix');
    return nonEmpty((mustFix.length > 0 ? mustFix : rows).map((c) => asFacts(c['comment'])));
  }
  if (comments !== undefined) return nonEmpty([asFacts(comments)]);
  return nonEmpty([asFacts(verdict['summary'])]);
}

function nonEmpty(lists: string[][]): string[][] {
  return lists.filter((list) => list.length > 0);
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}
