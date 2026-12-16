// Claude logs the line every harness adapter logs for a failed run, with its
// class (subscription-fallback D11): the Grafana alert matches `harness.run.error`
// with `rate_limited` or `exhausted`, whichever harness it came from.

import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  HeadlessRunError,
  type RunParams,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { ClaudeAgentSdkRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeAgentSdkRunner.js';
import { CLAUDE_PROCESS_EXIT, CLAUDE_STREAMS, stubSdk } from '../../_helpers/claude-sdk-streams.js';
import { framedLogger } from '../../_helpers/framed-logger.js';

const params: RunParams = {
  prompt: 'Review the change.',
  cwd: '/data/worktrees/cr-1',
  model: 'claude-sonnet-5-5',
  maxTurns: 100,
  effort: 'high',
  permissionMode: 'bypassPermissions',
  authMode: 'subscription',
  settingSources: [],
  tools: ['Read', 'Grep', 'Glob'],
  correlationId: 'corr-1',
};

// The run's `harness.run.error` line, and what it threw.
async function failedRun(stream: string) {
  const warn = vi.fn();
  // The run's ids are its frame's (run-logging 3.2): the logger sees them as the mixin writes them.
  const logger = framedLogger({ warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() });
  const runner = new ClaudeAgentSdkRunner(logger, () =>
    Promise.resolve(stubSdk(new Map(Object.entries(CLAUDE_STREAMS)).get(stream) ?? [])),
  );
  const thrown = await runner.run(params).catch((error: unknown) => error);
  const line = warn.mock.calls.find((call) => call[1] === 'harness.run.error')?.[0] as
    | Record<string, unknown>
    | undefined;
  return { thrown, line };
}

describe('a failed Claude run', () => {
  // The run reaches the stream only with the subscription's token set.
  beforeEach(() => {
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'fixture-oauth-token');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    'usage_limit',
    'overloaded',
    'server_error',
    'auth',
  ])('%s logs harness.run.error with the class it throws', async (stream) => {
    const { thrown, line } = await failedRun(stream);
    expect(thrown).toBeInstanceOf(HeadlessRunError);
    expect(line).toMatchObject({
      harness: 'claude_code',
      model: 'claude-sonnet-5-5',
      correlationId: 'corr-1',
      errorClass: (thrown as HeadlessRunError).errorClass,
    });
  });

  it('a plan that ran out logs exhausted', async () => {
    const { line } = await failedRun('usage_limit');
    expect(line?.['errorClass']).toBe('exhausted');
  });
});

// A logger that keeps every call, and what was said at one level under one message.
function logged() {
  const info = vi.fn();
  const warn = vi.fn();
  const error = vi.fn();
  const debug = vi.fn();
  const logger = framedLogger({ info, warn, error, debug });
  const levels = new Map([
    ['info', info],
    ['warn', warn],
    ['error', error],
    ['debug', debug],
  ]);
  const said = (level: 'info' | 'warn' | 'error' | 'debug', msg: string) =>
    (levels.get(level)?.mock.calls ?? [])
      .filter((call) => call[1] === msg)
      .map((call) => call[0] as Record<string, unknown>);
  return { logger, said };
}

// The runner over a recorded stream; `onOptions` sees the options it passed, `thenThrow` ends
// the stream with that error.
function runnerOver(
  logger: Logger,
  stream: string,
  onOptions?: (o: Record<string, unknown>) => void,
  thenThrow?: string,
) {
  return new ClaudeAgentSdkRunner(logger, () =>
    Promise.resolve(
      stubSdk(new Map(Object.entries(CLAUDE_STREAMS)).get(stream) ?? [], onOptions, thenThrow),
    ),
  );
}

