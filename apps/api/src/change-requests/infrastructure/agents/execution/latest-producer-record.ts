// The producer's published delivery: the latest successful record of the producing activity
// in this change request and phase, by `completedAt` desc. A panel member's
// record is never it (_plans/review-panels.md, 3.6): a panel's producer is its
// consolidator, whose record carries the step's output.
//
// Read through the CR store's attempts (`ICrAttempts.find`, one-cr-store 10.1): an infrastructure
// layer reaches another only through a core port (`infrastructure-layers-via-ports`). The store
// filters a panel member's record out NULL-safe (`notPanelMember`), proven on Postgres by
// test/e2e/change-requests/latest-producer-record.e2e.spec.ts.

import { currentRunScopeFromHistory } from '../../../core/domain/run-history-scope.js';
import type { ICrAttempts } from '../../../core/ports/CrStore.port.js';

export interface ProducerRecordQuery {
  changeRequestId: string;
  // Null for a CR-level step: only CR-level records are read then.
  phaseId: string | null;
  activityType: string;
}

// Null when there is no such record. Only the current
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
