// failure-logging-and-diagnosis Phase 4 (4.1-4.3): a headless ACP run whose harness process dies
// mid-prompt says why. The exit line carries the code, the signal and the last lines the process
// wrote to stderr; the run's error line carries the activity's correlation id (the frame the run
// was called in, not the runner's construction) and what the run works; and every run writes one
// start line and one end line.

import { PassThrough } from 'node:stream';

import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  HeadlessRunError,
  type RunParams,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { AcpSpawn } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpClient.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type {
  AcpProcess,
  LaunchProfile,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { runWithCorrelation } from '../../../src/logger.js';
import { createFakeAcpAgent, type FakeScript } from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';
import { framedLogger } from '../../_helpers/framed-logger.js';

interface Line {
  level: 'debug' | 'info' | 'warn' | 'error';
  fields: Record<string, unknown>;
  msg: string;
}

function recordingLogger(): { logger: Logger; lines: Line[] } {
  const lines: Line[] = [];
  const at =
    (level: Line['level']) =>
    (fields: Record<string, unknown>, msg: string): void => {
      lines.push({ level, fields, msg });
    };
  // The run's ids are its frame's (run-logging 3.2): the logger sees them as the mixin writes them.
  const logger = framedLogger({
    debug: at('debug'),
    info: at('info'),
    warn: at('warn'),
    error: at('error'),
  });
  return { logger, lines };
}

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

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
};

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost(silentLogger);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

// A harness process the spec can kill as the OOM killer would: stderr written, `exit` fired with
// the code it is given, its stdout ended under the prompt in flight.
function killableProcess(script: FakeScript) {
  const fake = createFakeAcpAgent({ script });
  const toAgent = new PassThrough();
  const toClient = new PassThrough();
  const stderr = new PassThrough();
  fake.serve(toAgent, toClient);
  let listeners: ((code: number | null, signal: NodeJS.Signals | null) => void)[] = [];
  const exit = (code: number | null, signal: NodeJS.Signals | null): void => {
    const fire = listeners;
    listeners = [];
    for (const listener of fire) listener(code, signal);
    toClient.end();
    toAgent.end();
  };
  const proc: AcpProcess = {
    stdin: toAgent,
    stdout: toClient,
    stderr,
    kill: (signal) => {
      exit(null, signal ?? 'SIGTERM');
      return true;
    },
    once: (_event, listener) => {
      listeners.push(listener);
    },
  };
  const spawn: AcpSpawn = () => proc;
  const die = (code: number, lines: string[]): void => {
    stderr.write(lines.map((line) => `${line}\n`).join(''));
    // Let the stderr chunk reach the client before the exit.
    setImmediate(() => {
      exit(code, null);
    });
  };
  return { fake, spawn, die };
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !check(); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  if (!check()) throw new Error('condition never held');
}

const decisionContext = {
  runKey: 'ar-1',
  activityRecordId: 'ar-1',
  activityType: 'implement',
  phaseGoal: null,
  changeRequestId: 'cr-1',
  repositoryId: 'repo-1',
  customerId: null,
  clientId: null,
};

function runner(spawn: AcpSpawn, logger: Logger): AcpHeadlessRunner {
  return new AcpHeadlessRunner(
    { profile, routes: routesThrough('ollama'), host, dataDir: '/data', spawn },
    logger,
  );
}

const baseParams = {
  prompt: 'implement the change',
  cwd: '/data/worktrees/cr-1',
  model: 'ollama/qwen3.8:27b',
  permissionMode: 'bypassPermissions' as const,
  authMode: 'none' as const,
  maxTurns: 40,
  effort: 'high' as const,
  decisionContext,
};

