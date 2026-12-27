import type { Client } from '@temporalio/client';
import { expect, it, vi } from 'vitest';
import { TemporalAskSandbox } from '../../../src/change-requests/infrastructure/temporal/assist-workspace/TemporalAskSandbox.js';
import { askSandboxContract } from '../../port-contracts/ask-workspace/contracts.js';

function fixture() {
  const request = {
    repositoryId: 'repo',
    changeRequestId: 'cr',
    conversationId: 'conv',
    jobId: 'job',
    script: 'test',
    edits: [],
    timeoutMs: 1000,
  };
  const cancel = vi.fn(() => Promise.resolve());
  const start = vi.fn(() =>
    Promise.resolve({
      cancel,
      result: () =>
        Promise.resolve({
          exitCode: 0,
          output: 'ok',
          truncated: false,
          timedOut: false,
          snapshot: { head: 'head', tree: 'tree' },
          copyMs: 1,
          changes: [],
        }),
    }),
  );
  const subject = new TemporalAskSandbox(
    { workflow: { start } } as unknown as Client,
    'test-queue',
  );
  return { subject, request, start, cancel };
}
askSandboxContract('Temporal adapter', () => Promise.resolve(fixture()));
it('sends only the narrow request to the worker workflow and keeps its queue/job identity', async () => {
  const f = fixture();
  await f.subject.run(f.request);
  expect(f.start).toHaveBeenCalledWith(
    'askSandboxWorkflow',
    expect.objectContaining({
      taskQueue: 'test-queue',
      workflowId: 'ask-sandbox-job',
      args: [f.request],
    }),
  );
  expect(f.cancel).not.toHaveBeenCalled();
});
