import { expect, it, vi } from 'vitest';
import type { AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import type { BudgetContinuationOwner } from '../../../src/agent-execution/core/ports/BudgetContinuations.port.js';
import { initialBudgetContinuation } from '../../../src/change-requests/core/structured-contract/budget-continuation-state.js';
import { checkpointContinuationOutput } from '../../../src/change-requests/infrastructure/agents/execution/continuation-checkpoint.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const owner: BudgetContinuationOwner = {
  workflowId: 'wf',
  changeRequestId: 'cr',
  generation: 1,
  executionEpoch: 2,
  stepKey: 'phase-1/implementation',
  cycle: 1,
  activityType: 'developer',
  activityRecordId: 'rec',
  seat: { kind: 'single', key: 'seat' },
};
const failed: AgentResult = {
  status: 'failed',
  outputData: { shape: 'raw', summary: 'stopped', rawOutput: '' },
  artifacts: [],
};

it.each([
  'failed',
  'blocked',
  'waiting',
] as const)('ordinary %s attempts do not read optional continuation drafts', async (status) => {
  const persister = new FakeArtifactPersister(createInMemoryStore());
  const read = vi.spyOn(persister, 'readOutputData');
  const result = { ...failed, status };
  await expect(checkpointContinuationOutput('rec', result, persister)).resolves.toBe(
    result.outputData,
  );
  expect(read).not.toHaveBeenCalled();
});

it('an eligible attempt still fails loudly when its artifact record is missing', async () => {
  const persister = new FakeArtifactPersister(createInMemoryStore());
  await expect(checkpointContinuationOutput('rec', failed, persister, owner)).rejects.toThrow(
    'activity record rec not found',
  );
});

it('the supplied execution owner must name this record before any draft is read', async () => {
  const persister = new FakeArtifactPersister(createInMemoryStore());
  const read = vi.spyOn(persister, 'readOutputData');
  await expect(checkpointContinuationOutput('different', failed, persister, owner)).rejects.toThrow(
    'foreign record',
  );
  expect(read).not.toHaveBeenCalled();
});

it('a stored draft from another epoch cannot authorize its own close checkpoint', async () => {
  const store = createInMemoryStore();
  store.activityRecords.set('rec', {
    id: 'rec',
    changeRequestId: 'cr',
    phaseId: null,
    activityType: 'developer',
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 1,
    inputData: null,
    outputData: {
      budgetContinuation: initialBudgetContinuation(
        { ...owner, executionEpoch: owner.executionEpoch - 1 },
        10_000,
      ),
    },
    errorMessage: null,
    correlationId: 'c',
    startedAt: new Date(),
    completedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await expect(
    checkpointContinuationOutput('rec', failed, new FakeArtifactPersister(store), owner),
  ).rejects.toThrow('foreign owner');
});
