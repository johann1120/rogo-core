// A writing run that fails over goes back to the draft its attempt found
// (_plans/subscription-fallback/design.md, D6, Q10): the host wraps the executor's file restore so
// the persisted draft and the session's in-memory one are put back too — the files and the draft
// the next link's tools read agree. The draft rebuilds by REPLACING what it held.

import { afterEach, describe, expect, it } from 'vitest';
import type {
  IHeadlessAgentRunner,
  RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  createHeadlessHost,
  noRun,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import { DraftState } from '../../../src/change-requests/core/structured-contract/draft-state.js';
import type { ObtainInput } from '../../../src/change-requests/core/structured-contract/index.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

afterEach(() => {
  resetArtifactPersister();
});

describe('the draft', () => {
  it('rebuilds by replacing what it held, and empties on no draft', () => {
    const state = new DraftState<unknown>('developer@1');
    state.hydrate({
      shape: 'structured_draft',
      contractId: 'developer@1',
      toolCalls: [{ tool: 'report_step', input: { step: 'a' } }],
    });
    state.recordToolCall('report_step', { step: 'b' });
    state.hydrate({
      shape: 'structured_draft',
      contractId: 'developer@1',
      toolCalls: [{ tool: 'report_step', input: { step: 'a' } }],
    });
    expect(state.toolCalls()).toEqual([{ tool: 'report_step', input: { step: 'a' } }]);
    state.hydrate(null);
    expect(state.toolCalls()).toEqual([]);
  });
});

describe('a writing run that fails over', () => {
  it('puts the files back, then the persisted and in-memory draft as the attempt found them', async () => {
    const store = createInMemoryStore();
    const persister = new FakeArtifactPersister(store);
    registerArtifactPersister(persister);
    const now = new Date('2026-10-03T00:00:00.000Z');
    store.activityRecords.set('rec-1', {
      id: 'rec-1',
      changeRequestId: 'cr-1',
      phaseId: null,
      activityType: 'developer',
      agentId: null,
      status: 'in_progress',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: {},
      outputData: null,
      errorMessage: null,
      correlationId: 'c',
      deliveredSha: null,
      startedAt: now,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    const state = new DraftState<unknown>('developer@1');
    const order: string[] = [];
    // The gate's part: the failed attempt reports a step, then the run fails
    // over and the restore it was handed runs.
    const runner: IHeadlessAgentRunner = {
      async run(params): Promise<RunResult> {
        state.recordToolCall('report_step', { step: 'half-done' });
        await persister.mergeOutputData('rec-1', state.draftPatch());
        await params.subscription?.restoreWorkspace?.();
        return noRun();
      },
    };
    const host = createHeadlessHost(runner, {
      prompt: 'go',
      cwd: '/w',
      model: 'm',
      authMode: 'subscription',
      subscription: {
        holder: 'rec-1',
        restoreWorkspace: () => {
          order.push('files');
          return Promise.resolve();
        },
      },
    });
    const input = {
      spec: {
        contract: { serverName: 'developer', submitTool: 'submit_file_changes' },
        activityRole: 'coder',
      },
      context: { activityType: 'developer', activityRecordId: 'rec-1' },
      gateContext: {},
      outputSchema: '',
      session: {
        sessionTools: { serverName: 'developer', tools: [] },
        tools: [],
        allowedTools: [],
        disallowedTools: [],
        state,
      },
    } as unknown as ObtainInput;

    await host.obtainSubmission(input);

    expect(order).toEqual(['files']);
    expect(state.toolCalls()).toEqual([]);
    expect(store.activityRecords.get('rec-1')?.outputData).toMatchObject({ toolCalls: [] });
  });
});
