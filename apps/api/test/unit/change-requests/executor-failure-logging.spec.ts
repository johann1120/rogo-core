// The executor logs every failure with the error itself under `err`
// (failure-logging-and-diagnosis 2.6): a throw while the attempt is set up (`executor.setup.failed`)
// like one while it runs (`executor.failed`), and a delivery failure (`executor.post_run.failed`).
// Every executor line of a step carries the step's ids from the frame (run-logging 5.1), and the
// agent that runs is named before it runs (5.2).
// The real ActivityExecutor over a stub Prisma and the fakes; the lines are read off the base
// logger's own stream.

import type { PrismaClient } from '@prisma/client';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import { getAgentFactory } from '../../../src/agent-execution/core/ports/AgentFactory.port.js';
import { getArtifactPersister } from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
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

type Line = Record<string, unknown>;

const base = getLogger() as unknown as Record<symbol, unknown>;
const logger = getLogger();
let original: unknown;
let level: string;
let lines: Line[];

const row = (id: string) => ({ id, attemptNumber: 1 });

function stubPrisma(): PrismaClient {
  return {
    activityRecord: {
      create: (args: { data: { id: string } }) => Promise.resolve(row(args.data.id)),
      upsert: (args: { where: { id: string } }) => Promise.resolve(row(args.where.id)),
      update: (args: { where: { id: string } }) => Promise.resolve(row(args.where.id)),
      findUnique: () => Promise.resolve({ outputData: null }),
      findMany: () => Promise.resolve([]),
    },
  } as unknown as PrismaClient;
}

function agentDoing(run: () => Promise<AgentResult>): void {
  (getAgentFactory() as FakeAgentFactory).registerCreator('null', () => ({ execute: run }));
}

const SUCCESS: AgentResult = {
  status: 'success',
  outputData: { shape: 'auto_approved', summary: 's', reason: 'r' },
  artifacts: [],
};

const named = (msg: string): Line[] => lines.filter((line) => line['msg'] === msg);
const executorLines = (): Line[] =>
  lines.filter((line) => String(line['msg']).startsWith('executor.'));
const errMessage = (line: Line | undefined): unknown =>
  (line?.['err'] as { message?: unknown } | undefined)?.message;

describe('the executor logs its failures under `err`', () => {
  let harness: TestHarness;
  let crId: string;

  beforeEach(async () => {
    harness = buildTestApp();
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
      'tester',
    );
    crId = cr.id;
    lines = [];
    original = base[pino.symbols.streamSym];
    level = logger.level;
    logger.level = 'debug';
    base[pino.symbols.streamSym] = {
      write: (chunk: string) => {
        lines.push(JSON.parse(chunk) as Line);
      },
    };
  });
  afterEach(() => {
    base[pino.symbols.streamSym] = original;
    logger.level = level;
    vi.restoreAllMocks();
    resetAllPorts();
  });

  const run = (
    over: {
      activityType?: string;
      changeRequestId?: string;
      recordId?: string | null | undefined;
    } = {},
  ) =>
    executorOver(new FakeEventPublisher(harness.store), stubPrisma()).execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType: over.activityType ?? 'solution_architect',
      changeRequestId: over.changeRequestId ?? crId,
      ...(over.recordId !== null && { recordId: over.recordId ?? fakeUuid() }),
      stepId: 'design',
    });

  it.each([
    ['a record id the workflow fixed', undefined],
    ['a record id the executor makes', null],
  ] as const)("every executor line of a step carries the step's ids (%s)", async (_name, recordId) => {
    agentDoing(() => Promise.resolve(SUCCESS));
    const { activityRecordId } = await run({ recordId });
    const own = executorLines().filter((line) => line['msg'] !== 'executor.start');
    expect(own.map((line) => line['msg'])).toEqual(
      expect.arrayContaining([
        'executor.record.created',
        'executor.context.gathered',
        'executor.agent.resolved',
        'executor.agent.complete',
      ]),
    );
    for (const line of own) {
      expect(line, String(line['msg'])).toMatchObject({
        changeRequestId: crId,
        activityRecordId,
        stepActivityType: 'solution_architect',
        stepAttempt: 1,
      });
      expect(line['stepKey'], String(line['msg'])).toEqual(expect.any(String));
    }
    // Before the record exists the step's own ids are already there; the record's only when
    // the workflow fixed it.
    const [start] = named('executor.start');
    expect(start).toMatchObject({
      changeRequestId: crId,
      stepActivityType: 'solution_architect',
      stepAttempt: 1,
    });
    if (recordId === null) expect(start).not.toHaveProperty('activityRecordId');
    else expect(start?.['activityRecordId']).toBe(activityRecordId);
  });

  it('names the agent that runs before it runs: profile, harness, model, effort, caps, seat', async () => {
    agentDoing(() => Promise.resolve(SUCCESS));
    await run();
    const [resolved] = named('executor.agent.resolved');
    expect(resolved).toMatchObject({ level: 'info', panelRole: null });
    for (const key of ['agentId', 'profile', 'harness', 'model', 'effort', 'caps', 'mode'])
      expect(resolved, key).toHaveProperty(key);
    const order = lines.map((line) => line['msg']);
    expect(order.indexOf('executor.agent.resolved')).toBeLessThan(
      order.indexOf('executor.agent.complete'),
    );
  });

  it('a throw while the attempt is set up: executor.setup.failed, with the error and the CR', async () => {
    await expect(run({ activityType: 'no_such_activity' })).rejects.toThrow('no_such_activity');
    const [line] = named('executor.setup.failed');
    expect(line).toMatchObject({
      level: 'error',
      changeRequestId: crId,
      stepActivityType: 'no_such_activity',
      stepAttempt: 1,
    });
    expect(line?.['activityRecordId']).toEqual(expect.any(String));
    expect(String(errMessage(line))).toContain('no_such_activity');
    expect(named('executor.failed')).toEqual([]);
  });

  it('a change request that cannot be read is a setup failure too', async () => {
    await expect(run({ changeRequestId: 'cr-missing' })).rejects.toThrow();
    expect(named('executor.setup.failed')).toEqual([
      expect.objectContaining({ level: 'error', changeRequestId: 'cr-missing' }),
    ]);
  });

  it('a throw while the agent runs: executor.failed with the error, no setup line', async () => {
    agentDoing(() => Promise.reject(new TypeError('cannot read x of undefined')));
    await expect(run()).rejects.toThrow('cannot read');
    const [line] = named('executor.failed');
    expect(line).toMatchObject({
      level: 'error',
      changeRequestId: crId,
      stepActivityType: 'solution_architect',
      stepAttempt: 1,
    });
    expect(line?.['activityRecordId']).toEqual(expect.any(String));
    expect(errMessage(line)).toBe('cannot read x of undefined');
    expect((line?.['err'] as { type?: unknown } | undefined)?.type).toBe('TypeError');
    expect(named('executor.setup.failed')).toEqual([]);
  });

  it('a delivery failure: executor.post_run.failed with the error', async () => {
    vi.spyOn(getArtifactPersister(), 'persistStepOutput').mockRejectedValue(
      new Error('ENOSPC: no space left on device'),
    );
    agentDoing(() => Promise.resolve(SUCCESS));
    await run();
    const [line] = named('executor.post_run.failed');
    expect(line).toMatchObject({
      level: 'error',
      changeRequestId: crId,
      stepActivityType: 'solution_architect',
    });
    expect(errMessage(line)).toBe('ENOSPC: no space left on device');
  });
});
