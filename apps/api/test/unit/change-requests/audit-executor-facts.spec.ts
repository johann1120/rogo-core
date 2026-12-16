// The executor's facts for the CR retrospective (_plans/cr-retro/detailed-design.md §4):
// `step.attempt_started` once the context is gathered (1.3), where its time went on the
// activity slate (1.6), and `git.delivered` after the step's commit (1.8a). The real
// ActivityExecutor over a stub Prisma and the in-memory fakes, as redo-executor.spec.ts runs it.

import type { PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import { getAgentFactory } from '../../../src/agent-execution/core/ports/AgentFactory.port.js';
import { takeActivityCost } from '../../../src/change-requests/core/ports/ActivityCostSlate.port.js';
import type { FakeAgentFactory } from '../../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import { FakeEventPublisher } from '../../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import { fakeUuid } from '../../../src/shared/core/ports/__fakes__/store.js';
import { getGitService } from '../../../src/shared/core/ports/GitService.port.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import { executorOver } from '../../_helpers/executor-over.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

interface Prior {
  id: string;
  status: string;
  startedAt: Date;
  errorMessage: string | null;
  inputData: { stepKey: string };
}

function row(id: string): { id: string; attemptNumber: number } {
  return { id, attemptNumber: 1 };
}

function stubPrisma(prior: Prior[]): PrismaClient {
  return {
    activityRecord: {
      create: (args: { data: { id: string } }) => Promise.resolve(row(args.data.id)),
      upsert: ({ where }: { where: { id: string } }) => Promise.resolve(row(where.id)),
      update: (args: { where: { id: string } }) => Promise.resolve(row(args.where.id)),
      findUnique: () => Promise.resolve({ outputData: null }),
      findMany: () => Promise.resolve(prior),
    },
  } as unknown as PrismaClient;
}

async function seedCr(): Promise<{ id: string; head: string }> {
  const cr = await createCrWithBranch(
    { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
    'tester',
  );
  if (cr.worktreePath === null) throw new Error('no worktree');
  const git = getGitService();
  await git.writeFile(cr.worktreePath, 'src/a.ts', 'export const a = 1;\n');
  const { sha } = await git.commitAll(cr.worktreePath, 'the first commit');
  if (sha === null) throw new Error('nothing committed');
  return { id: cr.id, head: sha };
}

// An agent that commits on the branch, as a step does. `failed` is a result a structured
// step still delivers (its marker file), so the step's commit is made either way.
function committingAgent(status: 'success' | 'failed' = 'success'): void {
  (getAgentFactory() as FakeAgentFactory).registerCreator('null', () => ({
    execute: async (ctx): Promise<AgentResult> => {
      await getGitService().writeFile(ctx.worktreePath, 'src/b.ts', 'export const b = 2;\n');
      await getGitService().commitAll(ctx.worktreePath, 'the step’s own commit');
      return {
        status,
        ...(status === 'failed' && { errorMessage: 'the model gave up' }),
        outputData: { shape: 'auto_approved', summary: 's', reason: 'r' },
        artifacts: [],
      };
    },
  }));
}

describe('the executor’s audit facts', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
    committingAgent();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('the first attempt of a step: first, attempt 1, its timing on the slate', async () => {
    const { id } = await seedCr();
    const executor = executorOver(new FakeEventPublisher(harness.store), stubPrisma([]));
    const recordId = fakeUuid();
    await executor.execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType: 'solution_architect',
      changeRequestId: id,
      recordId,
      stepId: 'design',
    });

    const [started] = harness.audit.ofType('step.attempt_started');
    expect(started).toMatchObject({
      subject: {
        changeRequestId: id,
        activityRecordId: recordId,
        activityType: 'solution_architect',
      },
      payload: {
        stepId: 'design--solution_architect',
        stepKey: 'design--solution_architect/cycle-1',
        cycle: 1,
        attemptOfStep: 1,
        trigger: 'first',
        temporalAttempt: 1,
        priorCommentCount: 0,
      },
    });
    expect(started?.payload).not.toHaveProperty('previousRecordId');

    const timing = takeActivityCost(recordId)?.timing;
    expect(timing).toEqual({
      contextMs: expect.any(Number),
      agentLoopMs: expect.any(Number),
      deliverMs: expect.any(Number),
    });
  });

  it('after a failed record of the same step: resume, naming it and its error', async () => {
    const { id } = await seedCr();
    const prior: Prior = {
      id: 'rec_prev',
      status: 'failed',
      startedAt: new Date(Date.now() - 60_000),
      errorMessage: 'agent exited before calling submit',
      inputData: { stepKey: 'design--solution_architect/cycle-1' },
    };
    const executor = executorOver(new FakeEventPublisher(harness.store), stubPrisma([prior]));
    await executor.execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType: 'solution_architect',
      changeRequestId: id,
      recordId: fakeUuid(),
      stepId: 'design',
      priorComments: [],
    });
    expect(harness.audit.ofType('step.attempt_started')[0]?.payload).toMatchObject({
      attemptOfStep: 2,
      trigger: 'resume',
      previousRecordId: 'rec_prev',
      previousError: 'agent exited before calling submit',
    });
  });

  it("git.delivered names the step's commit and the files it changed since it started", async () => {
    const { id, head } = await seedCr();
    committingAgent('failed');
    const executor = executorOver(new FakeEventPublisher(harness.store), stubPrisma([]));
    const out = await executor.execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType: 'solution_architect',
      changeRequestId: id,
      recordId: fakeUuid(),
      stepId: 'design',
    });
    expect(out.result.status).toBe('failed');
    const delivered = harness.audit.ofType('git.delivered');
    expect(delivered).toHaveLength(1);
    for (const fact of delivered) {
      expect(fact.payload.headAtStart).toBe(head);
      expect(fact.payload.deliveredSha).not.toBe(head);
      // The fake git service's `changedFiles` ignores `from`; the paths are the real one's.
      expect(fact.payload.files.length).toBeGreaterThan(0);
      expect(fact.payload.filesTotal).toBe(fact.payload.files.length);
    }
  });
});
