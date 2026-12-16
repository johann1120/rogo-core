// An executor spec's Prisma, as the CR store's (one-cr-store 5.2): the executor writes its attempts
// through `ICrStore.attempts`, so a spec that hands it a Prisma (a stub recording each call, or a
// harness client) registers the real `PrismaCrStore`'s attempts over that same Prisma — the attempt
// writes land where the spec reads them, through the store's adapter as in production. The rest of
// the store — the document (its runs and phases, 6.1, 6.2, its records, evidence, inputs, leases),
// its index — stays in memory: `others` when the spec passes it, else the one the spec already
// wired (the harness's), or a fresh one; `attempts.start` checks against it.

import type { PrismaClient } from '@prisma/client';

import { getActivityRecordRepository } from '../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import {
  getCrStore,
  type ICrStore,
  registerCrStore,
} from '../../src/change-requests/core/ports/CrStore.port.js';
import { PrismaCrStore } from '../../src/change-requests/infrastructure/data/prisma/PrismaCrStore.js';
import { FakeBlobStore } from '../../src/shared/core/ports/__fakes__/FakeBlobStore.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

import { TestCrStore } from './store-runs.js';

function wiredStore(): ICrStore {
  try {
    return getCrStore();
  } catch {
    return new TestCrStore(createInMemoryStore(), 'any');
  }
}

export function attemptsThrough<P>(prisma: P, others?: ICrStore): P {
  const base = others ?? wiredStore();
  const attempts = new PrismaCrStore(prisma as unknown as PrismaClient, {
    records: getActivityRecordRepository,
    blobs: new FakeBlobStore() as never,
    readView: async (crId) => (await base.read(crId))?.view ?? null,
  }).attempts;
  registerCrStore({
    read: (crId) => base.read(crId),
    readMany: (crIds) => base.readMany(crIds),
    apply: (crId, fence, change) => base.apply(crId, fence, change),
    applyChanges: (crId, fence, changes) => base.applyChanges(crId, fence, changes),
    progressOf: (crIds) => base.progressOf(crIds),
    applyIn: (tx, crId, opId, change) => base.applyIn(tx, crId, opId, change),
    attempts,
    documents: base.documents,
    index: base.index,
    evidence: base.evidence,
    leases: base.leases,
    transcripts: base.transcripts,
    outbox: base.outbox,
    decisions: base.decisions,
  });
  return prisma;
}
