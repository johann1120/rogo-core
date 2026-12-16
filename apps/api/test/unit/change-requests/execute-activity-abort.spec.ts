// Architecture-review Phase 5 — cancellation is real, end to end:
//
//   Temporal cancellationSignal → executeActivityFn's AbortController
//     → IActivityExecutor.execute(input, { signal })
//     → AgentContext.signal
//     → RunParams.signal
//     → ClaudeAgentSdkRunner binds it to the SDK's abortController (subprocess dies)
//     → the run rejects `activity cancelled`, the record is `failed`, never success.
//
// Every link from the executor on is proved here on fakes: a stub SDK module, a stub Prisma
// client, and the in-memory port fakes. No Temporal worker, no SDK package. The first link,
// executeActivityFn's signal and its heartbeat timer, is execute-activity-interrupted.spec.ts's
// and execute-activity-heartbeat.spec.ts's.

import type { PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentContext, AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import { getAgentFactory } from '../../../src/agent-execution/core/ports/AgentFactory.port.js';
import type { RunParams } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { ClaudeAgentSdkRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeAgentSdkRunner.js';
import type {
  SdkMessage,
  SdkModule,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import { ActivityCancelledError } from '../../../src/change-requests/core/domain/cancellation.js';
import { getLogger } from '../../../src/logger.js';
import type { FakeAgentFactory } from '../../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import { FakeEventPublisher } from '../../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import { fakeUuid } from '../../../src/shared/core/ports/__fakes__/store.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import { executorOver } from '../../_helpers/executor-over.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

const RUN_PARAMS: RunParams = {
  prompt: 'do the thing',
  cwd: '/data/wt/cr-1',
  model: 'claude-sonnet-4-5',
  authMode: 'subscription',
};

const INIT: SdkMessage = { type: 'system', subtype: 'init', session_id: 'sdk-1', model: 'm' };

// Rejects with the DOMException-shaped AbortError the real SDK surfaces when it
// kills the subprocess — as soon as `signal` fires (or at once if it already has).
function rejectOnAbort(signal: AbortSignal): Promise<never> {
  return new Promise<never>((_, reject) => {
    const fail = (): void => {
      reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }));
    };
    if (signal.aborted) fail();
    else signal.addEventListener('abort', fail, { once: true });
  });
}

const recordRow = (id: string): { id: string; attemptNumber: number } => ({ id, attemptNumber: 1 });

// A stub SDK whose query() hangs after `init` until its abortController fires,
// then throws the DOMException-shaped AbortError the real SDK surfaces when it
// kills the subprocess. `captured` is the controller the runner handed in.
function stubSdk(behaviour: 'hang-until-abort' | 'complete'): {
  sdk: SdkModule;
  captured: () => AbortController | undefined;
} {
  let captured: AbortController | undefined;
  const sdk: SdkModule = {
    query: ({ options }) => {
      const ac = options['abortController'];
      if (!(ac instanceof AbortController)) throw new Error('runner passed no abortController');
      captured = ac;
      return {
        async *[Symbol.asyncIterator](): AsyncGenerator<SdkMessage> {
          yield INIT;
          if (behaviour === 'complete') {
            yield { type: 'result', subtype: 'success', result: 'done', num_turns: 1 };
            return;
          }
          await rejectOnAbort(ac.signal);
        },
        interrupt: () => Promise.resolve(),
        streamInput: () => Promise.resolve(),
      };
    },
    createSdkMcpServer: () => ({}),
    tool: () => ({}),
  };
  return { sdk, captured: () => captured };
}

async function until(pred: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !pred(); i += 1) {
    await new Promise((r) => setTimeout(r, 1));
  }
  if (!pred()) throw new Error('condition never held');
}

describe('ClaudeAgentSdkRunner — activity signal → SDK abortController', () => {
  let savedKey: string | undefined;
  beforeEach(() => {
    savedKey = process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    process.env['CLAUDE_CODE_OAUTH_TOKEN'] = 'test-token';
  });
  afterEach(() => {
    if (savedKey === undefined) delete process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    else process.env['CLAUDE_CODE_OAUTH_TOKEN'] = savedKey;
  });

  it('aborting params.signal aborts the SDK controller and the run rejects `activity cancelled`', async () => {
    const { sdk, captured } = stubSdk('hang-until-abort');
    const runner = new ClaudeAgentSdkRunner(getLogger(), () => Promise.resolve(sdk));
    const ac = new AbortController();

    const run = runner.run({ ...RUN_PARAMS, signal: ac.signal });
    await until(() => captured() !== undefined);
    expect(captured()?.signal.aborted).toBe(false);

    ac.abort(new ActivityCancelledError());

    await expect(run).rejects.toThrow('activity cancelled');
    await expect(run).rejects.toBeInstanceOf(ActivityCancelledError);
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(captured()?.signal.aborted).toBe(true);
  });

  it('a signal already aborted before run() aborts the SDK controller up front', async () => {
    const { sdk, captured } = stubSdk('hang-until-abort');
    const runner = new ClaudeAgentSdkRunner(getLogger(), () => Promise.resolve(sdk));
    const ac = new AbortController();
    ac.abort();

    await expect(runner.run({ ...RUN_PARAMS, signal: ac.signal })).rejects.toThrow(
      'activity cancelled',
    );
    expect(captured()?.signal.aborted).toBe(true);
  });

  it('a run that completes before any abort resolves normally (no signal, no abort)', async () => {
    const { sdk, captured } = stubSdk('complete');
    const runner = new ClaudeAgentSdkRunner(getLogger(), () => Promise.resolve(sdk));

    const result = await runner.run(RUN_PARAMS);

    expect(result.finalText).toBe('done');
    expect(result.stopReason).toBe('end_turn');
    expect(captured()?.signal.aborted).toBe(false);
  });
});

