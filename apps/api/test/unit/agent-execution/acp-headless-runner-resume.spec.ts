// The ACP headless runner, resumed (_plans/mvp-rework/01-session-resume.md, step 7; Decisions 2,
// 4 and 5), on the in-process fake agent — each drive a new "process" over one shared session
// store, as dsh and Codex resume theirs from disk:
//
//   - a resume calls `session/resume` with the id, never `session/new`
//   - `onSessionStarted` is awaited before the first prompt, with the link; a throw fails the run
//     before any prompt
//   - a dsh-shaped record (every drive's requests, cumulative usage): the drive records only its
//     own requests and its usage less the baseline, and the live budget never prices history
//   - a Codex-shaped record (no requests, cumulative usage): usage less the baseline
//   - a resumed drive's caps count from zero
//   - three resumes in a row neither double nor drop: the drives' requests add up to the record

import * as acp from '@agentclientprotocol/sdk';
import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ModelRequest, TokenUsage } from '../../../src/agent-execution/core/domain/agent.js';
import type {
  RunParams,
  RunSessionStarted,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  HeadlessRunError,
  ResumeRefusedError,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type {
  LaunchProfile,
  RecordedSession,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import {
  createFakeAcpAgent,
  type FakeScript,
  type FakeSessionState,
} from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;
const CWD = '/data/worktrees/cr-31';

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost(silentLogger);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

function request(index: number): ModelRequest {
  return {
    index,
    prompt: index,
    provider: 'openrouter',
    model: 'qwen3.8',
    answeredModel: null,
    responseId: `r-${String(index)}`,
    stopReason: 'stop',
    uncachedInputTokens: 100,
    cachedInputTokens: 0,
    outputTokens: 10,
    toolCalls: [],
    retries: 0,
    startedAt: '2026-10-18T00:00:00.000Z',
    firstTokenAt: null,
    endedAt: '2026-10-18T00:00:01.000Z',
    error: null,
  };
}

// The session's whole usage after `turns` prompts: cumulative, as dsh's log and Codex's rollout
// keep it.
function usageAfter(turns: number): TokenUsage {
  return { inputTokens: 100 * turns, outputTokens: 10 * turns, totalTokens: 110 * turns };
}

type Shape = 'dsh' | 'codex';

// A profile whose record is the shared session store's: one request per prompt the session took
// (dsh), or none (Codex), and the cumulative usage.
function profileOf(store: Map<string, FakeSessionState>, shape: Shape): LaunchProfile {
  const recorded = ({ sessionId }: { sessionId: string }): RecordedSession | null => {
    const state = store.get(sessionId);
    if (state === undefined) return null;
    return {
      usage: usageAfter(state.turns),
      requests:
        shape === 'dsh' ? Array.from({ length: state.turns }, (_, i) => request(i + 1)) : [],
    };
  };
  return {
    id: shape,
    command: () => 'fake-agent',
    args: () => [],
    env: () => ({}),
    files: () => [],
    configOptions: () => [],
    toolNames: new Map([['bash', 'Bash']]),
    untranslatedTools: new Map(),
    resume: 'resume',
    close: true,
    stateDir: (dataDir) => `${dataDir}/harness/${shape}`,
    recordedSession: (run) => Promise.resolve(recorded(run)),
    ...(shape === 'dsh' && {
      liveRequests: (run: { sessionId: string }) => Promise.resolve(recorded(run)?.requests ?? []),
    }),
  };
}

const SAY: FakeScript[number] = [
  { kind: 'text', text: 'done' },
  { kind: 'end', stopReason: 'end_turn' },
];

// One drive: a new fake "process" on the shared store.
function drive(
  store: Map<string, FakeSessionState>,
  shape: Shape,
  script: FakeScript = [SAY],
  extra: { price?: ReturnType<typeof vi.fn> } = {},
) {
  const fake = createFakeAcpAgent({ script }, store);
  const runner = new AcpHeadlessRunner(
    {
      profile: profileOf(store, shape),
      routes: routesThrough('openrouter'),
      ...(extra.price !== undefined && {
        pricer: () => ({ price: extra.price as never }),
        budgetPollMs: 10,
      }),
      host,
      dataDir: '/data',
      spawn: () => fake.spawn(),
    },
    silentLogger,
  );
  return { fake, runner };
}

function params(overrides: Partial<RunParams> = {}): RunParams {
  return {
    prompt: 'go',
    cwd: CWD,
    model: 'openrouter/qwen3.8',
    permissionMode: 'bypassPermissions',
    authMode: 'api_key',
    ...overrides,
  };
}

describe('the ACP headless runner, resumed', () => {
  it('resumes with session/resume and the id, never session/new', async () => {
    const store = new Map<string, FakeSessionState>();
    const first = await drive(store, 'dsh').runner.run(params());
    const second = drive(store, 'dsh');
    /* eslint-disable sonarjs/deprecation, @typescript-eslint/no-deprecated -- the SDK's class API, which the client drives. */
    const newSession = vi.spyOn(acp.ClientSideConnection.prototype, 'newSession');
    const resumeSession = vi.spyOn(acp.ClientSideConnection.prototype, 'resumeSession');
    /* eslint-enable sonarjs/deprecation, @typescript-eslint/no-deprecated */
    try {
      const resumed = await second.runner.run(
        params({ resume: first.sessionId, prompt: 'carry on' }),
      );
      expect(resumed.sessionId).toBe(first.sessionId);
      expect(newSession).not.toHaveBeenCalled();
      expect(resumeSession).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: first.sessionId, cwd: CWD }),
      );
      expect(second.fake.prompts).toEqual(['carry on']);
    } finally {
      newSession.mockRestore();
      resumeSession.mockRestore();
    }
  });

  it('a resume the agent does not open is a ResumeRefusedError, before any session starts', async () => {
    const store = new Map<string, FakeSessionState>();
    const { runner, fake } = drive(store, 'dsh');
    const started: RunSessionStarted[] = [];
    const refused = runner.run(
      params({
        resume: 'no-such-session',
        prompt: 'carry on',
        onSessionStarted: (session) => {
          started.push(session);
          return Promise.resolve();
        },
      }),
    );
    await expect(refused).rejects.toBeInstanceOf(ResumeRefusedError);
    await expect(refused).rejects.toMatchObject({ providerSessionId: 'no-such-session' });
    expect(started).toEqual([]);
    expect(fake.prompts).toEqual([]);
  });

  it('awaits onSessionStarted before the first prompt, with the link that runs', async () => {
    const store = new Map<string, FakeSessionState>();
    const { fake, runner } = drive(store, 'dsh');
    const seen: { started: RunSessionStarted; promptsThen: number }[] = [];
    let release: () => void = noop;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const running = runner.run(
      params({
        onSessionStarted: async (started) => {
          seen.push({ started, promptsThen: fake.prompts.length });
          await gate;
        },
      }),
    );
    await vi.waitFor(() => {
      expect(seen).toHaveLength(1);
    });
    // Held: nothing reached the model while the anchor was being written.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(fake.prompts).toEqual([]);
    release();
    const result = await running;
    expect(seen[0]).toEqual({
      started: {
        providerSessionId: result.sessionId,
        link: { harness: 'dsh', model: 'openrouter/qwen3.8', cwd: CWD, lookOnly: false },
      },
      promptsThen: 0,
    });
    expect(fake.prompts).toEqual(['go']);
  });

  it('a failed anchor write fails the run before any prompt', async () => {
    const store = new Map<string, FakeSessionState>();
    const { fake, runner } = drive(store, 'dsh');
    const failed = runner.run(
      params({ onSessionStarted: () => Promise.reject(new Error('anchor write fenced')) }),
    );
    await expect(failed).rejects.toBeInstanceOf(HeadlessRunError);
    await expect(failed).rejects.toThrow('anchor write fenced');
    expect(fake.prompts).toEqual([]);
  });

  it('dsh-shaped: a resumed drive records only its own requests and usage; history is never priced', async () => {
    const store = new Map<string, FakeSessionState>();
    const first = await drive(store, 'dsh', [SAY, SAY]).runner.run(
      params({ onTurnEnd: () => Promise.resolve('once more'), maxFollowUps: 1 }),
    );
    expect(first.requests?.map((r) => r.index)).toEqual([1, 2]);
    expect(first.baseline).toBeUndefined();

    const price = vi.fn((input: { requests: readonly ModelRequest[] }) =>
      Promise.resolve(input.requests.map(() => ({ costUsd: 1, costSource: 'charged' as const }))),
    );
    const slow: FakeScript[number] = [
      { kind: 'wait', ms: 80 },
      { kind: 'text', text: 'done' },
      { kind: 'end', stopReason: 'end_turn' },
    ];
    const resumed = await drive(store, 'dsh', [slow], { price }).runner.run(
      params({ resume: first.sessionId, maxBudgetUsd: 1.5 }),
    );
    expect(resumed.requests?.map((r) => r.index)).toEqual([3]);
    expect(resumed.usage).toEqual(usageAfter(1));
    expect(resumed.baseline).toEqual({ usage: usageAfter(2), maxRequestIndex: 2, costUsd: null });
    // The live budget priced this drive's request at most — never 1 or 2 — so a $1.50 cap that
    // two earlier requests would have blown is not hit.
    const priced = price.mock.calls.flatMap(([input]) => input.requests.map((r) => r.index));
    expect(priced.every((index) => index > 2)).toBe(true);
    expect(resumed.stopReason).toBe('end_turn');
  });

  it('Codex-shaped: no requests, the cumulative usage less the baseline', async () => {
    const store = new Map<string, FakeSessionState>();
    const first = await drive(store, 'codex').runner.run(params());
    expect(first.usage).toEqual(usageAfter(1));
    const resumed = await drive(store, 'codex').runner.run(params({ resume: first.sessionId }));
    expect(resumed.requests).toBeUndefined();
    expect(resumed.usage).toEqual(usageAfter(1));
    expect(resumed.baseline?.usage).toEqual(usageAfter(1));
  });

  it('a resumed drive’s caps count from zero', async () => {
    const store = new Map<string, FakeSessionState>();
    const twoCalls: FakeScript[number] = [
      { kind: 'toolCall', title: 'bash' },
      { kind: 'toolCall', title: 'bash' },
      { kind: 'text', text: 'done' },
      { kind: 'end', stopReason: 'end_turn' },
    ];
    const first = await drive(store, 'dsh', [twoCalls]).runner.run(params({ maxTurns: 3 }));
    expect(first.stopReason).toBe('end_turn');
    // Two more tool calls on the resumed drive: 4 in the session, 2 in this drive, under 3.
    const resumed = await drive(store, 'dsh', [twoCalls]).runner.run(
      params({ resume: first.sessionId, maxTurns: 3 }),
    );
    expect(resumed.stopReason).toBe('end_turn');
    expect(resumed.numTurns).toBeLessThan(4);
  });

  it('three resumes in a row neither double nor drop', async () => {
    const store = new Map<string, FakeSessionState>();
    const first = await drive(store, 'dsh').runner.run(params());
    const drives = [first];
    for (let i = 0; i < 3; i += 1) {
      drives.push(await drive(store, 'dsh').runner.run(params({ resume: first.sessionId })));
    }
    const recorded = drives.flatMap((d) => d.requests?.map((r) => r.index) ?? []);
    expect(recorded).toEqual([1, 2, 3, 4]);
    const tokens = drives.reduce((sum, d) => sum + d.usage.totalTokens, 0);
    expect(tokens).toBe(usageAfter(4).totalTokens);
  });
});

