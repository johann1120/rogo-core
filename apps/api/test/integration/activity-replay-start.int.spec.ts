import { promises as disk } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getCrStore } from '../../src/change-requests/core/ports/CrStore.port.js';
import { ActivityExecutor } from '../../src/change-requests/infrastructure/agents/execution/activity-executor.js';
import { attemptCapture } from '../../src/run-insights/core/activity-replay/attempt-start.js';
import { safeFacts } from '../../src/run-insights/core/domain/safe-facts.js';
import {
  developmentAttemptCapture,
  readAttemptStart,
} from '../../src/run-insights/infrastructure/bench/activity-replay/attempt-start.js';
import { FakeEventPublisher } from '../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import { fakeUuid } from '../../src/shared/core/ports/__fakes__/store.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

let publisher: FakeEventPublisher;
let cr: string;
beforeEach(async () => {
  publisher = new FakeEventPublisher(buildTestApp().store);
  const row = await createCrWithBranch(
    {
      repositoryId: TEST_IDS.repositoryId,
      title: 'Start capture',
      requirements: 'Before execution',
    },
    'tester',
  );
  cr = row.id;
});
afterEach(() => {
  vi.restoreAllMocks();
  resetAllPorts();
});

async function privateRoot(
  fs: typeof disk,
  run: (root: string, files: typeof disk) => Promise<void>,
) {
  const temp = await fs.mkdtemp(path.join(tmpdir(), 'activity-start-'));
  try {
    await run(await fs.realpath(temp), fs);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}

it('captures the real dispatch before the first attempt and preserves both images on retry', async () => {
  await privateRoot(disk, async (data) => {
    const root = path.join(data, 'activity-replay');
    const store = getCrStore();
    const state = await store.read(cr);
    const capture = developmentAttemptCapture(
      {
        NODE_ENV: 'development',
        ROGO_STACK: 'rogo-core-local',
        DATA_DIR: data,
        ROGO_REPLAY_CAPTURE_CR: cr,
      },
      (id, agentId) => Promise.resolve({ cr: id, agentId }),
    );
    const executor = new ActivityExecutor(publisher, capture);
    const record = fakeUuid();
    const key = { cr, record, attempt: 1 };
    const input = {
      activityType: 'solution_architect',
      changeRequestId: cr,
      recordId: record,
      attempt: 1,
      correlationId: fakeUuid(),
      parameters: { revision: 1 },
    };
    expect(await readAttemptStart(root, key)).toBeNull();
    const first = await executor.execute(input);
    expect(first.result.status).toBe('success');
    const start = await readAttemptStart(root, key);
    expect(start).toMatchObject({
      ...key,
      input,
      generation: state?.generation,
      version: state?.version,
      document: state?.view,
      attempts: [],
      parents: { cr, agentId: TEST_IDS.nullAgentId },
      execution: { agentId: TEST_IDS.nullAgentId },
      gaps: [],
    });
    const next = await executor.execute({ ...input, attempt: 2, parameters: { revision: 2 } });
    expect(next.result.status).toBe('success');
    expect(await readAttemptStart(root, key)).toEqual(start);
    expect(await readAttemptStart(root, { ...key, attempt: 2 })).toMatchObject({
      input: { parameters: { revision: 2 } },
      attempts: [{ id: record, attemptNumber: 1, placement: null }],
    });
  });
});

it('refuses production and unrelated CRs and leaves the executor result alone on failed writes', async () => {
  const opt = {
    NODE_ENV: 'development',
    ROGO_STACK: 'rogo-core-local',
    DATA_DIR: '/data',
    ROGO_REPLAY_CAPTURE_CR: cr,
  } as const;
  expect(developmentAttemptCapture({ ...opt, NODE_ENV: 'production' })).toBeUndefined();
  expect(developmentAttemptCapture({ ...opt, ROGO_STACK: 'rogo-core-prod' })).toBeUndefined();
  expect(developmentAttemptCapture({ ...opt, ROGO_REPLAY_CAPTURE_CR: undefined })).toBeUndefined();
  const capture = vi.fn().mockRejectedValue(new Error('disk unavailable'));
  const input = {
    correlationId: fakeUuid(),
    activityType: 'solution_architect',
    changeRequestId: cr,
  };
  const other = new ActivityExecutor(publisher, attemptCapture(fakeUuid(), getCrStore, capture));
  await other.execute(input);
  expect(capture).not.toHaveBeenCalled();
  const executor = new ActivityExecutor(publisher, attemptCapture(cr, getCrStore, capture));
  const result = await executor.execute(input);
  expect(capture).toHaveBeenCalledOnce();
  expect(result.result.status).toBe('success');
});

it('strips nested credentials, URL userinfo and provider tokens while preserving usage', () => {
  const value = safeFacts({
    model: {
      api_key: 'a',
      accessToken: 'b',
      authorization: 'c',
      privateKey: 'd',
      refresh_token: 'e',
      tokensInput: 10,
    },
    list: ['https://user:pass@example.org', `ghp_${'a'.repeat(30)}`],
  });
  expect(value).toEqual({
    model: {
      api_key: '[redacted]',
      accessToken: '[redacted]',
      authorization: '[redacted]',
      privateKey: '[redacted]',
      refresh_token: '[redacted]',
      tokensInput: 10,
    },
    list: ['https://***@example.org', '[REDACTED]'],
  });
});

it('publishes once, records redaction and rejects changed bytes or a moving fence', async () => {
  await privateRoot(disk, async (data, files) => {
    const capture = developmentAttemptCapture({
      NODE_ENV: 'development',
      ROGO_STACK: 'rogo-core-local',
      DATA_DIR: data,
      ROGO_REPLAY_CAPTURE_CR: cr,
    });
    if (!capture) throw new Error('Expected a scoped capture');
    const record = fakeUuid();
    const key = { cr, record, attempt: 1 };
    const facts = {
      record,
      repository: TEST_IDS.repositoryId,
      head: null,
      input: {
        changeRequestId: cr,
        activityType: 'developer',
        correlationId: fakeUuid(),
        parameters: { apiKey: 'private-canary' },
      },
      execution: {
        agentId: TEST_IDS.nullAgentId,
        harness: 'none',
        mode: null,
        effort: null,
        model: null,
      },
    } as const;
    const root = path.join(data, 'activity-replay');
    await capture(facts);
    await expect(capture(facts)).rejects.toMatchObject({ code: 'EEXIST' });
    const start = await readAttemptStart(root, key);
    expect(start?.gaps).toEqual(['sensitive values redacted']);
    const file = path.join(root, 'starts', cr, `${record}.1.json`);
    const text = await files.readFile(file, 'utf8');
    expect(text).not.toContain('private-canary');
    await files.writeFile(file, text.replace('developer', 'Developer'));
    await expect(readAttemptStart(root, key)).rejects.toThrow('Mismatched attempt evidence');
    const store = getCrStore();
    const state = await store.read(cr);
    if (!state) throw new Error('Missing test state');
    vi.spyOn(store, 'read')
      .mockResolvedValueOnce(state)
      .mockResolvedValueOnce({ ...state, version: state.version + 1 });
    await expect(capture(facts)).rejects.toThrow('CR changed');
  });
});

it('captures only request fingerprints for the selected attempt without changing runner failures', async () => {
  await privateRoot(disk, async (data) => {
    const { observeStart } = await import(
      '../../src/run-insights/infrastructure/bench/activity-replay/observe-start.js'
    );
    const { readBoundary } = await import(
      '../../src/run-insights/infrastructure/bench/activity-replay/attempt-start.js'
    );
    const { withRunContext } = await import('../../src/run-context.js');
    const root = path.join(data, 'activity-replay');
    const key = { cr, record: fakeUuid(), attempt: 1 };
    const env = {
      NODE_ENV: 'development',
      ROGO_STACK: 'rogo-core-local',
      DATA_DIR: data,
      ROGO_REPLAY_CAPTURE_CR: cr,
    } as const;
    const capture = developmentAttemptCapture(env);
    if (!capture) throw new Error('Missing development capture');
    await new ActivityExecutor(publisher, capture).execute({
      activityType: 'solution_architect',
      changeRequestId: cr,
      recordId: key.record,
      attempt: 1,
      correlationId: fakeUuid(),
    });
    const runner = { run: vi.fn().mockRejectedValue(new Error('original failure')) };
    const observed = observeStart(env, 'codex', runner);
    const request = {
      cwd: '/private',
      authMode: 'subscription' as const,
      model: 'fixture',
      prompt: 'sensitive prompt',
    };
    const drive = (id: string, resume?: string) =>
      withRunContext({ changeRequestId: id, activityRecordId: key.record, stepAttempt: 1 }, () =>
        observed.run({ ...request, ...(resume && { resume }) }),
      );
    await expect(drive(fakeUuid())).rejects.toThrow('original failure');
    expect(await readBoundary(root, key)).toEqual([]);
    await expect(drive(cr)).rejects.toThrow('original failure');
    await expect(drive(cr, 'hidden checkpoint')).rejects.toThrow('original failure');
    const rows = await readBoundary(root, key);
    expect(rows.map((r) => r.session).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'continuation',
      'fresh',
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/sensitive prompt|hidden checkpoint/);
    expect(runner.run).toHaveBeenCalledTimes(3);
    expect(observeStart({ ...env, NODE_ENV: 'production' }, 'codex', runner)).toBe(runner);
  });
});
