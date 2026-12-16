import type { ActivityRecordRow } from '../../../../change-requests/core/domain/activity-record.js';
import type {
  IActivityRecordRepository,
  NewActivityRecord,
  RestoredRunHistory,
} from '../../../../change-requests/core/ports/ActivityRecordRepository.port.js';
import { viewRunsOf } from '../../../../change-requests/core/run-history/cr-store-runs.js';
import { assertRestorable } from '../../../../change-requests/core/seeds/run-history.js';

import { applyFakeCrChange } from './FakeCrStore.js';
import { placeFakeRecord } from './fake-cr-runs.js';
import { fakeUuid, type InMemoryStore } from './store.js';

export class FakeActivityRecordRepository implements IActivityRecordRepository {
  // A restored seed's runs, steps and rounds go into its change request's CR store document
  // (`runsRestored`, one-cr-store 6.1), as the Postgres adapter writes them; a placed record's
  // placement goes beside it, as `attempts.start` keeps one.
  constructor(private readonly store: InMemoryStore) {}

  listForChangeRequest(changeRequestId: string): Promise<ActivityRecordRow[]> {
    return Promise.resolve(
      [...this.store.activityRecords.values()]
        .filter((r) => r.changeRequestId === changeRequestId)
        .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
    );
  }

  insertMany(
    rows: readonly NewActivityRecord[],
    history?: RestoredRunHistory,
  ): Promise<ActivityRecordRow[]> {
    try {
      if (history !== undefined) this.restore(rows, history);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    for (const row of rows) {
      if (row.id !== undefined && this.store.activityRecords.has(row.id))
        return Promise.reject(new Error('Activity record identity already exists'));
      const round = row.placement?.roundId;
      if (round !== undefined && !this.hasRound(row.changeRequestId, round))
        return Promise.reject(new Error('Activity record placed in a round that does not exist'));
    }
    const now = new Date();
    const inserted = rows.map(({ placement, ...r }) => {
      const row: ActivityRecordRow = {
        ...r,
        id: r.id ?? fakeUuid(),
        runId: placement?.runId ?? null,
        createdAt: now,
        updatedAt: now,
      };
      this.store.activityRecords.set(row.id, row);
      if (placement != null) placeFakeRecord(this.store, row.id, placement);
      return row;
    });
    return Promise.resolve(inserted);
  }

  private hasRound(crId: string, roundId: string): boolean {
    return (this.store.crDocuments.get(crId)?.view.runs ?? []).some((run) =>
      run.steps.some((step) => step.rounds.some((round) => round.id === roundId)),
    );
  }

  private restore(rows: readonly NewActivityRecord[], history: RestoredRunHistory): void {
    assertRestorable(rows, history);
    const crId = history.runs[0]?.changeRequestId ?? rows[0]?.changeRequestId;
    const row = crId === undefined ? undefined : this.store.crDocuments.get(crId);
    if (crId === undefined || row === undefined || history.runs.length === 0) return;
    applyFakeCrChange(
      this.store,
      crId,
      {
        generation: row.generation,
        version: row.version,
        opId: `runs:restored:${history.runs.map((run) => run.id).join(',')}`,
      },
      { kind: 'runsRestored', runs: viewRunsOf(history), currentRunId: history.currentRunId },
    );
  }
}
