// The run's upstream by id through the executor (plan-review-on-the-shared-doer-reviewer-base 3.2):
// the `upstream` and `reviewed` an execute input carries are persisted on the record it opens
// (`inputData.upstream`, `inputData.reviewed` — what the hosted session, the finalizer and the
// correction evidence read back) and handed to the context gatherer as they came. The real
// ActivityExecutor over a stub Prisma and the in-memory fakes, as audit-executor-facts.spec.ts runs
// it; the gatherer is stopped once it has its params.

import type { PrismaClient } from '@prisma/client';
import type { UpstreamRef } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GatherContextParams } from '../../../src/change-requests/core/domain/inputs.js';
import { getContextGatherer } from '../../../src/change-requests/core/ports/ContextGatherer.port.js';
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

type Json = Record<string, unknown>;

function row(id: string): { id: string; attemptNumber: number } {
  return { id, attemptNumber: 1 };
}

// The record the executor opens, as it writes it.
function stubPrisma(opened: Json[]): PrismaClient {
  return {
    activityRecord: {
      create: (args: { data: Json & { id: string } }) => {
        opened.push(args.data);
        return Promise.resolve(row(args.data.id));
      },
      upsert: (args: { where: { id: string }; create: Json }) => {
        opened.push(args.create);
        return Promise.resolve(row(args.where.id));
      },
      update: (args: { where: { id: string } }) => Promise.resolve(row(args.where.id)),
      findUnique: () => Promise.resolve({ outputData: null }),
      findMany: () => Promise.resolve([]),
      findFirst: () => Promise.resolve(null),
    },
  } as unknown as PrismaClient;
}

const STOP = 'the gatherer stops here';

describe('the run’s upstream through the executor', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
    vi.restoreAllMocks();
  });

  async function run(told: { upstream?: UpstreamRef[]; reviewed?: UpstreamRef }) {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Upstream', requirements: '# r\n' },
      'tester',
    );
    const opened: Json[] = [];
    const gathered: GatherContextParams[] = [];
    vi.spyOn(getContextGatherer(), 'gather').mockImplementation((params) => {
      gathered.push(params);
      return Promise.reject(new Error(STOP));
    });
    const executor = executorOver(new FakeEventPublisher(harness.store), stubPrisma(opened));
    await executor
      .execute({
        correlationId: `corr_${fakeUuid()}`,
        activityType: 'plan_review_l2',
        changeRequestId: cr.id,
        recordId: fakeUuid(),
        stepId: 'default-cr-7',
        ...told,
      })
      .catch((error: unknown) => {
        if (!(error instanceof Error) || !error.message.includes(STOP)) throw error;
      });
    return { opened: opened.at(0)?.['inputData'] as Json | undefined, gathered: gathered.at(0) };
  }

  it('persists `upstream` and `reviewed` on the record it opens, and hands both to the gatherer', async () => {
    const upstream = [
      { level: 'architect', recordId: 'arch-1' },
      { level: 'detailed_design', recordId: 'detail-1' },
    ];
    const reviewed = { level: 'planner', recordId: 'plan-1' };
    const { opened, gathered } = await run({ upstream, reviewed });
    expect(opened?.['upstream']).toEqual(upstream);
    expect(opened?.['reviewed']).toEqual(reviewed);
    expect(gathered?.upstream).toEqual(upstream);
    expect(gathered?.reviewed).toEqual(reviewed);
  });

  it('writes neither key for a run told none', async () => {
    const { opened, gathered } = await run({});
    expect(opened).toBeDefined();
    expect(opened).not.toHaveProperty('upstream');
    expect(opened).not.toHaveProperty('reviewed');
    expect(gathered).not.toHaveProperty('upstream');
    expect(gathered).not.toHaveProperty('reviewed');
  });
});
