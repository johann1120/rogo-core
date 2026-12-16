// Keep the hermetic executor's durable-output reads faithful to the Prisma adapter.
import { beforeEach, describe, expect, it } from 'vitest';

import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import {
  type ActivityRecordRow,
  createInMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';

const store = createInMemoryStore();
const reader = new FakePriorOutputReader(store);
function record(
  id: string,
  phaseId: string | null,
  hour: number,
  over: Partial<ActivityRecordRow> = {},
): void {
  const date = new Date(`2026-10-22T${String(hour).padStart(2, '0')}:00:00Z`);
  store.activityRecords.set(id, {
    id,
    changeRequestId: 'cr-1',
    phaseId,
    activityType: 'developer',
    agentId: null,
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: { id },
    errorMessage: null,
    correlationId: null,
    startedAt: date,
    completedAt: date,
    createdAt: date,
    updatedAt: date,
    ...over,
  });
}
function phase(id: string, phaseNumber: number): void {
  store.implementationPhases.set(id, {
    id,
    changeRequestId: 'cr-1',
    phaseNumber,
    phaseName: id,
    status: 'in_progress',
    description: null,
    commitSha: null,
  });
}
beforeEach(() => {
  store.activityRecords.clear();
  store.implementationPhases.clear();
  store.supersededPhases.clear();
  reader.clear();
});

describe('store-backed FakePriorOutputReader', () => {
  it('reads each current phase latest success in phase order, excluding other CRs, failures and panel members', async () => {
    phase('p1', 1);
    phase('p2', 2);
    phase('old', 1);
    store.supersededPhases.add('old');
    record('p1-first', 'p1', 10);
    record('p1-latest', 'p1', 11);
    record('p2', 'p2', 10);
    record('old', 'old', 12);
    record('cr-level', null, 12);
    record('failed', 'p1', 12, { status: 'failed' });
    record('member', 'p1', 12, { inputData: { panel: { role: 'member' } } });
    record('another-cr', 'p1', 12, { changeRequestId: 'cr-2' });
    record('another-type', 'p1', 12, { activityType: 'code_review' });
    expect(await reader.latestOutputsPerPhase('cr-1', 'developer')).toEqual([
      { phaseId: 'p1', phaseNumber: 1, recordId: 'p1-latest', output: { id: 'p1-latest' } },
      { phaseId: 'p2', phaseNumber: 2, recordId: 'p2', output: { id: 'p2' } },
    ]);
  });

  it('does not fall back from a latest successful null output to an older delivery', async () => {
    phase('p1', 1);
    record('old', 'p1', 10);
    record('latest', 'p1', 11, { outputData: null });
    expect(await reader.latestOutputsPerPhase('cr-1', 'developer')).toEqual([]);
    expect(await reader.latestOutput('cr-1', 'developer')).toBeNull();
  });

  it('orders equal completion times by creation time and accepts a non-member panel output', async () => {
    phase('p1', 1);
    record('old', 'p1', 10);
    record('consolidator', 'p1', 10, {
      createdAt: new Date('2026-10-22T10:01:00Z'),
      inputData: { panel: { role: 'consolidator' } },
    });
    expect(await reader.latestOutputsPerPhase('cr-1', 'developer')).toEqual([
      { phaseId: 'p1', phaseNumber: 1, recordId: 'consolidator', output: { id: 'consolidator' } },
    ]);
  });

  it('keeps explicit phase and activity overrides while other phases use actual records', async () => {
    phase('p1', 1);
    phase('p2', 2);
    record('real-1', 'p1', 10);
    record('real-2', 'p2', 11);
    reader.setForPhase('cr-1', 'developer', {
      phaseId: 'p1',
      phaseNumber: 1,
      recordId: 'explicit-p1',
      output: { explicit: true },
    });
    reader.set('cr-1', 'developer', { explicit: true });
    expect(await reader.latestOutputsPerPhase('cr-1', 'developer')).toEqual([
      { phaseId: 'p1', phaseNumber: 1, recordId: 'explicit-p1', output: { explicit: true } },
      { phaseId: 'p2', phaseNumber: 2, recordId: 'real-2', output: { id: 'real-2' } },
    ]);
    expect(await reader.latestOutput('cr-1', 'developer')).toEqual({ explicit: true });
    reader.clear();
    expect(await reader.latestOutput('cr-1', 'developer')).toEqual({ id: 'real-2' });
  });

  it('remains usable without a backing store', async () => {
    const standalone = new FakePriorOutputReader();
    expect(await standalone.latestOutputsPerPhase('cr-1', 'developer')).toEqual([]);
    expect(await standalone.latestOutput('cr-1', 'developer')).toBeNull();
    standalone.setForPhase('cr-1', 'developer', {
      phaseId: 'p1',
      phaseNumber: 1,
      recordId: 'explicit-p1',
      output: { explicit: true },
    });
    expect(await standalone.latestOutputsPerPhase('cr-1', 'developer')).toHaveLength(1);
  });
});
