import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '../../scripts/activity-bench/invoke.js';
import { ActivityExecutor } from '../../src/change-requests/infrastructure/agents/execution/activity-executor.js';
import { FakeEventPublisher } from '../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import { fakeUuid } from '../../src/shared/core/ports/__fakes__/store.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(() => {
  resetAllPorts();
});
it('invokes exactly one real executor activity and never advances the workflow', async () => {
  const { store } = buildTestApp();
  const cr = await createCrWithBranch(
    { repositoryId: TEST_IDS.repositoryId, title: 'replay', requirements: 'fixture' },
    'tester',
  );
  const input = {
    activityType: 'solution_architect',
    changeRequestId: cr.id,
    correlationId: fakeUuid(),
  };
  const executor = new ActivityExecutor(new FakeEventPublisher(store));
  const spy = vi.spyOn(executor, 'execute');
  const result = await invoke(executor, input, new AbortController().signal, vi.fn(), true);
  expect(result.status).toBe('success');
  expect(result.responses).toEqual([]);
  expect(spy).toHaveBeenCalledTimes(1);
  expect(store.activityRecords.size).toBe(1);
  const stop = new AbortController();
  stop.abort();
  await expect(invoke(executor, input, stop.signal, vi.fn(), true)).rejects.toThrow();
  expect(spy).toHaveBeenCalledTimes(1);
});
it('retains failed checks and unpriced usage when a submission completed', async () => {
  const output = {
    shape: 'raw' as const,
    summary: 'done',
    rawOutput: 'result',
    checks: [{ status: 'failed' }],
  };
  const result = await invoke(
    {
      execute: () =>
        Promise.resolve({
          activityRecordId: fakeUuid(),
          result: {
            status: 'success',
            outputData: output,
            artifacts: [],
            session: { estimatedCost: null, answeredModel: 'fallback' },
          },
        }),
    },
    { activityType: 'developer', changeRequestId: fakeUuid(), correlationId: fakeUuid() },
    new AbortController().signal,
    vi.fn(),
    false,
  );
  expect(result).toMatchObject({ status: 'success', cost: null, actual: 'fallback', output });
});
