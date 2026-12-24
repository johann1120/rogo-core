// The Claude Code headless runner, resumed (_plans/mvp-rework/01-session-resume.md, step 7;
// Decisions 1, 2 and 4), over a stub SDK replaying recorded streams:
//
//   - a fresh drive passes a `sessionId` chosen before the spawn, and names it to
//     `onSessionStarted` before `query()` runs
//   - a resume passes `resume` (and no `sessionId`); a fork of an expired takeover passes
//     `resume`, `forkSession` and a NEW `sessionId`, and the anchor moves to the fork
//   - every drive passes the agent's full `maxBudgetUsd` and `maxTurns`
//   - the reported cost follows the spike: the SDK's total is cumulative on a resumed success and
//     a resumed cap end; the drive's own is the total less the transcript's saved total, and the
//     cumulative value rides beside it for the anchor
//   - under a lease the CLI is spawned through the leash
//   - the saved total is the transcript's LAST `cost-state` line; a torn line is none

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ResumeRefusedError,
  type RunParams,
  type RunSessionStarted,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionLeash } from '../../../src/agent-execution/core/ports/SessionLease.port.js';
import { ClaudeAgentSdkRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeAgentSdkRunner.js';
import { savedCostOf } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/cost-state.js';
import { getLogger } from '../../../src/logger.js';
import { CLAUDE_STREAMS, stubSdk } from '../../_helpers/claude-sdk-streams.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function params(overrides: Partial<RunParams> = {}): RunParams {
  return {
    prompt: 'go',
    cwd: '/data/worktrees/cr-31',
    model: 'claude-sonnet-5-5',
    maxTurns: 40,
    maxBudgetUsd: 5,
    authMode: 'subscription',
    ...overrides,
  };
}

// A runner over `stream` with the cumulative total of the result rewritten to `totalCostUsd`,
// the transcript's saved total `saved`, and every order of events recorded.
function runnerOver(
  streamName: 'success' | 'budget',
  totalCostUsd: number,
  saved: number | null = 0,
  transcript = true,
): { runner: ClaudeAgentSdkRunner; options: () => Record<string, unknown>; events: string[] } {
  const events: string[] = [];
  let seen: Record<string, unknown> = {};
  const stream = (new Map(Object.entries(CLAUDE_STREAMS)).get(streamName) ?? []).map((message) =>
    message['type'] === 'result' ? { ...message, total_cost_usd: totalCostUsd } : message,
  );
  const sdk = stubSdk(stream, (options) => {
    events.push('query');
    seen = options;
  });
  const runner = new ClaudeAgentSdkRunner(
    getLogger(),
    () => Promise.resolve(sdk),
    (_cwd, sessionId) => {
      events.push(`saved:${sessionId}`);
      return Promise.resolve(saved);
    },
    () => Promise.resolve(transcript),
  );
  return { runner, options: () => seen, events };
}

function anchorRecorder(events: string[]) {
  const started: RunSessionStarted[] = [];
  return {
    started,
    onSessionStarted: (s: RunSessionStarted) => {
      events.push(`anchor:${s.providerSessionId}`);
      started.push(s);
      return Promise.resolve();
    },
  };
}

