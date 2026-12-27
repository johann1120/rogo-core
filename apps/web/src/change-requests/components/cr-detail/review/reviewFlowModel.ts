import { isRecord } from '@rogo/api-schemas/primitives';

import { ranAsAgentId } from '../../../lib/panel';
import { runTreeReader } from '../../../lib/runTree';
import type {
  ActivityCommentRow,
  ActivityRecordRow,
  CrSnapshot,
  ReviewTurnOutcome,
} from '../../../lib/snapshotTypes';

export type ReviewFlowVerdict =
  | 'approved'
  | 'awaiting_review'
  | 'in_review'
  | 'sent_back'
  | 'not_finished';

export interface ReviewFlowTurn {
  readonly turn: number;
  readonly review: ActivityRecordRow;
  readonly outcome: ReviewTurnOutcome | null;
  readonly reviewedId: string | null;
  readonly publication: ActivityRecordRow | null;
}

export interface ReviewFlowPath {
  readonly flow: string;
  readonly draftId: string | null;
  readonly draft: ActivityRecordRow | null;
  readonly turns: readonly ReviewFlowTurn[];
  readonly reviewerRevisions: number;
  readonly designerSendBacks: number;
  readonly approval: ReviewFlowTurn | null;
  readonly verdict: ReviewFlowVerdict;
}

export type RecordFinder = (id: string) => ActivityRecordRow | null;

const FLOW_LABELS = new Map<string, string>([['doer-review-and-do', 'Review and fix']]);

export function flowLabel(flow: string): string {
  return FLOW_LABELS.get(flow) ?? 'Review';
}

const VERDICT_WORDS = new Map<ReviewFlowVerdict, string>([
  ['approved', 'Approved by an independent reviewer'],
  ['awaiting_review', 'Revised by the reviewer, waiting for an independent review'],
  ['in_review', 'In review'],
  ['sent_back', 'Sent back to the designer'],
  ['not_finished', 'The last review did not finish'],
]);

export function flowVerdictWords(verdict: ReviewFlowVerdict): string {
  return VERDICT_WORDS.get(verdict) ?? verdict;
}

const OUTCOME_WORDS = new Map<ReviewTurnOutcome, string>([
  ['approved', 'approved it unchanged'],
  ['revised', 'corrected it'],
  ['sent_back', 'sent it back to the designer'],
]);

export function outcomeWords(outcome: ReviewTurnOutcome | null, status: string): string {
  if (outcome !== null) return OUTCOME_WORDS.get(outcome) ?? outcome;
  return status === 'failed' ? 'did not finish' : 'has no verdict yet';
}

export function reviewedIdOf(record: ActivityRecordRow | null | undefined): string | null {
  const reviewed = record?.inputData?.['reviewed'];
  const id = isRecord(reviewed) ? reviewed['recordId'] : undefined;
  return typeof id === 'string' && id !== '' ? id : null;
}

export function recordFinder(snapshot: CrSnapshot | undefined): RecordFinder {
  if (snapshot === undefined) return () => null;
  const byId = new Map<string, ActivityRecordRow>();
  for (const record of [
    ...(snapshot.earlierRecords ?? []),
    ...snapshot.phases.flatMap((entry) => entry.activityRecords),
    ...snapshot.crActivityRecords,
  ]) {
    byId.set(record.id, record);
  }
  return (id) => byId.get(id) ?? null;
}

function verdictOf(last: ReviewFlowTurn | undefined): ReviewFlowVerdict {
  if (last === undefined) return 'in_review';
  if (last.outcome === 'approved') return 'approved';
  if (last.outcome === 'revised') return 'awaiting_review';
  if (last.outcome === 'sent_back') return 'sent_back';
  return last.review.status === 'failed' ? 'not_finished' : 'in_review';
}

function turnsOf(records: readonly ActivityRecordRow[]): ReviewFlowTurn[] {
  const reviews = records.filter((r) => r.reviewTurn?.role === 'review');
  const publications = records.filter((r) => r.reviewTurn?.role === 'publish');
  const numbers = [...new Set(reviews.map((r) => r.reviewTurn?.turn ?? 1))].toSorted(
    (a, b) => a - b,
  );
  return numbers.flatMap((turn): ReviewFlowTurn[] => {
    const attempts = reviews.filter((r) => (r.reviewTurn?.turn ?? 1) === turn);
    const review =
      attempts.findLast((r) => (r.reviewTurn?.outcome ?? null) !== null) ?? attempts.at(-1);
    if (review === undefined) return [];
    const ids = new Set(attempts.map((r) => r.id));
    const publication =
      publications.findLast((p) => ids.has(p.reviewTurn?.revisionOf ?? '')) ??
      publications.findLast(
        (p) => p.reviewTurn?.revisionOf == null && p.reviewTurn?.turn === turn,
      ) ??
      null;
    return [
      {
        turn,
        review,
        outcome: review.reviewTurn?.outcome ?? null,
        reviewedId: reviewedIdOf(review),
        publication,
      },
    ];
  });
}

