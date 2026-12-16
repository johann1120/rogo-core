// _plans/headless-completion-checks.md Phase 2 — a run that ends its turn
// unfinished is told what is missing on the SAME session, instead of the step
// failing and a retry paying for the whole run again.
//
// Seen on prod 2026-09-23: `design_review_l2` made 38 tool calls, wrote
// "Submitting the L2 review." and ended its turn without the call.

import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { TokenUsage } from '../../../src/agent-execution/core/domain/agent.js';
import type {
  RunParams,
  TurnEndSnapshot,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionToolServer } from '../../../src/agent-execution/core/ports/session-tools.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import {
  createFakeAcpAgent,
  type FakeAcpAgentOptions,
  type FakeScript,
} from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

const SUBMIT = 'submit_design_review';
const PROSE = 'Submitting the L2 review.';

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

function submitTool(accept = true): SessionToolServer {
  return {
    serverName: 'design_review',
    tools: [
      {
        name: SUBMIT,
        description: 'Submit the review.',
        inputSchema: { verdict: z.unknown() },
        handler: () =>
          accept
            ? Promise.resolve({ content: [{ type: 'text' as const, text: 'accepted' }] })
            : Promise.reject(new Error('verdict: expected object, received string')),
      },
    ],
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

async function run(
  script: FakeScript,
  params: Partial<RunParams>,
  options: Omit<FakeAcpAgentOptions, 'script'> = {},
  runProfile: LaunchProfile = profile,
) {
  const fake = createFakeAcpAgent({ script, ...options });
  const runner = new AcpHeadlessRunner(
    {
      profile: runProfile,
      routes: routesThrough('ollama'),
      host,
      dataDir: '/data',
      spawn: () => fake.spawn(),
    },
    silentLogger,
  );
  const result = await runner.run({
    prompt: 'review the design',
    cwd: '/data/worktrees/cr-1',
    model: 'ollama/qwen3.8:27b',
    permissionMode: 'bypassPermissions',
    authMode: 'none',
    sessionTools: submitTool(),
    submitTool: SUBMIT,
    ...params,
  });
  return { result, fake };
}

// Follows up once with the given message, then is satisfied.
function followUpOnce(message = 'call it now'): {
  onTurnEnd: NonNullable<RunParams['onTurnEnd']>;
  seen: TurnEndSnapshot[];
} {
  const seen: TurnEndSnapshot[] = [];
  return {
    seen,
    onTurnEnd: (snapshot) => {
      seen.push(snapshot);
      return Promise.resolve(seen.length === 1 ? message : null);
    },
  };
}

const prose: FakeScript[number] = [
  { kind: 'text', text: PROSE },
  { kind: 'end', stopReason: 'end_turn' },
];
const submits: FakeScript[number] = [
  { kind: 'mcpCall', tool: SUBMIT, args: { verdict: {} } },
  { kind: 'end', stopReason: 'end_turn' },
];

describe('follow-ups on the same session', () => {
  it('resets finalText per prompt — a silent follow-up never reports the previous prose', async () => {
    const silent: FakeScript[number] = [{ kind: 'end', stopReason: 'end_turn' }];
    const { result } = await run([prose, silent], {
      onTurnEnd: () => Promise.resolve('call it now'),
      maxFollowUps: 1,
    });
    expect(result.followUps).toBe(1);
    expect(result.finalText).toBe('');
  });

  it('a cap that fires DURING a follow-up ends it as that cap, with the follow-up counted', async () => {
    const refusals: FakeScript[number] = [
      { kind: 'mcpCall', tool: SUBMIT, args: { verdict: 'x' } },
      { kind: 'mcpCall', tool: SUBMIT, args: { verdict: 'x' } },
      { kind: 'mcpCall', tool: SUBMIT, args: { verdict: 'x' } },
      { kind: 'end', stopReason: 'end_turn' },
    ];
    const { result } = await run([prose, refusals], {
      sessionTools: submitTool(false),
      maxRejectedSubmits: 2,
      onTurnEnd: () => Promise.resolve('call it now'),
      maxFollowUps: 2,
    });
    expect(result.stopReason).toBe('rejected_submits');
    expect(result.followUps).toBe(1);
  });
});

describe('usage across prompts', () => {
  const usage: TokenUsage = { inputTokens: 900, outputTokens: 90, totalTokens: 990 };

  it('reads the harness’s own record once, for the whole session', async () => {
    const asked: string[] = [];
    const recording: LaunchProfile = {
      ...profile,
      recordedSession: ({ sessionId }) => {
        asked.push(sessionId);
        return Promise.resolve({ usage, requests: [] });
      },
    };
    const { result } = await run(
      [prose, submits],
      { onTurnEnd: followUpOnce().onTurnEnd, maxFollowUps: 2 },
      {},
      recording,
    );
    expect(asked).toHaveLength(1);
    expect(result.usage).toEqual(usage);
    // On the last turn only, so a consumer summing the turns counts it once.
    expect(result.turns[0]?.usage).toBeUndefined();
    expect(result.turns[1]?.usage).toEqual(usage);
  });

  it('sums the prompt responses’ own counts when every prompt reported them', async () => {
    const { result } = await run(
      [prose, submits],
      { onTurnEnd: followUpOnce().onTurnEnd, maxFollowUps: 2 },
      { reportUsage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 } },
    );
    expect(result.usage).toMatchObject({ inputTokens: 200, outputTokens: 20, totalTokens: 220 });
  });
});

// Phase 7b — the soft deadline: a run still working shortly before the
// attempt's timeout is stopped and told, on the same session, to submit.
// The deadline has already passed, so it is asked at once: `working`'s wait is
// cut short by the cancel a deadline message makes, and `brief` ends on its own.
const working: FakeScript[number] = [
  { kind: 'text', text: 'reading…' },
  { kind: 'wait', ms: 5000 },
  { kind: 'end', stopReason: 'end_turn' },
];
const brief: FakeScript[number] = [
  { kind: 'text', text: 'reading…' },
  { kind: 'wait', ms: 20 },
  { kind: 'end', stopReason: 'end_turn' },
];

// Answers the deadline with a message and every end of turn with null.
function atDeadline(message: string | null): {
  onTurnEnd: NonNullable<RunParams['onTurnEnd']>;
  seen: TurnEndSnapshot[];
} {
  const seen: TurnEndSnapshot[] = [];
  return {
    seen,
    onTurnEnd: (snapshot) => {
      seen.push(snapshot);
      return Promise.resolve(snapshot.trigger === 'deadline' ? message : null);
    },
  };
}

describe('the soft deadline', () => {
  it('lets the run carry on when there is nothing to say', async () => {
    const check = atDeadline(null);
    const { result, fake } = await run([brief], {
      onTurnEnd: check.onTurnEnd,
      maxFollowUps: 2,
      softDeadlineAt: Date.now() - 1,
    });
    expect(fake.prompts).toHaveLength(1);
    expect(result.stopReason).toBe('end_turn');
    expect(result.followUps).toBeUndefined();
  });

  it('fires outside maxFollowUps, and only once', async () => {
    const check = atDeadline('Submit now.');
    const dispositions: string[] = [];
    const { result, fake } = await run([working, brief], {
      onTurnEnd: check.onTurnEnd,
      onFollowUpDisposition: (snapshot, disposition) => {
        dispositions.push(`${snapshot.trigger}:${disposition}`);
        return Promise.resolve();
      },
      softDeadlineAt: Date.now() - 1,
    });
    expect(fake.prompts).toHaveLength(2);
    expect(check.seen.filter((s) => s.trigger === 'deadline')).toHaveLength(1);
    expect(result.followUps).toBe(1);
    expect(dispositions).toEqual(['deadline:sent']);
  });

  it('never fires without onTurnEnd', async () => {
    const { fake } = await run([[{ kind: 'wait', ms: 100 }, ...prose]], {
      softDeadlineAt: Date.now() + 20,
    });
    expect(fake.prompts).toHaveLength(1);
  });

  it('does not fire once the run has finished', async () => {
    const check = atDeadline('Submit now.');
    await run([submits], { onTurnEnd: check.onTurnEnd, softDeadlineAt: Date.now() + 5000 });
    expect(check.seen.map((s) => s.trigger)).toEqual([]);
  });
});

// prod 2026-09-25, `release_planner` on gpt-6-luna over dsh: an accepted
// submit, then a completed reply with no content — dsh retried it five times
// and failed the prompt, and the step failed with the deliverable in hand.
describe('a turn the harness failed for ending empty', () => {
  const EMPTY = 'model "@preset/gpt-6-luna" returned a completed response with no content';
  const emptyAware: LaunchProfile = {
    ...profile,
    emptyTurn: (error) => error instanceof Error && error.message.includes('no content'),
  };
  const submitsThenEmpty: FakeScript[number] = [
    { kind: 'mcpCall', tool: SUBMIT, args: { verdict: {} } },
    { kind: 'fail', message: EMPTY },
  ];

  it('is an end of turn: with nothing left to fix, the run delivers', async () => {
    const seen: TurnEndSnapshot[] = [];
    const { result, fake } = await run(
      [submitsThenEmpty],
      {
        onTurnEnd: (snapshot) => {
          seen.push(snapshot);
          return Promise.resolve(null);
        },
        maxFollowUps: 3,
      },
      {},
      emptyAware,
    );
    expect(seen.map((s) => s.trigger)).toEqual(['end_turn']);
    expect(fake.prompts).toHaveLength(1);
    expect(result.stopReason).toBe('end_turn');
    expect(result.turns[0]?.toolCalls).toHaveLength(1);
  });

  it('is followed up on the same session when the run has not delivered', async () => {
    const check = followUpOnce('You ended your turn without calling it.');
    const { result, fake } = await run(
      [[{ kind: 'fail', message: EMPTY }], submits],
      { onTurnEnd: check.onTurnEnd, maxFollowUps: 3 },
      {},
      emptyAware,
    );
    expect(fake.prompts).toHaveLength(2);
    expect(fake.prompts[1]).toContain('You ended your turn without calling it.');
    expect(fake.sessions.size).toBe(1);
    expect(result.followUps).toBe(1);
    expect(result.stopReason).toBe('end_turn');
  });

  it('still fails the run for any other prompt error', async () => {
    await expect(
      run(
        [[{ kind: 'fail', message: 'provider 503' }]],
        { onTurnEnd: () => Promise.resolve(null), maxFollowUps: 3 },
        {},
        emptyAware,
      ),
    ).rejects.toThrow('provider 503');
  });

  it('still fails the run on a harness that does not name empty turns', async () => {
    await expect(
      run([submitsThenEmpty], { onTurnEnd: () => Promise.resolve(null), maxFollowUps: 3 }),
    ).rejects.toThrow('no content');
  });
});
