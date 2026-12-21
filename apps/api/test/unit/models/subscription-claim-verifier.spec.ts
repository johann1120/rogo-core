// verified-review-cycle 3.2 — the reading claim verifier on the subscription: one headless run per
// batch with the repository's read tools, in the worktree (a look-only copy where the harness needs
// one), one OPEN question per claim that never carries the claim's answer, a certificate parsed from
// its reply and compared to the claim's `expected` here. Bounded per claim: turns and wall clock.
// On a fake Codex runner.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type IHeadlessAgentRunner,
  type RunParams,
  type RunResult,
  registerHeadlessRunner,
  resetHeadlessRunners,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { noRun } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import type {
  ClaimVerifierItem,
  ClaimVerifierRequest,
} from '../../../src/governance/core/ports/ClaimVerifier.port.js';
import {
  CLAIM_VERIFIER_PROMPT_VERSION,
  questionOf,
  verdictOf,
} from '../../../src/models/infrastructure/agents/subscriptions/claim-verifier-prompt.js';
import { SubscriptionClaimVerifier } from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionClaimVerifier.js';
import {
  registerFrozenSettings,
  resetFrozenSettings,
} from '../../../src/platform/core/ports/FrozenSettings.port.js';
import { registerSettings, resetSettings } from '../../../src/platform/core/ports/Settings.port.js';
import { FakeFrozenSettings } from '../../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { verifierAgent, verifierAgentOf } from '../../_helpers/claim-verifier-agent.js';

const silent = { info: vi.fn(), warn: vi.fn() };

const ORDER: ClaimVerifierItem = {
  claimId: 'k1',
  kind: 'order',
  subject: { path: 'src/trace/recordAgentTrace.ts', symbol: 'recordAgentTrace' },
  // Claimed: recordTurns first — named second in the neutral order.
  expected: ['recordTurns', 'recordRequests'],
};
const FIELDS: ClaimVerifierItem = {
  claimId: 'k2',
  kind: 'fields',
  subject: { path: 'src/log.ts', symbol: 'run.finished' },
  expected: ['runId', 'status'],
};
const LOOK_ONLY = {
  open: () => Promise.reject(new Error('not opened by a fake runner')),
  changes: () => Promise.reject(new Error('n/a')),
  remove: () => Promise.resolve(),
};

function request(over: Partial<ClaimVerifierRequest> = {}): ClaimVerifierRequest {
  return {
    items: [ORDER],
    workspace: { cwd: '/worktrees/cr-5', lookOnlyCopy: LOOK_ONLY },
    budget: { turnsPerClaim: 10, msPerClaim: 60_000 },
    scope: { repositoryId: 'repo-1', changeRequestId: 'cr-5' },
    maxUpstreamRetries: 2,
    correlationId: 'corr-1',
    ...over,
  };
}

function codexAnswering(
  reply: string | Error | ((params: RunParams) => Promise<RunResult>),
  over: Partial<RunResult> = {},
): { asked: RunParams[] } {
  const asked: RunParams[] = [];
  const runner: IHeadlessAgentRunner = {
    run(params) {
      asked.push(params);
      if (typeof reply === 'function') return reply(params);
      if (reply instanceof Error) return Promise.reject(reply);
      return Promise.resolve({ ...noRun(), finalText: reply, ...over });
    },
  };
  registerHeadlessRunner('codex', runner);
  return { asked };
}

function answer(...answers: Record<string, unknown>[]): string {
  return JSON.stringify({ answers });
}

const ORDER_ANSWER = {
  claimId: 'k1',
  premises: ['`recordAgentTrace` calls both, in sequence.'],
  steps: [
    { locator: 'src/trace/recordAgentTrace.ts:41', shows: 'await recordRequests(run)' },
    // An absolute path inside a look-only copy: taken repo-relative.
    {
      locator: '/src/x-worktrees/cr-5.look-only/abc-123/src/trace/recordAgentTrace.ts:42',
      shows: 'await recordTurns(run)',
    },
  ],
  filesRead: ['/worktrees/cr-5/src/trace/recordAgentTrace.ts', 'src/trace/requests.ts'],
  answer: 'recordRequests',
};

