// in-session-doer-validation 5.5 — drop site B: once a runner's `maxFollowUps` is spent it stops
// asking `onTurnEnd`, so whatever the caller would have said there was lost unrecorded. Both
// runners now tell the caller instead (`onFollowUpBoundReached`), at a clean end of turn only.
// A bound of 0 (`maxFollowUps = 0`) is told too, at the first clean end of turn, and sends nothing:
// that is where the obligation judge still judges the last submit and records its findings
// `dropped` (one-citation-reader-and-shared-helpers 1.3). Before, at 0 nobody was told, so the judge
// never ran and the answers went out `not_checked`. The Claude Code conversation is driven
// directly, and the runner over a stub SDK; the ACP runner over its fake agent.

import type { Logger } from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type {
  RunParams,
  TurnEndSnapshot,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionToolServer } from '../../../src/agent-execution/core/ports/session-tools.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { ClaudeAgentSdkRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeAgentSdkRunner.js';
import {
  type ConversationState,
  FollowUpConversation,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/follow-up-conversation.js';
import type { SdkMessage } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import { createFakeAcpAgent, type FakeScript } from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';
import { CLAUDE_STREAMS, stubSdk } from '../../_helpers/claude-sdk-streams.js';

const RESULT = { type: 'result' } as unknown as SdkMessage;
const noop = (): undefined => undefined;

// An `onTurnEnd` that always has something to say, and a recorder of the bound being reached.
function caller(): {
  params: Pick<RunParams, 'onTurnEnd' | 'onFollowUpBoundReached'>;
  asked: () => number;
  reached: TurnEndSnapshot[];
} {
  let asked = 0;
  const reached: TurnEndSnapshot[] = [];
  return {
    asked: () => asked,
    reached,
    params: {
      onTurnEnd: () => {
        asked += 1;
        return Promise.resolve('fix it');
      },
      onFollowUpBoundReached: (snapshot) => {
        reached.push(snapshot);
        return Promise.resolve();
      },
    },
  };
}

function conversation(params: Partial<RunParams>, stopReason = 'end_turn') {
  const state: ConversationState = {
    sessionId: 's-1',
    turns: [],
    modelTurns: 0,
    stopReason,
    finalText: 'Done.',
  };
  return new FollowUpConversation(
    { prompt: 'go', cwd: '/w', model: 'm', authMode: 'none', ...params },
    state,
    noop,
  );
}

describe('the Claude Code conversation', () => {
  it('tells the caller once the bound is spent, and asks onTurnEnd no more', async () => {
    const run = caller();
    const talk = conversation({ ...run.params, maxFollowUps: 1 });
    await talk.after(RESULT);
    await talk.after(RESULT);
    expect(run.asked()).toBe(1);
    expect(run.reached.map((snapshot) => snapshot.trigger)).toStrictEqual(['end_turn']);
    expect(talk.followUps()).toBe(1);
  });

  it('a bound of 0 is told once, at the first clean turn end, and sends nothing', async () => {
    const zero = caller();
    const talk = conversation({ ...zero.params, maxFollowUps: 0, softMaxTurns: 100 });
    await talk.after(RESULT);
    await talk.after(RESULT);
    expect(zero.reached.map((snapshot) => snapshot.trigger)).toStrictEqual(['end_turn']);
    expect(zero.asked()).toBe(0);
    expect(talk.followUps()).toBe(0);
  });

  it('nobody is told after a turn that did not end cleanly, nor on a run with no onTurnEnd', async () => {
    const capped = caller();
    const atCap = conversation({ ...capped.params, maxFollowUps: 0 }, 'max_turns');
    await atCap.after(RESULT);
    expect(capped.reached).toStrictEqual([]);

    const reached: TurnEndSnapshot[] = [];
    const unasked = conversation({
      onFollowUpBoundReached: (snapshot) => {
        reached.push(snapshot);
        return Promise.resolve();
      },
    });
    await unasked.after(RESULT);
    expect(reached).toStrictEqual([]);
  });

  it('a recorder that throws changes nothing about the run', async () => {
    let told = 0;
    const talk = conversation({
      onTurnEnd: () => Promise.resolve('fix it'),
      onFollowUpBoundReached: () => {
        told += 1;
        return Promise.reject(new Error('boom'));
      },
      maxFollowUps: 1,
    });
    await talk.after(RESULT);
    await expect(talk.after(RESULT)).resolves.toBeUndefined();
    expect(told).toBe(1);
    expect(talk.followUps()).toBe(1);
  });
});

// The runner, not only its conversation: at a bound of 0 with nothing else to ask (no turn budget,
// no deadline, no step-in) it used to send one string prompt and open no conversation at all, so
// the turn end was never reached. It opens one now, to tell the caller there.
describe('the Claude Code runner', () => {
  beforeEach(() => {
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'fixture-oauth-token');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('a bound of 0: told once at the end of its one turn, and no follow-up sent', async () => {
    const check = caller();
    const runner = new ClaudeAgentSdkRunner(silentLogger, () =>
      Promise.resolve(stubSdk(CLAUDE_STREAMS['success'] ?? [])),
    );
    const result = await runner.run({
      prompt: 'review the design',
      cwd: '/data/worktrees/cr-1',
      model: 'claude-sonnet-5-5',
      permissionMode: 'bypassPermissions',
      authMode: 'subscription',
      settingSources: [],
      ...check.params,
      maxFollowUps: 0,
    });
    expect(result.stopReason).toBe('end_turn');
    expect(check.reached.map((snapshot) => snapshot.trigger)).toStrictEqual(['end_turn']);
    expect(check.reached[0]?.finalText).toBe('done');
    expect(check.asked()).toBe(0);
    expect(result.followUps).toBe(0);
  });

  it('a run with no recorder at a bound of 0 is unchanged: one string prompt, nothing asked', async () => {
    const prompts: unknown[] = [];
    let asked = 0;
    const sdk = stubSdk(CLAUDE_STREAMS['success'] ?? []);
    const runner = new ClaudeAgentSdkRunner(silentLogger, () =>
      Promise.resolve({
        ...sdk,
        query: (args) => {
          prompts.push(args.prompt);
          return sdk.query(args);
        },
      }),
    );
    const result = await runner.run({
      prompt: 'review the design',
      cwd: '/data/worktrees/cr-1',
      model: 'claude-sonnet-5-5',
      permissionMode: 'bypassPermissions',
      authMode: 'subscription',
      settingSources: [],
      onTurnEnd: () => {
        asked += 1;
        return Promise.resolve('fix it');
      },
      maxFollowUps: 0,
    });
    expect(prompts).toStrictEqual(['review the design']);
    expect(asked).toBe(0);
    expect(result.followUps).toBeUndefined();
  });
});

// ── the ACP runner ───────────────────────────────────────────────────────────

const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;
const SUBMIT = 'submit_design_review';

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

function submitTool(): SessionToolServer {
  return {
    serverName: 'design_review',
    tools: [
      {
        name: SUBMIT,
        description: 'Submit the review.',
        inputSchema: { verdict: z.unknown() },
        handler: () => Promise.resolve({ content: [{ type: 'text' as const, text: 'accepted' }] }),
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

async function run(script: FakeScript, params: Partial<RunParams>) {
  const fake = createFakeAcpAgent({ script });
  const runner = new AcpHeadlessRunner(
    {
      profile,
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

const prose: FakeScript[number] = [
  { kind: 'text', text: 'Submitting the review.' },
  { kind: 'end', stopReason: 'end_turn' },
];

describe('the ACP runner', () => {
  it('tells the caller once the bound is spent, and asks onTurnEnd no more', async () => {
    const check = caller();
    const { result, fake } = await run([prose, prose, prose], {
      ...check.params,
      maxFollowUps: 1,
    });
    expect(check.asked()).toBe(1);
    expect(fake.prompts).toHaveLength(2);
    expect(check.reached.map((snapshot) => snapshot.trigger)).toStrictEqual(['end_turn']);
    expect(check.reached[0]?.turns).toHaveLength(2);
    expect(result.followUps).toBe(1);
  });

  it('a bound of 0 is told once, at the end of the one prompt, and sends nothing', async () => {
    const check = caller();
    const { result, fake } = await run([prose, prose], { ...check.params, maxFollowUps: 0 });
    expect(check.reached.map((snapshot) => snapshot.trigger)).toStrictEqual(['end_turn']);
    expect(check.reached[0]?.turns).toHaveLength(1);
    expect(check.asked()).toBe(0);
    expect(fake.prompts).toHaveLength(1);
    expect(result.followUps ?? 0).toBe(0);
  });

  it('a run with no onTurnEnd is asked nothing and tells nobody', async () => {
    const reached: TurnEndSnapshot[] = [];
    const { fake } = await run([prose], {
      onFollowUpBoundReached: (snapshot) => {
        reached.push(snapshot);
        return Promise.resolve();
      },
    });
    expect(reached).toStrictEqual([]);
    expect(fake.prompts).toHaveLength(1);
  });
});
