// The live budget (llm-provider-design D9, R44; implementation plan 4c): a
// metered run's requests are priced as they land, and past `maxBudgetUsd` the
// run stops as a cap does — `budget`. A free run, or one with no ceiling, is
// never watched.

import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ModelRequest } from '../../../src/agent-execution/core/domain/agent.js';
import type { RunParams } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { createFakeAcpAgent } from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';

const noop = (): undefined => undefined;

function request(index: number): ModelRequest {
  return {
    index,
    prompt: 1,
    provider: 'openrouter',
    model: '@preset/rogo-x',
    answeredModel: null,
    responseId: `gen-${String(index)}`,
    stopReason: 'tool_use',
    uncachedInputTokens: 1000,
    cachedInputTokens: 0,
    outputTokens: 100,
    toolCalls: [],
    retries: 0,
    startedAt: '2026-10-02T00:00:00.000Z',
    firstTokenAt: null,
    endedAt: '2026-10-02T00:00:01.000Z',
    error: null,
  };
}

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost({
    warn: noop,
    info: noop,
    error: noop,
    debug: noop,
  } as unknown as Logger);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

// `liveRequests`: the harness's live spend; two ended requests by default. The run works for
// `workMs`: long for a run the budget stops (the stop cuts it short), brief for one that finishes.
const STOPPED_MS = 5000;
const FINISHES_MS = 100;
function setup(
  params: Partial<RunParams>,
  liveRequests: NonNullable<LaunchProfile['liveRequests']> = () =>
    Promise.resolve([request(1), request(2)]),
  workMs = STOPPED_MS,
) {
  // Two requests have ended by the time the budget first reads.
  const profile: LaunchProfile = {
    id: 'fake',
    command: () => 'fake-agent',
    args: () => [],
    env: () => ({}),
    files: () => [],
    configOptions: () => [],
    toolNames: new Map(),
    untranslatedTools: new Map(),
    resume: 'resume',
    close: true,
    stateDir: (dataDir) => `${dataDir}/harness/fake`,
    liveRequests,
  };
  const fake = createFakeAcpAgent({
    script: [
      [
        { kind: 'toolCall', title: 'read' },
        { kind: 'wait', ms: workMs },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ],
  });
  const price = vi.fn((input: { requests: readonly ModelRequest[] }) =>
    Promise.resolve(input.requests.map(() => ({ costUsd: 3, costSource: 'charged' as const }))),
  );
  const warn = vi.fn();
  const error = vi.fn();
  const runner = new AcpHeadlessRunner(
    {
      profile,
      routes: routesThrough('openrouter'),
      pricer: () => ({ price }),
      budgetPollMs: 20,
      host,
      dataDir: '/data',
      spawn: () => fake.spawn(),
    },
    { warn, info: noop, error, debug: noop } as unknown as Logger,
  );
  const run = () =>
    runner.run({
      prompt: 'x',
      cwd: '/wt',
      model: 'openrouter/@preset/rogo-x',
      permissionMode: 'bypassPermissions',
      authMode: 'api_key',
      ...params,
    });
  return { run, price, warn, error };
}

describe('the live budget', () => {
  it('stops a metered run past its ceiling, at the turn that crossed it', async () => {
    const { run, warn } = setup({ maxBudgetUsd: 5 });

    const result = await run();

    expect(result.stopReason).toBe('budget');
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ spentUsd: 6, limitUsd: 5 }),
      'harness.run.budget_stop',
    );
  });

  it('lets a run under its ceiling finish', async () => {
    const { run } = setup({ maxBudgetUsd: 50 }, undefined, FINISHES_MS);
    expect((await run()).stopReason).toBe('end_turn');
  });

  it('never watches a free run or one with no ceiling', async () => {
    const free = setup({ maxBudgetUsd: 5, authMode: 'none' }, undefined, FINISHES_MS);
    expect((await free.run()).stopReason).toBe('end_turn');
    expect(free.price).not.toHaveBeenCalled();
    const unbounded = setup({}, undefined, FINISHES_MS);
    expect((await unbounded.run()).stopReason).toBe('end_turn');
    expect(unbounded.price).not.toHaveBeenCalled();
  });
});

// run-logging 3.5 (old → new): a live-spend read that fails used to return `[]` (dsh) and the
// budget saw no spend, so a limited run could not be stopped. Now a failed read is retried on the
// next tick; three failures in a row on a run WITH a limit stop it as the budget does, with
// `harness.run.budget_unenforceable` at error; a good read in between resets the count.
// The live spend as a sequence of reads: each one fails (EACCES) or reads nothing; past the end,
// the last one again.
function readsOf(reads: readonly ('fail' | 'ok')[]): NonNullable<LaunchProfile['liveRequests']> {
  let at = 0;
  return () => {
    const read = reads[Math.min(at, reads.length - 1)];
    at += 1;
    return read === 'fail'
      ? Promise.reject(Object.assign(new Error('EACCES: session.jsonl'), { code: 'EACCES' }))
      : Promise.resolve([]);
  };
}

describe('a live spend that cannot be read', () => {
  it('stops a limited run after three failed reads in a row, as unenforceable', async () => {
    const { run, warn, error } = setup({ maxBudgetUsd: 5 }, readsOf(['fail']));

    const result = await run();

    expect(result.stopReason).toBe('budget');
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.objectContaining({ code: 'EACCES' }) }),
      'harness.run.budget_read_failed',
    );
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ failedReads: 3, limitUsd: 5, err: expect.any(Error) }),
      'harness.run.budget_unenforceable',
    );
  });

  it('one failed read followed by a good one does not stop the run', async () => {
    const { run, warn, error } = setup(
      { maxBudgetUsd: 5 },
      readsOf(['fail', 'ok', 'fail', 'ok']),
      FINISHES_MS,
    );

    const result = await run();

    expect(result.stopReason).toBe('end_turn');
    expect(warn).toHaveBeenCalledWith(expect.anything(), 'harness.run.budget_read_failed');
    expect(error).not.toHaveBeenCalled();
  });
});