export function reviewFlowPath(
  records: readonly ActivityRecordRow[],
  find: RecordFinder,
): ReviewFlowPath | null {
  const placed = records.filter((r) => r.reviewTurn !== undefined);
  const turns = turnsOf(placed);
  const first = turns.at(0);
  if (first === undefined) return null;
  const last = turns.at(-1);
  const draftId = first.reviewedId;
  const draft =
    draftId === null ? null : (records.find((r) => r.id === draftId) ?? find(draftId) ?? null);
  return {
    flow: first.review.reviewTurn?.flow ?? '',
    draftId,
    draft,
    turns,
    reviewerRevisions: turns.filter((t) => t.outcome === 'revised').length,
    designerSendBacks: turns.filter((t) => t.outcome === 'sent_back').length,
    approval: last?.outcome === 'approved' ? last : null,
    verdict: verdictOf(last),
  };
}

export function turnOfReview(
  path: ReviewFlowPath,
  review: ActivityRecordRow,
): ReviewFlowTurn | null {
  return (
    path.turns.find((t) => t.review.id === review.id) ??
    path.turns.find((t) => t.turn === review.reviewTurn?.turn) ??
    null
  );
}

export function revisionTurnOf(path: ReviewFlowPath, deliveryId: string): ReviewFlowTurn | null {
  return path.turns.find((t) => t.publication?.id === deliveryId) ?? null;
}

export function turnAfter(path: ReviewFlowPath, turn: ReviewFlowTurn): ReviewFlowTurn | null {
  const at = path.turns.indexOf(turn);
  return at === -1 ? null : (path.turns.at(at + 1) ?? null);
}

export function deferredComments(
  record: ActivityRecordRow | null | undefined,
): readonly ActivityCommentRow[] {
  return (record?.comments ?? []).filter((c) => c.disposition?.kind === 'deferred');
}

export function plainNotes(
  record: ActivityRecordRow | null | undefined,
): readonly ActivityCommentRow[] {
  return (record?.comments ?? []).filter((c) => c.disposition === undefined);
}

export function agentLabelOf(snapshot: CrSnapshot | undefined, record: ActivityRecordRow): string {
  const id = ranAsAgentId(record);
  const named =
    id === null ? undefined : snapshot?.resolvedAgents.find((a) => a.agentId === id)?.agentName;
  if (typeof named === 'string' && named !== '') return named;
  const execution = record.inputData?.['execution'];
  const model = isRecord(execution) ? execution['model'] : undefined;
  if (typeof model === 'string' && model !== '') return model;
  const ranOn = record.session?.model ?? null;
  if (ranOn !== null) return ranOn;
  return id === null ? 'an agent' : `agent ${id.slice(0, 8)}`;
}

export function ownExperimentTurns(record: ActivityRecordRow | null | undefined): number[] {
  return (record?.transcript ?? [])
    .filter((entry) => entry.type === 'tool_use' && isExperimentTool(entry.toolName))
    .map((entry) => entry.turn);
}

function isExperimentTool(name: string | undefined): boolean {
  return name === 'run_experiment' || (name?.endsWith('__run_experiment') ?? false);
}

export interface ReviewFlowContext {
  readonly records: readonly ActivityRecordRow[];
  readonly agentNameOf: (record: ActivityRecordRow) => string;
  readonly openRecord: (recordId: string) => (() => void) | null;
}

export function flowContextOf(
  snapshot: CrSnapshot | undefined,
  record: ActivityRecordRow,
  given: ReviewFlowContext | undefined,
): ReviewFlowContext {
  const base: ReviewFlowContext = given ?? {
    records:
      snapshot === undefined
        ? []
        : (runTreeReader(snapshot).stepOfRecord(record.id)?.records ?? []),
    agentNameOf: (r) => agentLabelOf(snapshot, r),
    openRecord: () => null,
  };
  return base.records.some((r) => r.id === record.id)
    ? base
    : { ...base, records: [...base.records, record] };
}