// CR-15: a record of indexed requests with no start (Codex's rollout, read by its parser), whose
// usage is cumulative and kept apart from its requests. `afterRead` runs after every read, as
// the harness keeps writing between them.
interface RequestRecord {
  requests: ModelRequest[];
  usage: TokenUsage;
  afterRead?: ((read: number) => void) | undefined;
  unreadable?: (read: number) => boolean;
}

function nullStart(index: number, prompt = 1): ModelRequest {
  return {
    ...request(index),
    prompt,
    provider: null,
    model: 'gpt-6.1-sol',
    startedAt: null,
    endedAt: `2026-01-05T09:00:${String(index).padStart(2, '0')}.000Z`,
  };
}

function tokensOf(count: number): TokenUsage {
  return { inputTokens: 100 * count, outputTokens: 10 * count, totalTokens: 110 * count };
}

function recordDrive(
  record: RequestRecord,
  store: Map<string, FakeSessionState>,
  logger = silentLogger,
) {
  let reads = 0;
  const profile: LaunchProfile = {
    ...profileOf(store, 'codex'),
    recordedSession: () => {
      reads += 1;
      const read = reads;
      if (record.unreadable?.(read) === true) {
        return Promise.reject(new Error('EACCES: rollout unreadable'));
      }
      const recorded = { usage: record.usage, requests: [...record.requests] };
      record.afterRead?.(read);
      return Promise.resolve(recorded);
    },
  };
  const fake = createFakeAcpAgent({ script: [SAY] }, store);
  return new AcpHeadlessRunner(
    {
      profile,
      routes: routesThrough('openrouter'),
      host,
      dataDir: '/data',
      spawn: () => fake.spawn(),
    },
    logger,
  );
}

