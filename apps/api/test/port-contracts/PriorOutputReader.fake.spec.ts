// The IPriorOutputReader contract against an in-memory twin — part of `pnpm check`. Its Prisma
// twin is test/e2e/change-requests/prior-output-reader.contract.e2e.spec.ts.
//
// Not against `FakePriorOutputReader`: the integration harness's fake is keyed by (change
// request, activity type) and holds no records, so none of the record cases here can be said to
// it. The twin below is the smallest reader over records that keeps the contract running on every
// `pnpm check`: the Prisma adapter's query, read as Postgres orders it — `completedAt` desc with a
// missing one FIRST, then `createdAt` desc — over every record that is not a panel member's
// (`isPanelMember`, NULL-safe, review-panels 3.6). Per phase, the same order with the first
// record met per phase kept (design-review-convergence 7.6). Only the change request's current
// run, legacy-tolerant (`inCurrentRun`, activity-data-model 5.1).

import { randomUUID } from 'node:crypto';

import { isPanelMember } from '../../src/change-requests/core/domain/activity-panel.js';
import { inCurrentRun } from '../../src/change-requests/core/domain/run-history-scope.js';
import type {
  IPriorOutputReader,
  PhaseOutput,
} from '../../src/change-requests/core/ports/PriorOutputReader.port.js';

import { describePortContract, type SeedActivityRecord } from './PriorOutputReader.contract.js';

class InMemoryPriorOutputReader implements IPriorOutputReader {
  readonly records: (SeedActivityRecord & { id: string; createdAt: Date })[] = [];
  // Each phase's number, as `newPhase` created it.
  readonly phases = new Map<string, number>();
  // `change_requests.current_run_id`, by change request.
  readonly currentRuns = new Map<string, string>();

  latestOutput(
    changeRequestId: string,
    activityType: string,
  ): Promise<Record<string, unknown> | null> {
    return Promise.resolve(objectOutput(this.ordered(changeRequestId, activityType).at(0)));
  }

  latestCrLevelOutput(
    changeRequestId: string,
    activityType: string,
  ): Promise<Record<string, unknown> | null> {
    return Promise.resolve(
      objectOutput(
        this.ordered(changeRequestId, activityType).find((r) => (r.phaseId ?? null) === null),
      ),
    );
  }

  latestOutputsPerPhase(changeRequestId: string, activityType: string): Promise<PhaseOutput[]> {
    const seen = new Set<string>();
    const out: PhaseOutput[] = [];
    for (const record of this.ordered(changeRequestId, activityType)) {
      const phaseId = record.phaseId ?? null;
      if (phaseId === null || seen.has(phaseId)) continue;
      seen.add(phaseId);
      const output = objectOutput(record);
      const phaseNumber = this.phases.get(phaseId);
      if (output !== null && phaseNumber !== undefined)
        out.push({ phaseId, phaseNumber, recordId: record.id, output });
    }
    return Promise.resolve(out.toSorted((a, b) => a.phaseNumber - b.phaseNumber));
  }

  // The Prisma adapter's query: the type's successes that are not a member's, latest first.
  private ordered(
    changeRequestId: string,
    activityType: string,
  ): (SeedActivityRecord & { id: string; createdAt: Date })[] {
    return this.records
      .filter(
        (r) =>
          r.changeRequestId === changeRequestId &&
          r.activityType === activityType &&
          r.status === 'success' &&
          !isPanelMember(r.inputData) &&
          inCurrentRun(r.runId, this.currentRuns.get(changeRequestId) ?? null, false),
      )
      .toSorted(
        (a, b) => byCompletedDescNullsFirst(a, b) || b.createdAt.getTime() - a.createdAt.getTime(),
      );
  }
}

function objectOutput(record: SeedActivityRecord | undefined): Record<string, unknown> | null {
  const output = record?.outputData;
  if (output === null || output === undefined) return null;
  if (typeof output !== 'object' || Array.isArray(output)) return null;
  return output as Record<string, unknown>;
}

// Postgres's `ORDER BY completed_at DESC`: a NULL sorts before every date.
function byCompletedDescNullsFirst(
  a: Pick<SeedActivityRecord, 'completedAt'>,
  b: Pick<SeedActivityRecord, 'completedAt'>,
): number {
  const x = a.completedAt ?? null;
  const y = b.completedAt ?? null;
  if (x === null && y === null) return 0;
  if (x === null) return -1;
  if (y === null) return 1;
  return y.getTime() - x.getTime();
}

describePortContract('in-memory twin', () => {
  const reader = new InMemoryPriorOutputReader();
  return Promise.resolve({
    port: reader,
    newChangeRequest: () => Promise.resolve(randomUUID()),
    newPhase: (_changeRequestId, phaseNumber) => {
      const id = randomUUID();
      reader.phases.set(id, phaseNumber);
      return Promise.resolve(id);
    },
    seedRecord: (record) => {
      const id = randomUUID();
      reader.records.push({ ...record, id, createdAt: record.createdAt ?? new Date() });
      return Promise.resolve(id);
    },
    startRun: (changeRequestId) => {
      const id = randomUUID();
      reader.currentRuns.set(changeRequestId, id);
      return Promise.resolve(id);
    },
    reset: () => {
      reader.records.length = 0;
      reader.phases.clear();
      reader.currentRuns.clear();
      return Promise.resolve();
    },
  });
});
