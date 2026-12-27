// The record an independence check reads the producer from (the executor's
// `producerFromRecord`): the latest successful record of the producing activity
// in this change request and phase, by `completedAt` desc. A panel member's
// record is never it (_plans/review-panels.md, 3.6): a panel's producer is its
// consolidator, whose record carries the step's output.
//
// Read through the CR store's attempts (`ICrAttempts.find`, one-cr-store 10.1): an infrastructure
// layer reaches another only through a core port (`infrastructure-layers-via-ports`). The store
// filters a panel member's record out NULL-safe (`notPanelMember`), proven on Postgres by
// test/e2e/change-requests/latest-producer-record.e2e.spec.ts.

import type { ProducerRecordRow } from '../../../core/domain/producer-panel.js';
import { currentRunScopeFromHistory } from '../../../core/domain/run-history-scope.js';
import type { ICrAttempts } from '../../../core/ports/CrStore.port.js';

export interface ProducerRecordQuery {
  changeRequestId: string;
  // Null for a CR-level step: only CR-level records are read then.
  phaseId: string | null;
  activityType: string;
}

// The record's `inputData`; null when there is no such record or it carries none. Only the current
// run's producer (activity-data-model 5.1): an earlier run's producer is not the one this review
// judges, however late it completed.
export async function latestProducerAttempt(
  attempts: Pick<ICrAttempts, 'find'>,
  query: ProducerRecordQuery,
) {
  const scope = await currentRunScopeFromHistory(query.changeRequestId);
  const [record] = await attempts.find({
    crId: query.changeRequestId,
    phaseId: query.phaseId,
    activityType: query.activityType,
    status: 'success',
    notPanelMember: true,
    runScope: { currentRunId: scope.currentRunId, hasRuns: scope.hasRuns },
    orderBy: [{ by: 'completedAt', desc: true }],
    limit: 1,
  });
  return record ?? null;
}

export async function latestProducerRecord(
  attempts: Pick<ICrAttempts, 'find'>,
  query: ProducerRecordQuery,
): Promise<unknown> {
  const attempt = await latestProducerAttempt(attempts, query);
  return attempt?.inputData ?? null;
}

// Every record of the producing activity in this change request and phase, members included —
// what `producerPanelSeats` reads to name every agent that sat on the producer's panel since the
// step's latest redo (_plans/mvp-rework/09-design-panel.md, "Independence"), in the current run
// (activity-data-model 5.1): an earlier run's seats are not this step's.
export async function producerRecords(
  attempts: Pick<ICrAttempts, 'find'>,
  query: ProducerRecordQuery,
): Promise<ProducerRecordRow[]> {
  const scope = await currentRunScopeFromHistory(query.changeRequestId);
  const rows = await attempts.find({
    crId: query.changeRequestId,
    phaseId: query.phaseId,
    activityType: query.activityType,
    runScope: { currentRunId: scope.currentRunId, hasRuns: scope.hasRuns },
    orderBy: [{ by: 'createdAt' }],
  });
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    createdAt: row.createdAt,
    inputData: row.inputData,
    trigger: row.trigger ?? null,
  }));
}