const indicesOf = (result: { requests?: ModelRequest[] }): number[] =>
  result.requests?.map((r) => r.index) ?? [];

describe('the ACP headless runner, resumed on null-start requests', () => {
  it('drops the baseline, keeps a tail completed since and three appends', async () => {
    const store = new Map<string, FakeSessionState>();
    const record: RequestRecord = { requests: [nullStart(1), nullStart(2)], usage: tokensOf(2) };
    const first = await recordDrive(record, store).run(params());
    expect(indicesOf(first)).toEqual([1, 2]);

    // Record 3 was half-written at the baseline read; it completes, and 4–6 are appended.
    record.afterRead = (read) => {
      if (read !== 1) return;
      record.requests = [1, 2, 3, 4, 5, 6].map((i) => nullStart(i, i > 3 ? 2 : 1));
      record.usage = tokensOf(6);
    };
    const resumed = await recordDrive(record, store).run(params({ resume: first.sessionId }));
    expect(resumed.baseline).toEqual({ usage: tokensOf(2), maxRequestIndex: 2, costUsd: null });
    expect(indicesOf(resumed)).toEqual([3, 4, 5, 6]);
    expect(resumed.requests?.every((r) => r.startedAt === null)).toBe(true);
    expect(resumed.usage).toEqual(tokensOf(4));
  });

  it('a repeated response id moves the usage but takes no index', async () => {
    const store = new Map<string, FakeSessionState>();
    const record: RequestRecord = { requests: [nullStart(1)], usage: tokensOf(1) };
    const first = await recordDrive(record, store).run(params());
    record.afterRead = (read) => {
      if (read !== 1) return;
      // Two records written, the second repeating the first's response id: one request.
      record.requests = [nullStart(1), nullStart(2)];
      record.usage = tokensOf(3);
    };
    const resumed = await recordDrive(record, store).run(params({ resume: first.sessionId }));
    expect(indicesOf(resumed)).toEqual([2]);
    expect(resumed.usage).toEqual(tokensOf(2));
  });

  it('an empty baseline keeps every request', async () => {
    const store = new Map<string, FakeSessionState>();
    const record: RequestRecord = { requests: [], usage: tokensOf(0) };
    const first = await recordDrive(record, store).run(params());
    expect(indicesOf(first)).toEqual([]);
    record.afterRead = (read) => {
      if (read === 1) record.requests = [nullStart(1), nullStart(2)];
    };
    const resumed = await recordDrive(record, store).run(params({ resume: first.sessionId }));
    expect(resumed.baseline?.maxRequestIndex).toBeNull();
    expect(indicesOf(resumed)).toEqual([1, 2]);
  });

  it('an unreadable baseline warns and over-counts, never drops a request', async () => {
    const store = new Map<string, FakeSessionState>();
    const record: RequestRecord = { requests: [nullStart(1), nullStart(2)], usage: tokensOf(2) };
    const first = await recordDrive(record, store).run(params());
    const warn = vi.fn();
    const logger = { ...silentLogger, warn } as unknown as Logger;
    // The baseline read fails; record 3 is written during the drive.
    record.unreadable = (read) => read === 1;
    record.requests = [nullStart(1), nullStart(2), nullStart(3)];
    const resumed = await recordDrive(record, store, logger).run(
      params({ resume: first.sessionId }),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: first.sessionId }),
      'acp.headless.recorded_session.unreadable',
    );
    expect(resumed.baseline).toEqual({ usage: null, maxRequestIndex: null, costUsd: null });
    expect(indicesOf(resumed)).toEqual([1, 2, 3]);
  });

  it('a record completed between two drives is priced by neither; one after the baseline once (dq-1)', async () => {
    const store = new Map<string, FakeSessionState>();
    const record: RequestRecord = { requests: [nullStart(1)], usage: tokensOf(1) };
    // Record 2 completes after drive one's final read and before drive two's baseline.
    record.afterRead = () => {
      record.requests = [nullStart(1), nullStart(2)];
      record.afterRead = undefined;
    };
    const first = await recordDrive(record, store).run(params());
    expect(indicesOf(first)).toEqual([1]);

    // Record 3 completes after drive two's baseline; record 4 after its final read.
    record.afterRead = (read) => {
      record.requests =
        read === 1 ? [1, 2, 3].map((i) => nullStart(i)) : [1, 2, 3, 4].map((i) => nullStart(i));
    };
    const second = await recordDrive(record, store).run(params({ resume: first.sessionId }));
    expect(second.baseline?.maxRequestIndex).toBe(2);
    expect(indicesOf(second)).toEqual([3]);

    // Across both drives: 2 is lost (accepted, no reconciliation), and 4, with no later drive,
    // stays absent.
    expect([...indicesOf(first), ...indicesOf(second)]).toEqual([1, 3]);
    expect(record.requests.map((r) => r.index)).toEqual([1, 2, 3, 4]);
  });
});
