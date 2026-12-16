// The executor keeps a failure's cause (_plans/cr-diagnosis-finds-the-cause.md 1.4 and 1b.3):
// its catch writes `activity_records.error_detail` — the thrown error's cause chain, innermost
// last, bounded and secret-scrubbed — and a delivered run whose session could not be saved after
// it gets the save failure on its record while the step goes on delivered. A Temporal retry
// clears the last try's detail. The real ActivityExecutor over a stub Prisma that keeps every write.

import type { PrismaClient } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import { getAgentFactory } from '../../../src/agent-execution/core/ports/AgentFactory.port.js';
import {
  SessionAnchorWriteError,
  SessionLeaseLostError,
} from '../../../src/agent-execution/core/ports/SessionLease.port.js';
import {
  noteSessionSaveFailure,
  takeSessionSaveFailure,
} from '../../../src/agent-execution/core/ports/session-save-failures.js';
import { LeaseLostInterruptedError } from '../../../src/change-requests/core/domain/cancellation.js';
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

interface Writes {
  updates: Record<string, unknown>[];
  upserts: { update: Record<string, unknown> }[];
}

const row = (id: string) => ({ id, attemptNumber: 1 });

function stubPrisma(writes: Writes): PrismaClient {
  return {
    activityRecord: {
      create: (args: { data: { id: string } }) => Promise.resolve(row(args.data.id)),
      upsert: (args: { where: { id: string }; update: Record<string, unknown> }) => {
        writes.upserts.push({ update: args.update });
        return Promise.resolve(row(args.where.id));
      },
      update: (args: { where: { id: string }; data: Record<string, unknown> }) => {
        writes.updates.push(args.data);
        return Promise.resolve(row(args.where.id));
      },
      findUnique: () => Promise.resolve({ outputData: null }),
      findMany: () => Promise.resolve([]),
    },
  } as unknown as PrismaClient;
}

function agentDoing(run: () => Promise<AgentResult>): void {
  (getAgentFactory() as FakeAgentFactory).registerCreator('null', () => ({ execute: run }));
}

const STORE_ERROR = 'new row violates check constraint "hosted_sessions_end_reason_known"';

// The chain the driver throws when the continuation could not be saved and the run parks.
function saveFailureChain(): LeaseLostInterruptedError {
  const store = Object.assign(new Error(STORE_ERROR), { code: 'P2010' });
  return new LeaseLostInterruptedError({
    cause: new SessionAnchorWriteError('step:cr:dev', 3, { cause: store }),
  });
}

