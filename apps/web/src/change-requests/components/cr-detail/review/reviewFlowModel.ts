import { isRecord } from '@rogo/api-schemas/primitives';

import { ranAsAgentId } from '../../../lib/panel';
import { cycleOf } from '../../../lib/recordCycle';
import { runTreeReader } from '../../../lib/runTree';
import type {
  ActivityCommentRow,
  ActivityRecordRow,
  CrSnapshot,
  GateCycleStepConfig,
  ReviewTurn,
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
  readonly words: LevelWords;
  readonly draftId: string | null;
  readonly draft: ActivityRecordRow | null;
  readonly turns: readonly ReviewFlowTurn[];
  readonly reviewerRevisions: number;
  readonly sendBacks: number;
  readonly approval: ReviewFlowTurn | null;
  readonly verdict: ReviewFlowVerdict;
}

export type RecordFinder = (id: string) => ActivityRecordRow | null;

const FLOW_LABELS = new Map<string, string>([['doer-review-and-do', 'Review and fix']]);

export function flowLabel(flow: string): string {
  return FLOW_LABELS.get(flow) ?? 'Review';
}

export interface LevelWords {
  readonly doer: string;
  readonly work: string;
  readonly compares: 'designs' | 'files' | null;
  readonly independentCheck: boolean;
  readonly recordsChecks: boolean;
}

const LEVEL_WORDS = new Map<string, LevelWords>([
  [
    'detailed_design',
    {
      doer: 'designer',
      work: 'design',
      compares: 'designs',
      independentCheck: true,
      recordsChecks: false,
    },
  ],
  [
    'developer',
    {
      doer: 'developer',
      work: 'code',
      compares: 'files',
      independentCheck: false,
      recordsChecks: true,
    },
  ],
]);

const OTHER_LEVEL: LevelWords = {
  doer: 'author',
  work: 'work',
  compares: null,
  independentCheck: false,
  recordsChecks: false,
};

export function levelWords(turn: Pick<ReviewTurn, 'producer'> | null | undefined): LevelWords {
  return LEVEL_WORDS.get(turn?.producer ?? '') ?? OTHER_LEVEL;
}

export function capitalized(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

export const REVIEWER_REVISION = 'Reviewer revision';
export const CORRECTED_BY_REVIEWER = 'Corrected by the reviewer';

export function turnHeadline(
  record: Pick<ActivityRecordRow, 'reviewTurn' | 'status'> | null | undefined,
): string | null {
  if (record?.reviewTurn === undefined || record.status === 'failed') return null;
  if (record.reviewTurn.role === 'publish') return REVIEWER_REVISION;
  return record.reviewTurn.outcome === 'revised' ? CORRECTED_BY_REVIEWER : null;
}

export function correctedByReviewer(record: ActivityRecordRow | null | undefined): boolean {
  return turnHeadline(record) === CORRECTED_BY_REVIEWER;
}

export function correctedVerdictWords(record: ActivityRecordRow | null | undefined): string | null {
  return correctedByReviewer(record) ? CORRECTED_BY_REVIEWER.toLowerCase() : null;
}

export function flowVerdictWords(verdict: ReviewFlowVerdict, words: LevelWords): string {
  switch (verdict) {
    case 'approved': {
      return 'Approved by the reviewer';
    }
    case 'awaiting_review': {
      return 'Revised by the reviewer, waiting for a fresh review';
    }
    case 'in_review': {
      return 'In review';
    }
    case 'sent_back': {
      return `Sent back to the ${words.doer}`;
    }
    case 'not_finished': {
      return 'The last review did not finish';
    }
  }
}

export function outcomeWords(
  outcome: ReviewTurnOutcome | null,
  status: string,
  words: LevelWords,
): string {
  switch (outcome) {
    case 'approved': {
      return 'approved it unchanged';
    }
    case 'revised': {
      return 'corrected it';
    }
    case 'sent_back': {
      return `sent it back to the ${words.doer}`;
    }
    case null: {
      return status === 'failed' ? 'did not finish' : 'has no verdict yet';
    }
  }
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

function sendBacksOf(
  records: readonly ActivityRecordRow[],
  turns: readonly ReviewFlowTurn[],
  producer: string,
): number {
  const byReview = new Set(turns.filter((t) => t.outcome === 'sent_back').map((t) => t.turn));
  const again = records
    .filter((r) => r.activityType === producer && r.reviewTurn === undefined)
    .map((r) => cycleOf(r))
    .filter((cycle) => cycle !== null && cycle > 1 && !byReview.has(cycle - 1));
  return byReview.size + new Set(again).size;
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
    words: levelWords(first.review.reviewTurn),
    draftId,
    draft,
    turns,
    reviewerRevisions: turns.filter((t) => t.outcome === 'revised').length,
    sendBacks: sendBacksOf(records, turns, first.review.reviewTurn?.producer ?? ''),
    approval: last?.outcome === 'approved' ? last : null,
    verdict: verdictOf(last),
  };
}

export interface PlannedReviewFlow {
  readonly flow: string;
  readonly words: LevelWords;
}

function gateRuns(config: GateCycleStepConfig, activityType: string): boolean {
  if (config.producerActivityType === activityType) return true;
  return reviewersOf(config).includes(activityType);
}

function reviewersOf(config: GateCycleStepConfig): readonly string[] {
  const roles = new Map(Object.entries(config.validatorRoles ?? {}));
  return config.validatorActivityTypes.filter(
    (type) => (roles.get(type) ?? 'reviewer') === 'reviewer',
  );
}

export function plannedReviewFlow(
  snapshot: CrSnapshot,
  shown: {
    readonly activityType: string;
    readonly phaseId: string | null;
    readonly runId?: string | null | undefined;
  },
): PlannedReviewFlow | null {
  const { activityType, phaseId, runId = null } = shown;
  if (runId !== null && runId !== (snapshot.currentRunId ?? null)) return null;
  const { steps } =
    phaseId === null ? snapshot.workflowDefinition : snapshot.phaseWorkflowDefinition;
  for (const step of steps) {
    if (step.kind !== 'gate_cycle' || step.config.doerFlow === undefined) continue;
    if (!gateRuns(step.config, activityType)) continue;
    const reviewers = new Set(reviewersOf(step.config));
    const reviewed = runTreeReader(snapshot)
      .currentRunRecords(phaseId)
      .some((r) => reviewers.has(r.activityType));
    if (reviewed) return null;
    return {
      flow: step.config.doerFlow.name,
      words: levelWords({ producer: step.config.producerActivityType }),
    };
  }
  return null;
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
  given?: ReviewFlowContext,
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
