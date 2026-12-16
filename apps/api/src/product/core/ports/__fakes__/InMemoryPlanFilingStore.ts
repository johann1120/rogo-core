// Plan filings in memory, one per plan identity as the Prisma store's unique key keeps them.

import { randomUUID } from 'node:crypto';
import { ProductError } from '../../subjects/errors.js';

import type {
  CurrentPlanFilingRecord,
  IPlanFilingStore,
  PlanFiled,
  PlanFilingKey,
  PlanFilingRecord,
} from '../PlanFilingStore.port.js';

const keyOf = (key: PlanFilingKey): string =>
  JSON.stringify([key.customerId, key.repositoryId, key.planPath, key.digest]);

export class InMemoryPlanFilingStore implements IPlanFilingStore {
  readonly records = new Map<string, PlanFilingRecord>();

  reserve(
    input: PlanFilingKey & { checkId: string; by: string },
  ): Promise<{ filing: CurrentPlanFilingRecord; reserved: boolean }> {
    const legacy = [...this.records.values()].filter(
      (row) =>
        row.customerId === input.customerId && row.status === 'filing' && row.formatVersion === 1,
    );
    if (legacy.length > 0)
      return Promise.reject(
        new ProductError(
          'PLAN_CHANGED',
          'Finish legacy filing reservations with the retained pre-cutover build before filing new plans',
          { filings: legacy.map((row) => row.id) },
        ),
      );
    const key = keyOf(input);
    const kept = this.records.get(key);
    if (kept !== undefined) {
      if (kept.formatVersion !== 2)
        return Promise.reject(
          new ProductError('PLAN_CHANGED', 'A legacy filing is readable as history only'),
        );
      return Promise.resolve({ filing: structuredClone(kept), reserved: false });
    }
    const filing: CurrentPlanFilingRecord = {
      formatVersion: 2,
      id: randomUUID(),
      customerId: input.customerId,
      repositoryId: input.repositoryId,
      planPath: input.planPath,
      digest: input.digest,
      checkId: input.checkId,
      by: input.by,
      status: 'filing',
      filed: null,
      createdAt: new Date().toISOString(),
      filedAt: null,
    };
    this.records.set(key, filing);
    return Promise.resolve({ filing: structuredClone(filing), reserved: true });
  }

  complete(
    customerId: string,
    filingId: string,
    filed: PlanFiled,
  ): Promise<{ filing: CurrentPlanFilingRecord; completed: boolean }> {
    const entry = [...this.records.entries()].find(
      ([, r]) => r.id === filingId && r.customerId === customerId,
    );
    if (entry === undefined) return Promise.reject(new Error(`no filing ${filingId}`));
    const [key, record] = entry;
    if (record.formatVersion !== 2)
      return Promise.reject(
        new ProductError(
          'PLAN_CHANGED',
          'Finish this legacy filing with the retained pre-cutover build',
        ),
      );
    if (record.status === 'filed') {
      return Promise.resolve({ filing: structuredClone(record), completed: false });
    }
    const done: CurrentPlanFilingRecord = {
      ...record,
      status: 'filed',
      filed: structuredClone(filed),
      filedAt: new Date().toISOString(),
    };
    this.records.set(key, done);
    return Promise.resolve({ filing: structuredClone(done), completed: true });
  }

  unfinished(customerId?: string): Promise<PlanFilingRecord[]> {
    return Promise.resolve(
      [...this.records.values()]
        .filter(
          (row) =>
            row.status === 'filing' && (customerId === undefined || row.customerId === customerId),
        )
        .map((row) => structuredClone(row)),
    );
  }

  ofPlan(customerId: string, repositoryId: string, planPath: string): Promise<PlanFilingRecord[]> {
    return Promise.resolve(
      [...this.records.values()]
        .filter(
          (r) =>
            r.customerId === customerId &&
            r.repositoryId === repositoryId &&
            r.planPath === planPath,
        )
        .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((r) => structuredClone(r)),
    );
  }
}