// ── Real ActivityExecutor over a stub Prisma + the in-memory port fakes ─────

interface RecordUpdate {
  where: { id: string };
  data: { status?: string; errorMessage?: string | null };
}

function stubPrisma(): { prisma: PrismaClient; updates: RecordUpdate[] } {
  const updates: RecordUpdate[] = [];
  const prisma = {
    activityRecord: {
      create: ({ data }: { data: { id: string } }) => Promise.resolve(recordRow(data.id)),
      upsert: ({ where }: { where: { id: string } }) => Promise.resolve(recordRow(where.id)),
      update: (args: RecordUpdate) => {
        updates.push(args);
        return Promise.resolve(recordRow(args.where.id));
      },
    },
  } as unknown as PrismaClient;
  return { prisma, updates };
}

async function seedCr(): Promise<{ id: string; correlationId: string }> {
  const cr = await createCrWithBranch(
    {
      repositoryId: TEST_IDS.repositoryId,
      title: 'Add health probe',
      requirements: '# Add /health\n\nReturn 200.\n',
    },
    'tester',
  );
  return { id: cr.id, correlationId: `corr_${fakeUuid()}` };
}

// An agent that captures the context it was handed, then either throws or
// resolves — so the executor's own success/failure paths are exercised with
// the smallest Prisma surface (create/upsert + update).
function captureAgent(outcome: 'throw' | 'succeed'): { seen: () => AgentContext | undefined } {
  let seen: AgentContext | undefined;
  // The seeded solution_architect agent is type 'null'; override its creator.
  (getAgentFactory() as FakeAgentFactory).registerCreator('null', () => ({
    execute: (ctx): Promise<AgentResult> => {
      seen = ctx;
      if (outcome === 'throw') return Promise.reject(new Error('stop here'));
      return Promise.resolve({
        status: 'success',
        outputData: { shape: 'auto_approved', summary: 's', reason: 'r' },
        artifacts: [],
      });
    },
  }));
  return { seen: () => seen };
}

describe('ActivityExecutor — opts.signal rides onto AgentContext.signal', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('hands the agent the very same AbortSignal it was given', async () => {
    const { id, correlationId } = await seedCr();
    const { prisma } = stubPrisma();
    const executor = executorOver(new FakeEventPublisher(harness.store), prisma);
    const agent = captureAgent('throw');
    const ac = new AbortController();

    await expect(
      executor.execute(
        { correlationId, activityType: 'solution_architect', changeRequestId: id },
        { signal: ac.signal },
      ),
    ).rejects.toThrow('stop here');

    expect(agent.seen()?.signal).toBe(ac.signal);
  });

  it('leaves AgentContext.signal undefined when no options are passed (non-activity caller)', async () => {
    const { id, correlationId } = await seedCr();
    const { prisma } = stubPrisma();
    const executor = executorOver(new FakeEventPublisher(harness.store), prisma);
    const agent = captureAgent('throw');

    await expect(
      executor.execute({ correlationId, activityType: 'solution_architect', changeRequestId: id }),
    ).rejects.toThrow('stop here');

    expect(agent.seen()).toBeDefined();
    expect(agent.seen()?.signal).toBeUndefined();
  });

  it('records the run `failed` with `activity cancelled` and rethrows when the agent throws the cancellation', async () => {
    const { id, correlationId } = await seedCr();
    const { prisma, updates } = stubPrisma();
    const executor = executorOver(new FakeEventPublisher(harness.store), prisma);
    const ac = new AbortController();
    // Honours the signal the way the SDK runner does: an already-aborted
    // signal rejects at once, a live one rejects when it fires.
    (getAgentFactory() as FakeAgentFactory).registerCreator('null', () => ({
      execute: (ctx): Promise<AgentResult> =>
        new Promise((_, reject) => {
          const cancel = (): void => {
            reject(new ActivityCancelledError());
          };
          if (ctx.signal?.aborted) cancel();
          else ctx.signal?.addEventListener('abort', cancel, { once: true });
        }),
    }));

    const run = executor.execute(
      { correlationId, activityType: 'solution_architect', changeRequestId: id },
      { signal: ac.signal },
    );
    ac.abort();

    await expect(run).rejects.toBeInstanceOf(ActivityCancelledError);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.data).toMatchObject({
      status: 'failed',
      errorMessage: 'activity cancelled',
    });
  });

  it('never records success for a result that lands after the signal aborted', async () => {
    const { id, correlationId } = await seedCr();
    const { prisma, updates } = stubPrisma();
    const executor = executorOver(new FakeEventPublisher(harness.store), prisma);
    const ac = new AbortController();
    // An agent that ignores the signal and returns success anyway (a race, or
    // an agent type that does not honour AgentContext.signal).
    const agent = captureAgent('succeed');
    ac.abort();

    await expect(
      executor.execute(
        { correlationId, activityType: 'solution_architect', changeRequestId: id },
        { signal: ac.signal },
      ),
    ).rejects.toThrow('activity cancelled');

    expect(agent.seen()?.signal).toBe(ac.signal);
    expect(updates.map((u) => u.data.status)).toEqual(['failed']);
    expect(updates[0]?.data.errorMessage).toBe('activity cancelled');
  });
});
