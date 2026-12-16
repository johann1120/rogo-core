// The executor writes the typed failure classification where the failure is known
// (_plans/change-request-agent-interface.md, 3.2): its catch, `closeRecord` on a failed or
// blocked result, and `postRun` on a delivery failure — and a Temporal retry clears the last
// try's. The real ActivityExecutor over a stub Prisma that keeps every write, and the fakes.

import type { PrismaClient } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import { getAgentFactory } from '../../../src/agent-execution/core/ports/AgentFactory.port.js';
import { HeadlessRunError } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { getArtifactPersister } from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import { ProviderUnavailableError } from '../../../src/models/core/domain/providers/errors.js';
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

const failedWith = (reason: string): AgentResult => ({
  status: 'failed',
  errorMessage: `stopped: ${reason}`,
  outputData: { reason } as unknown as AgentResult['outputData'],
  artifacts: [],
});

// A delivery that fails after the record closed, on an agent that succeeded.
function failingDelivery(message: string): void {
  vi.spyOn(getArtifactPersister(), 'persistStepOutput').mockRejectedValue(new Error(message));
  agentDoing(() =>
    Promise.resolve({
      status: 'success',
      outputData: { shape: 'auto_approved', summary: 's', reason: 'r' },
      artifacts: [],
    }),
  );
}

// The classes written, in order: the failure path's `failureClass` keys only.
function classesOf(writes: Writes): unknown[] {
  return writes.updates.filter((d) => 'failureClass' in d).map((d) => d['failureClass']);
}

describe('the executor writes the failure classification', () => {
  let harness: TestHarness;
  let writes: Writes;
  let crId: string;

  beforeEach(async () => {
    harness = buildTestApp();
    writes = { updates: [], upserts: [] };
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
      'tester',
    );
    crId = cr.id;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetAllPorts();
  });

  const run = (attempt?: number) =>
    executorOver(new FakeEventPublisher(harness.store), stubPrisma(writes)).execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType: 'solution_architect',
      changeRequestId: crId,
      recordId: fakeUuid(),
      stepId: 'design',
      ...(attempt !== undefined && { attempt }),
    });

  describe('in the catch', () => {
    it('a provider that failed over: infrastructure, its class', async () => {
      agentDoing(() =>
        Promise.reject(
          new HeadlessRunError(new Error('429 Too Many Requests'), null, {
            errorClass: 'rate_limited',
          }),
        ),
      );
      await expect(run()).rejects.toThrow('429');
      const failed = writes.updates.find((d) => d['status'] === 'failed');
      expect(failed?.['failureClass']).toEqual({
        kind: 'infrastructure',
        source: 'provider_error',
        detail: 'rate_limited',
      });
    });

    it('a provider not answering, wrapped: infrastructure, provider_unavailable', async () => {
      agentDoing(() =>
        Promise.reject(
          new Error('step could not start', {
            cause: new ProviderUnavailableError(
              'splash',
              'https://mac01',
              'ECONNREFUSED',
              'unreachable',
            ),
          }),
        ),
      );
      await expect(run()).rejects.toThrow('could not start');
      expect(classesOf(writes)).toEqual([
        { kind: 'infrastructure', source: 'provider_unavailable', detail: 'unreachable' },
      ]);
    });

    it('any other throw: unknown, named by the error', async () => {
      agentDoing(() => Promise.reject(new TypeError('cannot read x of undefined')));
      await expect(run()).rejects.toThrow('cannot read');
      expect(classesOf(writes)).toEqual([
        { kind: 'unknown', source: 'thrown', detail: 'TypeError' },
      ]);
    });

    it('a result the executor cannot record: validation, result_shape', async () => {
      agentDoing(() =>
        Promise.resolve({
          status: 'waiting',
          outputData: undefined,
          artifacts: [],
        } as unknown as AgentResult),
      );
      await expect(run()).rejects.toThrow('a waiting result must name its ticket');
      expect(classesOf(writes)).toEqual([
        { kind: 'validation', source: 'result_shape', detail: 'ResultShapeError' },
      ]);
    });
  });

  describe('in closeRecord', () => {
    it.each([
      ['max_turns', { kind: 'model', source: 'ceiling', detail: 'max_turns' }],
      ['budget', { kind: 'model', source: 'ceiling', detail: 'budget' }],
      ['no_submit', { kind: 'model', source: 'no_submit', detail: 'no_submit' }],
      [
        'rejected_submits',
        { kind: 'validation', source: 'submit_rejected', detail: 'rejected_submits' },
      ],
    ])('a failed result on %s', async (reason, expected) => {
      agentDoing(() => Promise.resolve(failedWith(reason)));
      await run();
      const closed = writes.updates.find((d) => d['status'] === 'failed');
      expect(closed?.['failureClass']).toEqual(expected);
    });

    it('a success writes no class', async () => {
      agentDoing(() =>
        Promise.resolve({
          status: 'success',
          outputData: { shape: 'auto_approved', summary: 's', reason: 'r' },
          artifacts: [],
        }),
      );
      await run();
      expect(classesOf(writes)).toEqual([]);
    });
  });

  describe('in postRun', () => {
    it('a dropped push: infrastructure, git_transient, beside the delivery error', async () => {
      failingDelivery('fatal: the remote end hung up unexpectedly');
      const out = await run();
      expect(out.result.status).toBe('blocked');
      const parked = writes.updates.find((d) => 'deliveryError' in d);
      expect(parked).toEqual({
        deliveryError: 'post-run: fatal: the remote end hung up unexpectedly',
        failureClass: { kind: 'infrastructure', source: 'git_transient', detail: 'push' },
      });
    });

    it('any other delivery failure: delivery', async () => {
      failingDelivery('ENOSPC: no space left on device');
      await run();
      expect(classesOf(writes)).toEqual([
        { kind: 'delivery', source: 'post_run_delivery', detail: 'delivery' },
      ]);
    });
  });

  it('a Temporal retry of the record clears the last try’s class', async () => {
    agentDoing(() => Promise.resolve(failedWith('no_submit')));
    await run(2);
    expect(writes.upserts[0]?.update['failureClass']).toBe(Prisma.DbNull);
  });
});
