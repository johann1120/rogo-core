// The in-memory known-fact store: what every spec stands on, held to the same contract as the
// Prisma store (`test/port-contracts/KnownFactStore.contract.ts`).

import { randomUUID } from 'node:crypto';

import {
  type KnownFactIdentity,
  type KnownFactRecord,
  sameIdentity,
} from '../../known-facts/fact.js';
import {
  type IKnownFactStore,
  KnownFactIdentityTakenError,
  type KnownFactQuery,
  type NewKnownFact,
} from '../KnownFacts.port.js';

export class InMemoryKnownFactStore implements IKnownFactStore {
  private readonly rows: KnownFactRecord[] = [];

  insertIfAbsent(fact: NewKnownFact): Promise<{ fact: KnownFactRecord; created: boolean }> {
    const there = this.rows.find((row) => sameIdentity(row, fact));
    if (there !== undefined)
      return Promise.resolve({ fact: structuredClone(there), created: false });
    const row: KnownFactRecord = { ...structuredClone(fact), id: randomUUID(), version: 1 };
    this.rows.push(row);
    return Promise.resolve({ fact: structuredClone(row), created: true });
  }

  byId(id: string): Promise<KnownFactRecord | null> {
    const row = this.rows.find((candidate) => candidate.id === id);
    return Promise.resolve(row === undefined ? null : structuredClone(row));
  }

  byIdentity(identity: KnownFactIdentity): Promise<KnownFactRecord | null> {
    const row = this.rows.find((candidate) => sameIdentity(candidate, identity));
    return Promise.resolve(row === undefined ? null : structuredClone(row));
  }

  list(query: KnownFactQuery): Promise<KnownFactRecord[]> {
    return Promise.resolve(
      this.rows.filter((row) => matches(row, query)).map((row) => structuredClone(row)),
    );
  }

  replace(next: KnownFactRecord, expectedVersion: number): Promise<boolean> {
    const at = this.rows.findIndex((row) => row.id === next.id);
    const stored = this.rows.at(at);
    if (at === -1 || stored?.version !== expectedVersion) return Promise.resolve(false);
    const clash = this.rows.find((row) => row.id !== next.id && sameIdentity(row, next));
    if (clash !== undefined) return Promise.reject(new KnownFactIdentityTakenError(next));
    this.rows.splice(at, 1, { ...structuredClone(next), version: expectedVersion + 1 });
    return Promise.resolve(true);
  }
}

function matches(row: KnownFactRecord, query: KnownFactQuery): boolean {
  if (query.repositoryId !== undefined && row.repositoryId !== query.repositoryId) return false;
  if (
    query.originChangeRequestId !== undefined &&
    row.origin.changeRequestId !== query.originChangeRequestId
  ) {
    return false;
  }
  if (
    query.flaggedByChangeRequestId !== undefined &&
    row.retirement?.changeRequestId !== query.flaggedByChangeRequestId
  ) {
    return false;
  }
  if (
    query.claimedBy !== undefined &&
    (row.handoff.state !== 'claimed' || row.handoff.changeRequestId !== query.claimedBy)
  ) {
    return false;
  }
  if (query.statuses !== undefined && !query.statuses.includes(row.status)) return false;
  if (query.handoffStates !== undefined && !query.handoffStates.includes(row.handoff.state)) {
    return false;
  }
  return true;
}