describe('the Claude Code headless runner, resumed', () => {
  beforeEach(() => {
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'fixture-oauth-token');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('a fresh drive passes a sessionId chosen before the spawn, named to the anchor first', async () => {
    const { runner, options, events } = runnerOver('success', 0.0148);
    const anchor = anchorRecorder(events);
    const result = await runner.run(params({ onSessionStarted: anchor.onSessionStarted }));

    const sessionId = options()['sessionId'];
    expect(sessionId).toMatch(UUID);
    expect(options()['resume']).toBeUndefined();
    expect(options()['forkSession']).toBeUndefined();
    expect(events).toEqual([`anchor:${String(sessionId)}`, 'query']);
    expect(anchor.started[0]?.link).toEqual({
      harness: 'claude_code',
      model: 'claude-sonnet-5-5',
      cwd: '/data/worktrees/cr-31',
      lookOnly: false,
    });
    // A fresh drive's cost is the SDK's total; nothing rides beside it.
    expect(result.totalCostUsd).toBe(0.0148);
    expect(result.sessionCostUsd).toBeUndefined();
    expect(result.baseline).toBeUndefined();
  });

  it('a resume passes resume and no sessionId; its cost is the total less the saved total', async () => {
    // Spike r2: a resumed success reports 0.0157971 in total over a saved 0.014766.
    const { runner, options, events } = runnerOver('success', 0.015_797_1, 0.014_766);
    const anchor = anchorRecorder(events);
    const result = await runner.run(
      params({ resume: 'prov-1', onSessionStarted: anchor.onSessionStarted }),
    );

    expect(options()['resume']).toBe('prov-1');
    expect(options()['sessionId']).toBeUndefined();
    expect(options()['forkSession']).toBeUndefined();
    expect(events).toEqual(['saved:prov-1', 'anchor:prov-1', 'query']);
    expect(result.totalCostUsd).toBeCloseTo(0.015_797_1 - 0.014_766, 10);
    expect(result.sessionCostUsd).toBe(0.015_797_1);
    expect(result.baseline).toEqual({ usage: null, maxRequestIndex: null, costUsd: 0.014_766 });
  });

  // run-logging 3.5 (old → new): a saved total that could not be read was a 0 USD baseline, so the
  // drive reported the session's whole cumulative cost as its own; now its own cost is unknown.
  it('refuses a resume whose transcript is not there, before the anchor and the query', async () => {
    const { runner, events } = runnerOver('success', 0.0148, 0, false);
    const anchor = anchorRecorder(events);
    const refused = runner.run(
      params({ resume: 'gone-session', onSessionStarted: anchor.onSessionStarted }),
    );
    await expect(refused).rejects.toBeInstanceOf(ResumeRefusedError);
    expect(events).toEqual([]);
    expect(anchor.started).toEqual([]);
  });

  it('a resume whose saved total cannot be read reports its own cost unknown, never the whole total', async () => {
    const { runner } = runnerOver('success', 0.015_797_1, null);
    const result = await runner.run(params({ resume: 'prov-1' }));

    expect(result.totalCostUsd).toBeNull();
    expect(result.sessionCostUsd).toBe(0.015_797_1);
    expect(result.baseline).toEqual({ usage: null, maxRequestIndex: null, costUsd: null });
  });

  it('a resumed budget-cap end: the drive’s own spend, and the cumulative value for the anchor', async () => {
    // Spike r4: a cap end at 0.0664271 in total, the transcript having saved 0.0425261.
    const { runner } = runnerOver('budget', 0.066_427_1, 0.042_526_1);
    const result = await runner.run(params({ resume: 'prov-1' }));
    expect(result.stopReason).toBe('budget');
    expect(result.totalCostUsd).toBeCloseTo(0.066_427_1 - 0.042_526_1, 10);
    expect(result.sessionCostUsd).toBe(0.066_427_1);
  });

  it('a fork passes resume, forkSession and a NEW sessionId, and the anchor moves to the fork', async () => {
    const { runner, options, events } = runnerOver('success', 0.02, 0.01);
    const anchor = anchorRecorder(events);
    await runner.run(
      params({ resume: 'prov-1', forkSession: true, onSessionStarted: anchor.onSessionStarted }),
    );

    expect(options()['resume']).toBe('prov-1');
    expect(options()['forkSession']).toBe(true);
    const fork = options()['sessionId'];
    expect(fork).toMatch(UUID);
    expect(fork).not.toBe('prov-1');
    expect(anchor.started[0]?.providerSessionId).toBe(fork);
  });

  it('every drive passes the agent’s full maxBudgetUsd and maxTurns, resumed or not', async () => {
    for (const resume of [undefined, 'prov-1']) {
      const { runner, options } = runnerOver('success', 0.5, resume === undefined ? 0 : 4.9);
      await runner.run(params(resume === undefined ? {} : { resume }));
      expect(options()['maxBudgetUsd']).toBe(5);
      expect(options()['maxTurns']).toBe(40);
    }
  });

  it('a failed anchor write stops the drive before query() runs', async () => {
    const { runner, events } = runnerOver('success', 0.01);
    await expect(
      runner.run(params({ onSessionStarted: () => Promise.reject(new Error('anchor fenced')) })),
    ).rejects.toThrow('anchor fenced');
    expect(events).not.toContain('query');
  });

  it('under a lease, the CLI is spawned through the leash', async () => {
    const { runner, options } = runnerOver('success', 0.01);
    const leash = {
      key: 'step:k',
      epoch: 1,
      takeover: 'fresh',
      timings: {},
      lost: new AbortController().signal,
      onGrant: () => noop,
      currentGrantMs: () => 1000,
      adopt: noop,
      assertHeld: () => Promise.resolve(),
    } as unknown as SessionLeash;
    await runner.run(params({ leash }));
    expect(typeof options()['spawnClaudeCodeProcess']).toBe('function');

    const { runner: bare, options: bareOptions } = runnerOver('success', 0.01);
    await bare.run(params());
    expect(bareOptions()['spawnClaudeCodeProcess']).toBeUndefined();
  });
});

function noop(): void {
  /* nothing */
}

describe('the saved total in a Claude transcript', () => {
  it('is the last cost-state line’s, and a torn last line is none', () => {
    const lines = [
      JSON.stringify({ type: 'user', message: 'hi' }),
      JSON.stringify({ type: 'cost-state', totalCostUSD: 0.014_766 }),
      JSON.stringify({ type: 'assistant', text: 'mentions "cost-state" in passing' }),
      JSON.stringify({ type: 'cost-state', totalCostUSD: 0.015_797_1 }),
      '{"type":"cost-state","totalCostUSD":0.09',
    ];
    expect(savedCostOf(lines.join('\n'))).toBe(0.015_797_1);
    expect(savedCostOf(JSON.stringify({ type: 'user' }))).toBeNull();
  });
});
