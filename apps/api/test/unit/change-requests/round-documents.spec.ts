import { describe, expect, it, vi } from 'vitest';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import { RoundDocuments } from '../../../src/change-requests/core/review-protocol/round-documents.js';
import type { DocumentProfile } from '../../../src/governance/core/document-driven-governance/profile.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeCrStore } from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const PROFILE: DocumentProfile = {
  schemaVersion: 1,
  profileDigest: 'round-one',
  warnings: [],
  entries: [],
};

function fixture() {
  const memory = createInMemoryStore();
  const now = new Date();
  memory.activityRecords.set('attempt', {
    id: 'attempt',
    changeRequestId: 'cr',
    activityType: 'developer',
    phaseId: null,
    status: 'in_progress',
    attemptNumber: 1,
    maxAttempts: 3,
    agentId: null,
    inputData: {},
    outputData: null,
    errorMessage: null,
    correlationId: null,
    createdAt: now,
    updatedAt: now,
    startedAt: now,
    completedAt: null,
  } satisfies ActivityRecordRow);
  const store = new FakeCrStore(memory);
  return { memory, store, rounds: new RoundDocuments(() => store) };
}

describe('a round owns the documents it first delivered', () => {
  it('a new service and an area-list change cannot change a retry’s profile', async () => {
    const { memory, store, rounds } = fixture();
    const fresh = vi.fn(() => Promise.resolve(structuredClone(PROFILE)));
    const run = { changeRequestId: 'cr', activityRecordId: 'attempt' };
    const profile = await rounds.resolve(run, fresh);
    if (profile === null) throw new Error('missing profile');
    profile.profileDigest = 'consumer mutation';
    await new FakeArtifactPersister(memory).recordDocumentsDelivered('attempt', {
      delivered: [],
      mode: 'fresh',
    });
    const resumed = new RoundDocuments(() => store);
    expect(
      await resumed.resolve(run, () => {
        throw new Error('must not re-resolve changed areas');
      }),
    ).toEqual(PROFILE);
    expect(fresh).toHaveBeenCalledTimes(1);
  });

  it('simultaneous opens share one resolution; a failed resolution can be retried', async () => {
    const { rounds } = fixture();
    const run = { changeRequestId: 'cr', activityRecordId: 'attempt' };
    await expect(
      rounds.resolve(run, () => Promise.reject(new Error('read failed'))),
    ).rejects.toThrow('read failed');
    const fresh = vi.fn(() => Promise.resolve(PROFILE));
    expect(await Promise.all([rounds.resolve(run, fresh), rounds.resolve(run, fresh)])).toEqual([
      PROFILE,
      PROFILE,
    ]);
    expect(fresh).toHaveBeenCalledTimes(1);
  });

  it('a person-answer attempt keeps the seat’s round profile; a new round resolves again', async () => {
    const { memory, rounds } = fixture();
    const row = memory.activityRecords.get('attempt');
    if (row === undefined) throw new Error('missing attempt');
    const place = {
      runId: 'run',
      roundId: 'round-1',
      seatKind: 'single' as const,
      seatKey: 'main',
      stepKey: 'developer',
      run: 1,
      round: 1,
    };
    memory.attemptPlacements.set('attempt', place);
    await rounds.resolve({ changeRequestId: 'cr', activityRecordId: 'attempt' }, () =>
      Promise.resolve(PROFILE),
    );
    memory.activityRecords.set('answered', { ...row, id: 'answered', documentsDelivered: null });
    memory.attemptPlacements.set('answered', place);
    expect(
      await rounds.resolve({ changeRequestId: 'cr', activityRecordId: 'answered' }, () => {
        throw new Error('must keep round');
      }),
    ).toEqual(PROFILE);
    memory.activityRecords.set('next', { ...row, id: 'next', documentsDelivered: null });
    memory.attemptPlacements.set('next', { ...place, roundId: 'round-2', round: 2 });
    const next = { ...PROFILE, profileDigest: 'round-two' };
    expect(
      await rounds.resolve({ changeRequestId: 'cr', activityRecordId: 'next' }, () =>
        Promise.resolve(next),
      ),
    ).toEqual(next);
  });
});