describe('AcpHeadlessRunner: a harness that dies mid-prompt says why', () => {
  it('keeps RequestError data.details in the failure message without changing its cause or class', async () => {
    const details = 'Input exceeds the maximum length of 1048576 characters.';
    const fake = createFakeAcpAgent({
      script: [
        [
          {
            kind: 'fail',
            message: 'Internal error',
            rpcMessage: 'Internal error',
            data: { details },
          },
        ],
      ],
    });
    const { logger } = recordingLogger();
    const run = new AcpHeadlessRunner(
      {
        profile: { ...profile, errorClass: () => 'bad_request' },
        routes: routesThrough('ollama'),
        host,
        dataDir: '/data',
        spawn: () => fake.spawn(),
      },
      logger,
    );
    const error: unknown = await run.run(baseParams).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(HeadlessRunError);
    expect(error).toMatchObject({
      message: `Internal error: ${details}`,
      errorClass: 'bad_request',
      cause: { code: -32_603, message: 'Internal error', data: { details } },
    });
    expect((error as HeadlessRunError).partial).not.toBeNull();
  });

  it('logs harness.process.exited with code, signal and stderr tail, and harness.run.error with the correlation', async () => {
    const { fake, spawn, die } = killableProcess([[{ kind: 'wait', ms: 2000 }]]);
    const { logger, lines } = recordingLogger();
    const run = runWithCorrelation('corr-activity-7', () =>
      runner(spawn, logger).run({ ...baseParams, correlationId: 'corr-param', attempt: 2 }),
    );
    const settled = run.then(
      () => null,
      (error: unknown) => error,
    );
    await until(() => fake.prompts.length === 1);
    die(137, ['loading model', 'fatal: out of memory', 'Killed']);
    const error = await settled;

    expect(error).toBeInstanceOf(HeadlessRunError);

    const exited = lines.filter((line) => line.msg === 'harness.process.exited');
    expect(exited).toHaveLength(1);
    expect(exited[0]?.level).toBe('warn');
    expect(exited[0]?.fields).toMatchObject({
      code: 137,
      signal: null,
      midPrompt: true,
      stderrTail: 'loading model\nfatal: out of memory\nKilled',
      harness: 'fake',
      correlationId: 'corr-activity-7',
      activityRecordId: 'ar-1',
    });

    const failed = lines.filter((line) => line.msg === 'harness.run.error');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.level).toBe('error');
    expect(failed[0]?.fields).toMatchObject({
      correlationId: 'corr-activity-7',
      activityRecordId: 'ar-1',
      activityType: 'implement',
      changeRequestId: 'cr-1',
      attempt: 2,
      harness: 'fake',
      model: 'ollama/qwen3.8:27b',
    });
    expect(failed[0]?.fields['err']).toBeInstanceOf(Error);
    expect(typeof failed[0]?.fields['sessionId']).toBe('string');

    const end = lines.filter((line) => line.msg === 'harness.run.end');
    expect(end).toHaveLength(1);
    expect(end[0]?.fields).toMatchObject({ stopReason: 'error', correlationId: 'corr-activity-7' });
  });

  it('falls back to the run’s own correlation id outside an activity frame', async () => {
    const { fake, spawn, die } = killableProcess([[{ kind: 'wait', ms: 2000 }]]);
    const { logger, lines } = recordingLogger();
    const settled = runner(spawn, logger)
      .run({ ...baseParams, correlationId: 'corr-param' })
      .catch((error: unknown) => error);
    await until(() => fake.prompts.length === 1);
    die(137, ['Killed']);
    await settled;

    expect(lines.find((line) => line.msg === 'harness.run.error')?.fields['correlationId']).toBe(
      'corr-param',
    );
  });
});

// A run that answers once and ends its turn.
function endsAtOnce(): FakeScript {
  return [
    [
      { kind: 'text', text: 'done' },
      { kind: 'end', stopReason: 'end_turn' },
    ],
  ];
}

