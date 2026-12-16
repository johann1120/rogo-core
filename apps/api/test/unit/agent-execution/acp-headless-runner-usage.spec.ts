// _plans/agent-submit-reliability-and-diagnosis.md 1f — a capped run reports
// the output tokens it actually produced.
//
// The bug this pins: `outputTokens` starts at 0 and the ACP wire never raises
// it. `usage_update` carries context occupancy only (`used` / `size`), and
// `PromptResponse.usage` is unstable — dsh never sends it, and a run CANCELLED
// at a cap has no final response to carry it at all. So `activity.completed`
// reported `tokensOutput: 0` for CR-27 and CR-28, runs whose own session logs
// recorded hundreds of output tokens, and "the model returned nothing" became
// a plausible, entirely wrong theory during a real incident.
//
// The seam is `LaunchProfile.recordedSession`: what the harness itself wrote
// down, read back after `session/close` flushed it — its usage, and one record
// per model request (pipeline-efficiency #6).

/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a directory this spec just mkdtemp'd. */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import * as acp from '@agentclientprotocol/sdk';
import type { Logger } from 'pino';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { ModelRequest, TokenUsage } from '../../../src/agent-execution/core/domain/agent.js';
import type { RunParams } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type {
  LaunchProfile,
  RecordedSession,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { createDshLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.js';
import {
  createFakeAcpAgent,
  type FakeAcpAgent,
  type FakeAcpAgentOptions,
  type FakeSessionState,
} from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

const CWD = '/data/worktrees/cr-27';
const MODEL = 'ollama/qwen3.8:27b';

type RecordedSessionRead = Parameters<NonNullable<LaunchProfile['recordedSession']>>[0];

interface RecordedSessionProbe {
  calls: RecordedSessionRead[];
  profile: LaunchProfile;
}

// A launch profile for the fake, with whatever `recordedSession` the case needs.
function profileWith(
  recordedSession?: (run: RecordedSessionRead) => Promise<RecordedSession | null>,
): RecordedSessionProbe {
  const calls: RecordedSessionRead[] = [];
  const base: LaunchProfile = {
    id: 'fake',
    command: () => 'fake-agent',
    args: () => [],
    env: () => ({}),
    files: () => [],
    configOptions: () => [],
    toolNames: new Map([['bash', 'Bash']]),
    untranslatedTools: new Map(),
    resume: 'resume',
    close: true,
    stateDir: (dataDir) => `${dataDir}/harness/fake`,
  };
  if (recordedSession === undefined) return { calls, profile: base };
  return {
    calls,
    profile: {
      ...base,
      recordedSession: async (run) => {
        calls.push(run);
        return await recordedSession(run);
      },
    },
  };
}

// A record holding only usage — the shape every case here needs but one.
function recordedUsage(usage: TokenUsage | null): Promise<RecordedSession> {
  return Promise.resolve({ usage, requests: [] });
}

function request(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    index: 1,
    prompt: 1,
    provider: 'ollama',
    model: 'qwen3.8:27b',
    answeredModel: null,
    responseId: 'chatcmpl-753',
    stopReason: 'toolUse',
    uncachedInputTokens: 332,
    cachedInputTokens: 27_442,
    outputTokens: 628,
    toolCalls: ['bash'],
    retries: 0,
    startedAt: '2026-09-25T17:20:00.000Z',
    firstTokenAt: '2026-09-25T17:20:07.931Z',
    endedAt: '2026-09-25T17:20:42.353Z',
    error: null,
    ...overrides,
  };
}

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost(silentLogger);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

function runParams(overrides: Partial<RunParams> = {}): RunParams {
  return {
    prompt: 'go',
    cwd: CWD,
    model: MODEL,
    permissionMode: 'bypassPermissions',
    authMode: 'none',
    ...overrides,
  };
}

// Two tool calls against `maxTurns: 1`: the cap cancels mid-turn, so the
// prompt response is `cancelled` and carries no usage — CR-28's shape.
function cappedRun(options: Partial<FakeAcpAgentOptions> = {}): FakeAcpAgent {
  return createFakeAcpAgent({
    script: [
      [
        { kind: 'usage', used: 27_774 },
        { kind: 'toolCall', title: 'bash' },
        { kind: 'toolCall', title: 'bash' },
        { kind: 'text', text: 'never said' },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ],
    ...options,
  });
}

describe('AcpHeadlessRunner token accounting', () => {
  it('a run cancelled at the cap reports the output tokens the harness recorded', async () => {
    const fake = cappedRun();
    const probe = profileWith(() =>
      recordedUsage({
        inputTokens: 27_774,
        outputTokens: 628,
        totalTokens: 28_402,
        cachedInputTokens: 27_442,
      }),
    );
    const runner = new AcpHeadlessRunner(
      {
        profile: probe.profile,
        routes: routesThrough('ollama'),
        host,
        dataDir: '/data',
        spawn: () => fake.spawn(),
      },
      silentLogger,
    );

    const result = await runner.run(runParams({ maxTurns: 1 }));

    expect(result.stopReason).toBe('max_turns');
    // The regression: this was 0, for a run that demonstrably produced text.
    expect(result.usage.outputTokens).toBe(628);
    expect(result.usage).toEqual({
      inputTokens: 27_774,
      outputTokens: 628,
      totalTokens: 28_402,
      cachedInputTokens: 27_442,
    });
    // The captured turn carries the same numbers the result does.
    expect(result.turns[0]?.usage?.outputTokens).toBe(628);
    // Read for THIS session, at the cwd it ran in.
    expect(probe.calls).toEqual([{ sessionId: result.sessionId, cwd: CWD, model: MODEL }]);
  });

  it('reads the record only after the session is closed, so the harness has flushed it', async () => {
    const fake = cappedRun();
    const closedWhenRead: boolean[] = [];
    const probe = profileWith(({ sessionId }) => {
      closedWhenRead.push(fake.sessions.get(sessionId)?.closed === true);
      return recordedUsage({ inputTokens: 10, outputTokens: 5, totalTokens: 15 });
    });
    const runner = new AcpHeadlessRunner(
      {
        profile: probe.profile,
        routes: routesThrough('ollama'),
        host,
        dataDir: '/data',
        spawn: () => fake.spawn(),
      },
      silentLogger,
    );

    await runner.run(runParams({ maxTurns: 1 }));

    expect(closedWhenRead).toEqual([true]);
  });

  it('the agent’s own PromptResponse.usage stays authoritative', async () => {
    const fake = createFakeAcpAgent({
      script: [
        [
          { kind: 'usage', used: 4321 },
          { kind: 'text', text: 'DONE' },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
      reportUsage: {
        inputTokens: 900,
        outputTokens: 120,
        totalTokens: 1020,
        cachedReadTokens: 400,
      },
    });
    const recorded = request();
    const probe = profileWith(() =>
      Promise.resolve({
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        requests: [recorded],
      }),
    );
    const runner = new AcpHeadlessRunner(
      {
        profile: probe.profile,
        routes: routesThrough('ollama'),
        host,
        dataDir: '/data',
        spawn: () => fake.spawn(),
      },
      silentLogger,
    );

    const result = await runner.run(runParams());

    expect(result.stopReason).toBe('end_turn');
    expect(result.usage).toEqual({
      inputTokens: 900,
      outputTokens: 120,
      totalTokens: 1020,
      cachedInputTokens: 400,
    });
    // Read once all the same — for its requests, which only the record has.
    expect(probe.calls).toEqual([{ sessionId: result.sessionId, cwd: CWD, model: MODEL }]);
    expect(result.requests).toEqual([recorded]);
  });

  it('falls back to the folded usage_update when the harness recorded nothing, or the record is unreadable', async () => {
    for (const recorded of [
      (): Promise<RecordedSession | null> => Promise.resolve(null),
      (): Promise<RecordedSession | null> => recordedUsage(null),
      (): Promise<RecordedSession | null> => Promise.reject(new Error('ENOENT')),
    ]) {
      const fake = cappedRun();
      const probe = profileWith(recorded);
      const runner = new AcpHeadlessRunner(
        {
          profile: probe.profile,
          routes: routesThrough('ollama'),
          host,
          dataDir: '/data',
          spawn: () => fake.spawn(),
        },
        silentLogger,
      );

      const result = await runner.run(runParams({ maxTurns: 1 }));

      // Today's behaviour, unchanged: context occupancy, and no output count.
      expect(result.usage).toEqual({
        inputTokens: 27_774,
        outputTokens: 0,
        totalTokens: 27_774,
      });
      expect(result).not.toHaveProperty('requests');
    }
  });

  it('a profile with no recordedSession keeps the folded usage_update and records no requests', async () => {
    const fake = cappedRun();
    const probe = profileWith();
    const runner = new AcpHeadlessRunner(
      {
        profile: probe.profile,
        routes: routesThrough('ollama'),
        host,
        dataDir: '/data',
        spawn: () => fake.spawn(),
      },
      silentLogger,
    );

    const result = await runner.run(runParams({ maxTurns: 1 }));

    expect(result.usage.inputTokens).toBe(27_774);
    expect(result.usage.outputTokens).toBe(0);
    expect(result).not.toHaveProperty('requests');
  });

  it('surfaces the recorded requests on the result, from the same single read as the usage', async () => {
    const fake = cappedRun();
    const requests = [
      request(),
      request({
        index: 2,
        responseId: null,
        stopReason: null,
        uncachedInputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        toolCalls: [],
        endedAt: null,
        error: 'no response was recorded for this request',
      }),
    ];
    const probe = profileWith(() =>
      Promise.resolve({
        usage: { inputTokens: 27_774, outputTokens: 628, totalTokens: 28_402 },
        requests,
      }),
    );
    const runner = new AcpHeadlessRunner(
      {
        profile: probe.profile,
        routes: routesThrough('ollama'),
        host,
        dataDir: '/data',
        spawn: () => fake.spawn(),
      },
      silentLogger,
    );

    const result = await runner.run(runParams({ maxTurns: 1 }));

    expect(result.requests).toEqual(requests);
    expect(result.usage.outputTokens).toBe(628);
    expect(probe.calls).toHaveLength(1);
  });
});

function runnerOn(fake: FakeAcpAgent, probe: RecordedSessionProbe): AcpHeadlessRunner {
  return new AcpHeadlessRunner(
    {
      profile: probe.profile,
      routes: routesThrough('ollama'),
      host,
      dataDir: '/data',
      spawn: () => fake.spawn(),
    },
    silentLogger,
  );
}

// CR-16 D6: every read of the record carries the run's requested model, so a record whose
// requests name no model of their own (Grok's usage.json) can still price them at rates.
describe('AcpHeadlessRunner hands the run model to every recorded-session read', () => {
  it('on a finished run', async () => {
    const fake = createFakeAcpAgent({
      script: [
        [
          { kind: 'text', text: 'DONE' },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
    });
    const probe = profileWith(() => recordedUsage(null));

    const result = await runnerOn(fake, probe).run(runParams());

    expect(result.stopReason).toBe('end_turn');
    expect(probe.calls).toEqual([{ sessionId: result.sessionId, cwd: CWD, model: MODEL }]);
  });

  it('on a run cancelled at its cap', async () => {
    const probe = profileWith(() => recordedUsage(null));

    const result = await runnerOn(cappedRun(), probe).run(runParams({ maxTurns: 1 }));

    expect(result.stopReason).toBe('max_turns');
    expect(probe.calls).toEqual([{ sessionId: result.sessionId, cwd: CWD, model: MODEL }]);
  });

  it('on a failed run', async () => {
    const fake = createFakeAcpAgent({
      script: [[{ kind: 'fail', message: 'turn failed: 400 bad request' }]],
    });
    const probe = profileWith(() => recordedUsage(null));

    await runnerOn(fake, probe).run(runParams()).catch(noop);

    expect(probe.calls.length).toBeGreaterThan(0);
    for (const call of probe.calls) expect(call.model).toBe(MODEL);
  });

  it('on the baseline read before a resumed drive, and the result read after it', async () => {
    const store = new Map<string, FakeSessionState>();
    const say: FakeAcpAgentOptions['script'] = [
      [
        { kind: 'text', text: 'done' },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ];
    const first = await runnerOn(
      createFakeAcpAgent({ script: say }, store),
      profileWith(() => recordedUsage(null)),
    ).run(runParams());
    const probe = profileWith(() => Promise.resolve({ usage: null, requests: [request()] }));

    const resumed = await runnerOn(createFakeAcpAgent({ script: say }, store), probe).run(
      runParams({ resume: first.sessionId, prompt: 'carry on', model: 'ollama/other' }),
    );

    // The baseline read, then the result read — both with the drive's own model.
    expect(probe.calls).toEqual([
      { sessionId: resumed.sessionId, cwd: CWD, model: 'ollama/other' },
      { sessionId: resumed.sessionId, cwd: CWD, model: 'ollama/other' },
    ]);
  });
});

function dshProfile(dataDir: string): LaunchProfile {
  return createDshLaunchProfile({ dataDir });
}

// The other half: dsh's own session log is where those numbers come from.
describe('the dsh launch profile reads back what dsh recorded', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  // `session-persistence-jsonl` writes `<root>/<project key>/<session
  // id>/session.jsonl`, one JSON row per committed event. These rows are the
  // shape dsh 0.1.2-rc.1 really writes, taken from a rig session log.
  // A raw string row is written verbatim — that is how a torn tail is spelled.
  async function withSessionLog(sessionId: string, rows: unknown[]): Promise<string> {
    const dataDir = await mkdtemp(path.join(tmpdir(), 'rogo-dsh-usage-'));
    dirs.push(dataDir);
    const dir = path.join(
      dataDir,
      'harness',
      'dsh',
      'sessions',
      '--data-worktrees-cr-27--',
      sessionId,
    );
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, 'session.jsonl'),
      rows.map((row) => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n'),
      'utf8',
    );
    return dataDir;
  }

  it('sums every assistant/message usage, counting cache reads as read input', async () => {
    const dataDir = await withSessionLog('9aa1d3d4-042a-4e8a-9d06-f436f6d630e6', [
      { type: 'session', version: 1, id: '9aa1d3d4-042a-4e8a-9d06-f436f6d630e6' },
      { type: 'request/header', data: {} },
      {
        type: 'assistant/message',
        data: { usage: { inputTokens: 41_317, outputTokens: 632, totalTokens: 41_949 } },
      },
      { type: 'reasoning-chunks', data: { text: 'not a usage row' } },
      {
        type: 'assistant/message',
        data: {
          usage: {
            inputTokens: 4095,
            outputTokens: 1491,
            totalTokens: 47_538,
            cacheReadTokens: 41_952,
          },
        },
      },
      // A torn final line is the log format's documented tail, not a failure.
    ]);

    const recorded = await dshProfile(dataDir).recordedSession?.({
      sessionId: '9aa1d3d4-042a-4e8a-9d06-f436f6d630e6',
      cwd: CWD,
      model: MODEL,
    });

    expect(recorded?.usage).toEqual({
      // 41 317 + (4095 + 41 952) read
      inputTokens: 87_364,
      outputTokens: 2123,
      totalTokens: 89_487,
      cachedInputTokens: 41_952,
    });
    // Rows that name no turn and step belong to no request; their usage counts.
    expect(recorded?.requests).toEqual([]);
  });

  it('has no usage for a session with none recorded, and is null for one it cannot find', async () => {
    const dataDir = await withSessionLog('empty-session', [
      { type: 'session', version: 1, id: 'empty-session' },
      { type: 'user/message', data: { message: 'go' } },
      '{"type":"assistant/message","data":{"usage":{"inputTokens":1,', // torn tail
    ]);
    const profile = dshProfile(dataDir);

    await expect(
      profile.recordedSession?.({ sessionId: 'empty-session', cwd: CWD, model: MODEL }),
    ).resolves.toEqual({ usage: null, requests: [] });
    await expect(
      profile.recordedSession?.({ sessionId: 'no-such-session', cwd: CWD, model: MODEL }),
    ).resolves.toBe(null);
  });
});

function turnFailed(reason: string): Error {
  return acp.RequestError.internalError(undefined, `turn failed: ${reason}`);
}

// dsh fails the prompt when the model's reply is a completed `stop` with no
// content; the profile is what names that error, exactly as dsh-acp sends it.
describe('the dsh launch profile names an empty turn', () => {
  const profile = dshProfile('/data');
  it('matches dsh-acp’s empty-response prompt error', () => {
    const empty = turnFailed(
      'model "@preset/gpt-6-luna" returned a completed response with no content',
    );
    expect(profile.emptyTurn?.(empty)).toBe(true);
  });

  it('does not match any other prompt error', () => {
    expect(profile.emptyTurn?.(turnFailed('429 rate limited'))).toBe(false);
    expect(profile.emptyTurn?.('returned a completed response with no content')).toBe(false);
  });
});