describe('the executor writes error_detail', () => {
  let harness: TestHarness;
  let writes: Writes;
  let crId: string;
  let recordId: string;

  beforeEach(async () => {
    harness = buildTestApp();
    writes = { updates: [], upserts: [] };
    recordId = fakeUuid();
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
      'tester',
    );
    crId = cr.id;
  });
  afterEach(() => {
    takeSessionSaveFailure(recordId);
    vi.restoreAllMocks();
    resetAllPorts();
  });

  const run = (attempt?: number) =>
    executorOver(new FakeEventPublisher(harness.store), stubPrisma(writes)).execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType: 'solution_architect',
      changeRequestId: crId,
      recordId,
      stepId: 'design',
      ...(attempt !== undefined && { attempt }),
    });

  it('in the catch: the thrown cause chain, outermost first, innermost (the store error) last', async () => {
    agentDoing(() => Promise.reject(saveFailureChain()));
    await expect(run()).rejects.toBeInstanceOf(LeaseLostInterruptedError);
    const failed = writes.updates.find((d) => d['status'] === 'failed');
    expect(failed?.['errorDetail']).toEqual([
      {
        name: 'AbortError',
        message: 'Interrupted: the run lost its session lease while the step ran',
      },
      {
        name: 'SessionAnchorWriteError',
        message:
          'session lease lost for step:cr:dev (epoch 3): the session could not be saved after the run',
      },
      { name: 'Error', message: STORE_ERROR, code: 'P2010' },
    ]);
    // The message the record keeps is unchanged: the outermost one.
    expect(failed?.['errorMessage']).toBe(
      'Interrupted: the run lost its session lease while the step ran',
    );
  });

  it('each message is secret-scrubbed and bounded', async () => {
    const huge = 'x'.repeat(5000);
    agentDoing(() =>
      Promise.reject(
        new Error('provider call failed', {
          cause: new Error(`401 with key sk-ant-${'a'.repeat(30)} and ${huge}`),
        }),
      ),
    );
    await expect(run()).rejects.toThrow('provider call failed');
    const detail = writes.updates.find((d) => d['status'] === 'failed')?.['errorDetail'] as {
      message: string;
    }[];
    const inner = detail.at(-1)?.message ?? '';
    expect(inner).not.toContain('sk-ant-');
    expect(inner).toContain('truncated from');
    expect(Buffer.byteLength(inner, 'utf8')).toBeLessThan(1100);
  });

  it('nothing after the catch writes error_detail again', async () => {
    agentDoing(() => Promise.reject(saveFailureChain()));
    await expect(run()).rejects.toThrow();
    expect(writes.updates.filter((d) => 'errorDetail' in d)).toHaveLength(1);
  });

  it('a delivered run whose session could not be saved: delivered, the save failure on its record', async () => {
    agentDoing(() => {
      // What the session's driver does when the save fails after an accepted submit (1b.3).
      noteSessionSaveFailure(
        recordId,
        new SessionAnchorWriteError('step:cr:dev', 3, { cause: new Error(STORE_ERROR) }),
      );
      return Promise.resolve({
        status: 'success',
        outputData: { shape: 'auto_approved', summary: 's', reason: 'r' },
        artifacts: [],
      });
    });
    const out = await run();
    expect(out.result.status).toBe('success');
    expect(writes.updates.some((d) => d['status'] === 'failed')).toBe(false);
    const recorded = writes.updates.filter((d) => 'errorDetail' in d);
    expect(recorded).toEqual([
      {
        errorDetail: [
          {
            name: 'SessionAnchorWriteError',
            message:
              'session lease lost for step:cr:dev (epoch 3): the session could not be saved after the run',
          },
          { name: 'Error', message: STORE_ERROR },
        ],
      },
    ]);
    expect(takeSessionSaveFailure(recordId)).toBeUndefined();
  });

  it('a delivered run with no save failure writes no error_detail', async () => {
    agentDoing(() =>
      Promise.resolve({
        status: 'success',
        outputData: { shape: 'auto_approved', summary: 's', reason: 'r' },
        artifacts: [],
      }),
    );
    await run();
    expect(writes.updates.filter((d) => 'errorDetail' in d)).toEqual([]);
  });

  it('a run that failed after a save failure was noted: the thrown error is the detail, the note cleared', async () => {
    agentDoing(() => {
      noteSessionSaveFailure(recordId, new Error('noted save failure'));
      return Promise.reject(new SessionLeaseLostError('k', 1, 'lost'));
    });
    await expect(run()).rejects.toBeInstanceOf(SessionLeaseLostError);
    const recorded = writes.updates.filter((d) => 'errorDetail' in d);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.['errorDetail']).toEqual([
      { name: 'SessionLeaseLostError', message: 'session lease lost for k (epoch 1): lost' },
    ]);
    expect(takeSessionSaveFailure(recordId)).toBeUndefined();
  });

  it('a Temporal retry of the record clears the last try’s detail', async () => {
    agentDoing(() =>
      Promise.resolve({
        status: 'success',
        outputData: { shape: 'auto_approved', summary: 's', reason: 'r' },
        artifacts: [],
      }),
    );
    await run(2);
    expect(writes.upserts[0]?.update['errorDetail']).toBe(Prisma.DbNull);
  });
});