describe('AcpHeadlessRunner: one start line and one end line per run', () => {
  // _plans/agent-run-caps-as-settings.md 2.5: the caps name the setting the cap came from; a
  // caller naming none (a fixed cap, or a run built before the field) logs null.
  // run-logging 2.10: a judge names itself with `identity` (never a decision context, which
  // would start the shadow guard): its run's lines carry its purpose and change request.
  it('a run with an identity and no decision context names it on its lines', async () => {
    const named = recordingLogger();
    const fake = createFakeAcpAgent({ script: endsAtOnce() });
    await runner(() => fake.spawn(), named.logger).run({
      ...withoutDecisionContext(baseParams),
      identity: { purpose: 'obligation_judge', changeRequestId: 'cr-judge' },
    });
    const start = named.lines.find((line) => line.msg === 'harness.run.start')?.fields;
    expect(start).toMatchObject({ purpose: 'obligation_judge', changeRequestId: 'cr-judge' });
    // An id it does not name is left to the frame, never written as null.
    expect(start).not.toHaveProperty('activityRecordId');
  });

  it('harness.run.start carries maxTurnsSetting in its caps', async () => {
    const named = recordingLogger();
    const fromSetting = createFakeAcpAgent({ script: endsAtOnce() });
    await runner(() => fromSetting.spawn(), named.logger).run({
      ...baseParams,
      maxTurns: 40,
      maxTurnsSetting: 'harnesses.headless.maxToolCalls',
    });
    const fixed = recordingLogger();
    const fixedCap = createFakeAcpAgent({ script: endsAtOnce() });
    await runner(() => fixedCap.spawn(), fixed.logger).run(baseParams);

    const startOf = (lines: typeof named.lines) =>
      lines.find((line) => line.msg === 'harness.run.start')?.fields;
    expect(startOf(named.lines)).toMatchObject({
      caps: { maxTurns: 40, maxTurnsSetting: 'harnesses.headless.maxToolCalls' },
    });
    expect(startOf(fixed.lines)).toMatchObject({ caps: { maxTurnsSetting: null } });
  });

  it('logs harness.run.start with the caps and harness.run.end with what the run did', async () => {
    const fake = createFakeAcpAgent({
      script: [
        [
          { kind: 'toolCall', title: 'Read src/app.ts', tool: 'read' },
          { kind: 'text', text: 'done' },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
    });
    const { logger, lines } = recordingLogger();
    const result = await runWithCorrelation('corr-ok', () =>
      runner(() => fake.spawn(), logger).run({ ...baseParams, maxRejectedSubmits: 3 }),
    );

    const start = lines.filter((line) => line.msg === 'harness.run.start');
    expect(start).toHaveLength(1);
    expect(start[0]?.fields).toMatchObject({
      harness: 'fake',
      model: 'ollama/qwen3.8:27b',
      effort: 'high',
      correlationId: 'corr-ok',
      activityRecordId: 'ar-1',
      caps: { maxTurns: 40, maxRejectedSubmits: 3, maxBudgetUsd: null, maxFollowUps: 0 },
    });

    const end = lines.filter((line) => line.msg === 'harness.run.end');
    expect(end).toHaveLength(1);
    expect(end[0]?.fields).toMatchObject({
      stopReason: 'end_turn',
      prompts: 1,
      toolCalls: 1,
      submits: 0,
      rejectedSubmits: 0,
      costUsd: 0,
      sessionId: result.sessionId,
      activityRecordId: 'ar-1',
    });
    expect(typeof end[0]?.fields['durationMs']).toBe('number');

    // Rogo's own close at the run's end is an expected exit, not a warning.
    const exited = lines.filter((line) => line.msg === 'harness.process.exited');
    expect(exited.every((line) => line.level === 'debug')).toBe(true);
    expect(lines.some((line) => line.msg === 'harness.run.error')).toBe(false);
  });

  it('logs the cap it stopped the run on', async () => {
    const fake = createFakeAcpAgent({
      script: [
        [
          { kind: 'toolCall', title: 'Read a', tool: 'read' },
          { kind: 'wait', ms: 2000 },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
    });
    const { logger, lines } = recordingLogger();
    const result = await runner(() => fake.spawn(), logger).run({ ...baseParams, maxTurns: 1 });

    expect(result.stopReason).toBe('max_turns');
    const cap = lines.filter((line) => line.msg === 'harness.run.cap_reached');
    expect(cap).toHaveLength(1);
    expect(cap[0]?.fields).toMatchObject({ cap: 'max_turns', toolCalls: 1, maxTurns: 1 });
    expect(lines.find((line) => line.msg === 'harness.run.end')?.fields).toMatchObject({
      stopReason: 'max_turns',
      cappedOn: 'max_turns',
    });
  });
});

// The params without a decision context: what a judge's run is handed.
function withoutDecisionContext(params: RunParams): RunParams {
  return Object.fromEntries(
    Object.entries(params).filter(([key]) => key !== 'decisionContext'),
  ) as unknown as RunParams;
}