beforeEach(() => {
  registerFrozenSettings(new FakeFrozenSettings());
  registerSettings(new FakeSettings());
});

afterEach(() => {
  resetHeadlessRunners();
  resetFrozenSettings();
  resetSettings();
});

describe('the question', () => {
  it('is open: never the claim’s answer, the two steps of an order in a neutral order', () => {
    const asked = questionOf(ORDER);
    expect(asked).toContain('which runs first: `recordRequests` or `recordTurns`?');
    // The same question whichever order the claim states.
    expect(questionOf({ ...ORDER, expected: ['recordRequests', 'recordTurns'] })).toBe(asked);
    expect(questionOf(FIELDS)).not.toContain('runId');
  });

  it('compares the answer to the claim, by kind', () => {
    expect(verdictOf('order', ['a', 'b'], 'a')).toBe('holds');
    expect(verdictOf('order', ['a', 'b'], '`b`')).toBe('refuted');
    expect(verdictOf('order', ['a', 'b'], 'c')).toBe('undeterminable');
    expect(verdictOf('fields', ['x', 'y'], ['y', 'x'])).toBe('holds');
    expect(verdictOf('fields', ['x', 'y'], ['x', 'y', 'z'])).toBe('refuted');
    expect(verdictOf('exists', true, false)).toBe('refuted');
    expect(verdictOf('setting', 300, '300')).toBe('holds');
    expect(verdictOf('shell_flag', { flag: '--wait', value: '600' }, null)).toBe('refuted');
    expect(verdictOf('doc_fact', 'a quote', 'Here is a  quote, said.')).toBe('holds');
    expect(verdictOf('doc_fact', 'a quote', 'something else')).toBe('undeterminable');
  });
});

