// The known-fact store (verified-review-cycle 10.0, `_docs/features/known-facts.md`): the facts
// proposed from refuted claims, the person's word on each, the verifier's retirement flags and the
// handoff to the change request that writes `_rogo/facts/<area>.md`. Governance's own table,
// `governance.known_facts` (`PrismaKnownFactStore`); the in-memory store is the fake.
//
// Rows, not rules: every transition is decided by the pure functions in
// `known-facts/transitions.ts` and applied here to the version it was read at (`replace`), so two
// writers never both win. A fact is identified by repository + functional area + fact key; the
// store refuses a second row with the same identity.

import type { KnownFactHandoffState, KnownFactStatus } from '@rogo/api-schemas';

import type { KnownFactIdentity, KnownFactRecord } from '../known-facts/fact.js';

export interface KnownFactQuery {
  repositoryId?: string;
  // Facts proposed from this change request's refutations.
  originChangeRequestId?: string;
  // Facts this change request's run flagged for retirement.
  flaggedByChangeRequestId?: string;
  // Facts this change request holds the write of.
  claimedBy?: string;
  statuses?: readonly KnownFactStatus[];
  handoffStates?: readonly KnownFactHandoffState[];
}

export type NewKnownFact = Omit<KnownFactRecord, 'id' | 'version'>;

export class KnownFactIdentityTakenError extends Error {
  constructor(readonly identity: KnownFactIdentity) {
    super(
      `a known fact ${identity.factKey} is already in ${identity.functionalArea} of repository ${identity.repositoryId}`,
    );
    this.name = 'KnownFactIdentityTakenError';
  }
}

export interface IKnownFactStore {
  // The fact unless one with its identity is there; the stored one either way. Never a duplicate.
  insertIfAbsent(fact: NewKnownFact): Promise<{ fact: KnownFactRecord; created: boolean }>;
  byId(id: string): Promise<KnownFactRecord | null>;
  byIdentity(identity: KnownFactIdentity): Promise<KnownFactRecord | null>;
  // Oldest first.
  list(query: KnownFactQuery): Promise<KnownFactRecord[]>;
  // Writes `next` (its version bumped) when the stored version is still `expectedVersion`; false
  // when it moved on — the caller reads again and decides again. `KnownFactIdentityTakenError`
  // when `next` moved onto another fact's identity.
  replace(next: KnownFactRecord, expectedVersion: number): Promise<boolean>;
}

let _impl: IKnownFactStore | undefined;

export function registerKnownFactStore(impl: IKnownFactStore): void {
  _impl = impl;
}

export function getKnownFactStore(): IKnownFactStore {
  if (!_impl) {
    throw new Error('IKnownFactStore not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

/** The store, or null when none is wired (a unit test's process): no fact is kept or delivered. */
export function findKnownFactStore(): IKnownFactStore | null {
  return _impl ?? null;
}

export function resetKnownFactStore(): void {
  _impl = undefined;
}
