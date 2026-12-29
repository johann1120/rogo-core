// Plan checks in memory, kept once per key as the Prisma store's unique key does.

import { randomUUID } from 'node:crypto';
import { ProductError } from '../../subjects/errors.js';

import type {
  CurrentPlanCheckRecord,
  IPlanCheckStore,
  PlanCheckKeep,
  PlanCheckKey,
  PlanCheckOwner,
  PlanCheckRecord,
} from '../PlanCheckStore.port.js';

const keyOf = (key: PlanCheckKey): string =>
  JSON.stringify([key.customerId, key.repositoryId, key.planPath, key.digest, key.contextDigest]);

export class InMemoryPlanCheckStore implements IPlanCheckStore {
  readonly records = new Map<string, PlanCheckRecord>();

  find(key: PlanCheckKey): Promise<PlanCheckRecord | null> {
    const record = this.records.get(keyOf(key));
    return Promise.resolve(record === undefined ? null : structuredClone(record));
  }

  get(customerId: string, checkId: string): Promise<PlanCheckRecord | null> {
    const record = [...this.records.values()].find(
      (r) => r.id === checkId && r.customerId === customerId,
    );
    return Promise.resolve(record === undefined ? null : structuredClone(record));
  }

  ownerOf(checkId: string): Promise<PlanCheckOwner | null> {
    const record = [...this.records.values()].find((r) => r.id === checkId);
    if (record === undefined) return Promise.resolve(null);
    return Promise.resolve({
      customerId: record.customerId,
      projectId: record.formatVersion === 2 ? record.scope.projectId : null,
    });
  }

  keep(check: PlanCheckKeep): Promise<CurrentPlanCheckRecord> {
    const key = keyOf(check);
    const kept = this.records.get(key);
    if (kept !== undefined) {
      if (kept.formatVersion !== 2)
        return Promise.reject(
          new ProductError('PLAN_CHANGED', 'A legacy check is readable as history only'),
        );
      return Promise.resolve(structuredClone(kept));
    }
    const record: CurrentPlanCheckRecord = {
      formatVersion: 2,
      ...structuredClone(check),
      id: randomUUID(),
      createdAt: new Date().toISOString(),
    };
    this.records.set(key, record);
    return Promise.resolve(structuredClone(record));
  }
}
