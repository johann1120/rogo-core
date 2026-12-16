// The planner's level on one CR (plan-review-on-the-shared-doer-reviewer-base 0.6), for the planning
// suite: what the release planner and its plan reviewers cost (wall clock, money, tokens, unpriced
// steps — seeded rows excluded), the plan review gate's rounds, the submits each side's contract
// refused, every plan-review verdict, the phases the plan delivered, and the hand-offs refused.
//
// A hand-off refusal is a record whose attempt failed because what it was handed could not be read
// as delivered — `DesignCorrectionRefusedError` (CR-16: "exact delivery obligation ledger is
// malformed or has changed"), or the preparation's `DesignCorrectionPreparationError`. Read off the
// record's typed failure (`failure_class.detail`, the error's name on a thrown failure) and its
// cause chain's names, never off its message; a step parked as `designCorrectionUnavailable`
// counts too. Unavailable evidence is null, never zero: records read without their failures
// (`not_read`), or a CR that never reached plan review (`not_exercised`).
//
// The activity names are the planner level's (`release-plan/level.ts`: doer `release_planner`,
// reviewers `plan_review_l1..3`); the bench may not import the declaration, as `design-steps.ts`.

import { isRecord } from '@rogo/api-schemas/primitives';
import type { TimingRow } from '../../../../change-requests/core/timing/timing-report.js';
import type { BenchRecord, PlanNumbers } from '../framework/domain.js';
import type { Measurer } from '../framework/ports.js';
import { isDelivered, lastDelivery, lengthOf, payloadOf } from '../framework/records.js';

export const PLANNER = 'release_planner';
export const PLAN_REVIEW_PREFIX = 'plan_review_l';

// The errors that mean a delivery could not be handed on as it was delivered.
const HANDOFF_REFUSALS: ReadonlySet<string> = new Set([
  'DesignCorrectionRefusedError',
  'DesignCorrectionPreparationError',
]);

export function isPlanReviewer(activity: string): boolean {
  return activity.startsWith(PLAN_REVIEW_PREFIX);
}

export function isPlanningActivity(activity: string): boolean {
  return activity === PLANNER || isPlanReviewer(activity);
}

/** The planning rows that ran on this CR: seeded rows are the seed's, not this run's. */
export function planningRows(rows: readonly TimingRow[]): TimingRow[] {
  return rows.filter((row) => isPlanningActivity(row.activityType) && !row.seeded);
}

function wallOf(rows: readonly TimingRow[]): number {
  const starts = rows.flatMap((row) => (row.startedAt === null ? [] : [row.startedAt.getTime()]));
  const ends = rows.flatMap((row) => (row.completedAt === null ? [] : [row.completedAt.getTime()]));
  return starts.length === 0 || ends.length === 0 ? 0 : Math.max(...ends) - Math.min(...starts);
}

function sum(rows: readonly TimingRow[], read: (row: TimingRow) => number): number {
  return rows.reduce((total, row) => total + read(row), 0);
}

/** Why a record was refused at a hand-off; null when it was not. */
export function handoffRefusalOf(record: BenchRecord): string | null {
  const flagged =
    isRecord(record.outputData) && record.outputData['designCorrectionUnavailable'] === true;
  const failure = record.failure ?? null;
  const named =
    failure !== null &&
    ((failure.failureClass !== null && HANDOFF_REFUSALS.has(failure.failureClass.detail)) ||
      failure.errorNames.some((name) => HANDOFF_REFUSALS.has(name)));
  if (!flagged && !named) return null;
  return `${record.activityType}: ${failure?.errorMessage ?? 'design correction unavailable'}`;
}

function verdictsOf(records: readonly BenchRecord[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const record of records) {
    if (!isPlanReviewer(record.activityType) || !isDelivered(record)) continue;
    const verdict = payloadOf(record)?.['verdict'];
    const key = typeof verdict === 'string' ? verdict : '?';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Object.fromEntries([...counts].toSorted(([a], [b]) => a.localeCompare(b)));
}

function lastVerdictOf(records: readonly BenchRecord[]): string | null {
  const last = records
    .filter((record) => isPlanReviewer(record.activityType) && isDelivered(record))
    .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
    .at(-1);
  const verdict = payloadOf(last)?.['verdict'];
  return typeof verdict === 'string' ? verdict : null;
}

function handoffOf(
  records: readonly BenchRecord[],
): Pick<PlanNumbers, 'handoffRefusals' | 'handoffEvidence' | 'refusals'> {
  const refusals = records.flatMap((record) => {
    const why = handoffRefusalOf(record);
    return why === null ? [] : [why];
  });
  // A refusal read is a refusal, whatever else is missing.
  if (refusals.length > 0) {
    return { handoffRefusals: refusals.length, handoffEvidence: 'read', refusals };
  }
  if (records.some((record) => record.failure === undefined)) {
    return { handoffRefusals: null, handoffEvidence: 'not_read', refusals };
  }
  if (!records.some((record) => isPlanReviewer(record.activityType))) {
    return { handoffRefusals: null, handoffEvidence: 'not_exercised', refusals };
  }
  return { handoffRefusals: 0, handoffEvidence: 'read', refusals };
}

export const planningPlanMeasurer: Measurer<{ planning: PlanNumbers }> = {
  id: 'planning.plan',
  fields: ['planning'],
  measure({ timing, records }) {
    const rows = planningRows(timing.rows);
    const planner = rows.filter((row) => row.activityType === PLANNER);
    const reviewers = rows.filter((row) => isPlanReviewer(row.activityType));
    const plan = payloadOf(lastDelivery(records, PLANNER));
    return {
      planning: {
        wallMs: wallOf(rows),
        // An unpriced step counts as zero here; `unpricedSteps` says how many.
        costUsd: sum(rows, (row) => row.cost?.usd ?? 0),
        tokensIn: sum(rows, (row) => row.tokensInput),
        tokensOut: sum(rows, (row) => row.tokensOutput),
        unpricedSteps: rows.filter((row) => row.cost?.usd === null).length,
        rounds: new Set(reviewers.map((row) => row.cycle)).size,
        plannerRejectedSubmits: sum(planner, (row) => row.rejected),
        reviewerRejectedSubmits: sum(reviewers, (row) => row.rejected),
        verdicts: verdictsOf(records),
        lastVerdict: lastVerdictOf(records),
        phases: plan === null ? null : lengthOf(plan['phases']),
        ...handoffOf(records),
      },
    };
  },
};