// failure-logging-and-diagnosis 4.1-4.3: one start and one end line per run, a cap that stopped
// the run named, and a process that died says how — its exit code and its stderr tail.
describe('the Claude run lines', () => {
  beforeEach(() => {
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'fixture-oauth-token');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const run: RunParams = {
    ...params,
    maxBudgetUsd: 2,
    maxRejectedSubmits: 3,
    submitTool: 'submit_review',
    attempt: 2,
    decisionContext: {
      runKey: 'rec-1',
      activityRecordId: 'rec-1',
      activityType: 'design_review_l2',
      phaseGoal: null,
      changeRequestId: 'cr-1',
      repositoryId: null,
      customerId: null,
      clientId: null,
    },
  };

  it('a run logs harness.run.start with its caps and the activity, and harness.run.end with how it ended', async () => {
    const { logger, said } = logged();
    await runnerOver(logger, 'success').run(run);

    expect(said('info', 'harness.run.start')).toStrictEqual([
      {
        harness: 'claude_code',
        model: 'claude-sonnet-5-5',
        correlationId: 'corr-1',
        activityRecordId: 'rec-1',
        activityType: 'design_review_l2',
        changeRequestId: 'cr-1',
        attempt: 2,
        promptBytes: Buffer.byteLength(run.prompt, 'utf8'),
        effort: 'high',
        maxTurns: 100,
        maxBudgetUsd: 2,
        maxRejectedSubmits: 3,
        leased: false,
      },
    ]);
    const [end] = said('info', 'harness.run.end');
    expect(end).toMatchObject({
      harness: 'claude_code',
      correlationId: 'corr-1',
      activityRecordId: 'rec-1',
      sessionId: 'sdk-1',
      stopReason: 'end_turn',
      turns: 1,
      submits: 0,
      rejectedSubmits: 0,
      costUsd: 0.01,
    });
    expect(typeof end?.['durationMs']).toBe('number');
  });

  // run-logging 2.10: a judge's run names itself with `identity`, not a decision context.
  it('a run with an identity and no decision context names its purpose and change request', async () => {
    const { logger, said } = logged();
    await runnerOver(logger, 'success').run({
      ...withoutDecisionContext(run),
      identity: { purpose: 'ask_judge', changeRequestId: 'cr-9', stepActivityType: 'developer' },
    });
    const [start] = said('info', 'harness.run.start');
    expect(start).toMatchObject({
      purpose: 'ask_judge',
      changeRequestId: 'cr-9',
      stepActivityType: 'developer',
    });
    expect(start).not.toHaveProperty('activityRecordId');
  });

  // _plans/agent-run-caps-as-settings.md 2.5: the line names the setting the cap came from, and
  // says null for a profile's fixed cap.
  it.each([
    ['harnesses.headless.maxTurns', 7],
    [null, 25],
  ] as const)('harness.run.start carries maxTurnsSetting %s beside maxTurns %i', async (key, cap) => {
    const { logger, said } = logged();
    await runnerOver(logger, 'success').run({ ...run, maxTurns: cap, maxTurnsSetting: key });

    const [start] = said('info', 'harness.run.start');
    expect(start).toMatchObject({ maxTurns: cap, maxTurnsSetting: key });
  });

  it('a run stopped by its turn cap logs harness.run.cap_reached and ends max_turns', async () => {
    const { logger, said } = logged();
    const result = await runnerOver(logger, 'max_turns').run(run);

    expect(result.stopReason).toBe('max_turns');
    expect(said('warn', 'harness.run.cap_reached')).toStrictEqual([
      expect.objectContaining({
        cap: 'max_turns',
        maxTurns: 100,
        activityRecordId: 'rec-1',
        changeRequestId: 'cr-1',
        sessionId: 'sdk-1',
      }),
    ]);
    expect(said('info', 'harness.run.end')[0]).toMatchObject({ stopReason: 'max_turns' });
  });

  it('a run stopped by its budget logs harness.run.cap_reached max_budget_usd', async () => {
    const { logger, said } = logged();
    await runnerOver(logger, 'budget').run(run);

    expect(said('warn', 'harness.run.cap_reached')).toStrictEqual([
      expect.objectContaining({ cap: 'max_budget_usd', maxBudgetUsd: 2 }),
    ]);
  });

  it('a process that died logs harness.run.error with err, its exit code and its stderr tail', async () => {
    const { logger, said } = logged();
    const thrown = await runnerOver(
      logger,
      'success',
      (options) => {
        const stderr = options['stderr'] as (data: string) => void;
        stderr('loading config\n');
        stderr('fatal: out of memory\n');
      },
      CLAUDE_PROCESS_EXIT,
    )
      .run(run)
      .catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(HeadlessRunError);
    const [line] = said('warn', 'harness.run.error');
    expect(line).toMatchObject({
      harness: 'claude_code',
      correlationId: 'corr-1',
      activityRecordId: 'rec-1',
      activityType: 'design_review_l2',
      changeRequestId: 'cr-1',
      attempt: 2,
      sessionId: 'sdk-1',
      exitCode: 1,
      stderrTail: 'loading config\nfatal: out of memory',
      reason: CLAUDE_PROCESS_EXIT,
    });
    expect(line?.['err']).toBeInstanceOf(Error);
    // Per-chunk stderr stays at debug.
    expect(said('debug', 'claude.stderr')).toHaveLength(2);
    expect(said('info', 'harness.run.end')).toStrictEqual([]);
  });
});

// The params without a decision context: what a judge's run is handed.
function withoutDecisionContext(params: RunParams): RunParams {
  return Object.fromEntries(
    Object.entries(params).filter(([key]) => key !== 'decisionContext'),
  ) as unknown as RunParams;
}