describe('the reading claim verifier on the subscription', () => {
  it('runs read-only in the worktree, with a look-only copy, on a judge lease, budgeted per claim', async () => {
    const { asked } = codexAnswering(answer(ORDER_ANSWER));
    await new SubscriptionClaimVerifier(silent, verifierAgentOf()).verify(
      request({ items: [ORDER, FIELDS], budget: { turnsPerClaim: 7, msPerClaim: 60_000 } }),
    );
    const [params] = asked;
    expect(params?.tools).toEqual(['Read', 'Grep', 'Glob']);
    expect(params?.cwd).toBe('/worktrees/cr-5');
    expect(params?.maxTurns).toBe(14);
    expect(params?.subscription?.leaseKind).toBe('judge');
    expect(params?.subscription?.lookOnlyCopy).toBe(LOOK_ONLY);
    expect(params?.identity?.purpose).toBe('claim_verifier');
    expect(params?.settingSources).toEqual([]);
  });

  it('asks one open question per claim: no statement, no expected, no locators in the prompt', async () => {
    const { asked } = codexAnswering(answer(ORDER_ANSWER));
    await new SubscriptionClaimVerifier(silent, verifierAgentOf()).verify(
      request({ items: [ORDER, FIELDS] }),
    );
    const prompt = asked[0]?.prompt ?? '';
    expect(prompt).toContain('id: k1');
    expect(prompt).toContain('id: k2');
    expect(prompt).not.toContain('runId');
    expect(prompt).not.toContain('AUTHOR');
  });

  it('parses the certificate and compares the answer to the claim', async () => {
    codexAnswering(answer(ORDER_ANSWER));
    const result = await new SubscriptionClaimVerifier(silent, verifierAgentOf()).verify(request());
    expect(result).toEqual({
      ok: true,
      verifier: {
        agent: 'codex-headless-verifier',
        model: expect.stringContaining('codex/') as string,
        promptVersion: CLAIM_VERIFIER_PROMPT_VERSION,
      },
      verifications: [
        {
          claimId: 'k1',
          // The claim says recordTurns runs first; the code runs recordRequests first.
          verdict: 'refuted',
          answer: 'recordRequests',
          premises: ['`recordAgentTrace` calls both, in sequence.'],
          evidence: [
            {
              path: 'src/trace/recordAgentTrace.ts',
              line: 41,
              found: 'await recordRequests(run)',
            },
            { path: 'src/trace/recordAgentTrace.ts', line: 42, found: 'await recordTurns(run)' },
          ],
          filesRead: ['src/trace/recordAgentTrace.ts', 'src/trace/requests.ts'],
        },
      ],
    });
  });

  it('a question it cannot settle is undeterminable, with why', async () => {
    codexAnswering(answer({ ...ORDER_ANSWER, answer: null, cannotTell: 'Depends on the flag.' }));
    const result = await new SubscriptionClaimVerifier(silent, verifierAgentOf()).verify(request());
    expect(result.ok && result.verifications[0]).toMatchObject({
      verdict: 'undeterminable',
      cannotTell: 'Depends on the flag.',
    });
  });

  it('a counter-evidence run sees the author’s statement and places, labelled as theirs', async () => {
    const { asked } = codexAnswering(answer(ORDER_ANSWER));
    await new SubscriptionClaimVerifier(silent, verifierAgentOf()).verify(
      request({
        items: [
          {
            ...ORDER,
            counterEvidence: {
              statement: '`recordTurns` runs first.',
              locators: ['src/trace/recordAgentTrace.ts:12'],
              previous: { answer: 'recordRequests', evidence: [{ path: 'src/a.ts', line: 3 }] },
            },
          },
        ],
      }),
    );
    const prompt = asked[0]?.prompt ?? '';
    expect(prompt).toContain('<<<AUTHOR\n`recordTurns` runs first.\nAUTHOR>>>');
    expect(prompt).toContain('`src/trace/recordAgentTrace.ts:12`');
    expect(prompt).toContain('`src/a.ts:3`');
  });

  it('a reply out of shape is invalid, with the reply as evidence', async () => {
    codexAnswering('{"answers": "none"}');
    const result = await new SubscriptionClaimVerifier(silent, verifierAgentOf()).verify(request());
    expect(result).toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('a run that spent its turns is `budget`; one that said nothing is `failed`', async () => {
    codexAnswering('', { stopReason: 'max_turns' });
    expect(
      await new SubscriptionClaimVerifier(silent, verifierAgentOf()).verify(request()),
    ).toMatchObject({
      ok: false,
      reason: 'budget',
    });
    codexAnswering('');
    expect(
      await new SubscriptionClaimVerifier(silent, verifierAgentOf()).verify(request()),
    ).toMatchObject({
      ok: false,
      reason: 'failed',
    });
  });

  it('a run past its wall-clock budget is stopped: `timeout`', async () => {
    codexAnswering(
      (params) =>
        new Promise<RunResult>((_resolve, reject) => {
          params.signal?.addEventListener('abort', () => {
            reject(new Error('cancelled'));
          });
        }),
    );
    const result = await new SubscriptionClaimVerifier(silent, verifierAgentOf()).verify(
      request({ budget: { turnsPerClaim: 5, msPerClaim: 20 } }),
    );
    expect(result).toMatchObject({ ok: false, reason: 'timeout' });
  });

  it('never throws: a run that throws is `failed`', async () => {
    codexAnswering(new Error('codex exited 1'));
    expect(
      await new SubscriptionClaimVerifier(silent, verifierAgentOf()).verify(request()),
    ).toMatchObject({
      ok: false,
      reason: 'failed',
      detail: expect.stringContaining('codex exited 1') as string,
    });
  });

  it('runs the agent the claim_verifier assignment names, at its model and effort', async () => {
    const { asked } = codexAnswering(answer(ORDER_ANSWER));
    const result = await new SubscriptionClaimVerifier(
      silent,
      verifierAgentOf(verifierAgent({ name: 'sol-low', model: 'gpt-6.3-astra', effort: 'low' })),
    ).verify(request());
    expect(asked[0]).toMatchObject({ model: 'gpt-6.3-astra', effort: 'low' });
    expect(result).toMatchObject({
      ok: true,
      verifier: { agent: 'sol-low', model: 'codex/gpt-6.3-astra' },
    });
  });

  it('an assignment that names no model agent is `failed`, and runs nothing', async () => {
    const { asked } = codexAnswering(answer(ORDER_ANSWER));
    const result = await new SubscriptionClaimVerifier(silent, verifierAgentOf(null)).verify(
      request(),
    );
    expect(asked).toHaveLength(0);
    expect(result).toMatchObject({ ok: false, reason: 'failed' });
  });
});
