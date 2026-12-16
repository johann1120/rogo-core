import { describe, expect, it } from 'vitest';
import { digestOf } from '../../../src/change-requests/core/structured-contract/budget-continuation-evidence.js';
import { initialBudgetContinuation } from '../../../src/change-requests/core/structured-contract/budget-continuation-state.js';
import { makeCrEvidenceFns } from '../../../src/change-requests/infrastructure/temporal/activities/cr-evidence.js';
import { FakeActivityRecordRepository } from '../../../src/shared/core/ports/__fakes__/FakeActivityRecordRepository.js';
import {
  FakeCrStore,
  seedFakeCrEvidence,
} from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { TestCrEvidence } from '../../_helpers/store-facts.js';

function fixture(kind = 'record_bundle') {
  const store = createInMemoryStore();
  const evidence = new TestCrEvidence(store);
  const owner = {
    workflowId: 'wf',
    changeRequestId: 'cr',
    generation: 1,
    executionEpoch: 3,
    stepKey: 'cr/developer',
    cycle: 4,
    activityType: 'developer',
    activityRecordId: 'record',
    seat: { kind: 'single' as const, key: 'main' },
  };
  const header = {
    sourceId: 'record:submission:1',
    owner,
    contractId: 'developer@1',
    draftRevision: 1,
    segment: 1,
    originalDeadlineAt: Date.now() + 60_000,
  };
  const payload = {
    plannedSteps: [
      { id: 'one', status: 'done' },
      { id: 'two', status: 'not_done' },
    ],
  };
  const body = {
    header,
    payload,
    draft: {
      contractId: 'developer@1',
      submitted: payload,
      budgetContinuation: {
        ...initialBudgetContinuation(owner, header.originalDeadlineAt),
        acceptedRevision: 1,
        activeSubmissionRevision: 1,
        phase: 'accepted_partial',
        nudges: [{ segment: 1, checkId: 'submit-before-turn-cap', status: 'sent' }],
      },
    },
    report: { secretReport: 'stored outside Temporal' },
    agentSessionId: 'session',
  };
  const digest = digestOf(body);
  const saved = { id: 'partial' };
  seedFakeCrEvidence(store, 'cr', {
    id: saved.id,
    generation: 1,
    key: 'continuation:record:submission:1',
    createdAt: '2026-10-23T12:00:00Z',
    kind,
    payload: { purpose: 'budget_partial', version: 1, ...body, digest },
  });
  const source = { ...header, partialRef: { kind: 'record_bundle' as const, id: saved.id } };
  const activities = makeCrEvidenceFns({
    crEvidence: evidence,
    activityRecords: new FakeActivityRecordRepository(store),
    crStore: new FakeCrStore(store),
  });
  const fn = activities.loadContinuationSourceHeaderFn.bind(activities);
  return { fn, source, header, digest, evidence };
}
describe('bounded continuation source header activity', () => {
  it('returns only a verified immutable source header and digest', async () => {
    const f = fixture();
    const loaded = await f.fn({ source: f.source, maxBytes: 100_000, correlationId: 'corr' });
    expect(loaded).toEqual({ header: f.header, digest: f.digest });
    expect(JSON.stringify(loaded)).not.toContain('secretReport');
    expect(JSON.stringify(loaded)).not.toContain('plannedSteps');
  });
  it('rejects the wrong stored kind without retrying authority errors', async () => {
    const f = fixture('event');
    await expect(
      f.fn({ source: f.source, maxBytes: 100_000, correlationId: 'corr' }),
    ).rejects.toMatchObject({ type: 'BudgetContinuationUnavailableError', nonRetryable: true });
  });
  it('rejects a different evidence ID even if the payload might match', async () => {
    const f = fixture();
    await expect(
      f.fn({
        source: { ...f.source, partialRef: { kind: 'record_bundle', id: 'foreign' } },
        maxBytes: 100_000,
        correlationId: 'corr',
      }),
    ).rejects.toMatchObject({ type: 'BudgetContinuationUnavailableError', nonRetryable: true });
  });
  it('enforces frozen byte bounds and exact accepted source header', async () => {
    const f = fixture();
    await expect(
      f.fn({ source: f.source, maxBytes: 10, correlationId: 'corr' }),
    ).rejects.toMatchObject({ nonRetryable: true });
    await expect(
      f.fn({
        source: { ...f.source, originalDeadlineAt: f.source.originalDeadlineAt + 1 },
        maxBytes: 100_000,
        correlationId: 'corr',
      }),
    ).rejects.toMatchObject({ type: 'BudgetContinuationUnavailableError', nonRetryable: true });
  });
});
