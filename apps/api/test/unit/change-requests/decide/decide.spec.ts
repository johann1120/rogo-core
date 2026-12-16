// decide() (_plans/jev/jev-pilots-implementation.md 1.3, 1.7) against the fakes: the request as
// sent (unknown added, scrubbed, capped, shuffled), the row claimed before the call, the in-flight
// bound, the timeouts, no row without a route, fail-soft, and the fallbacks.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  configureDecide,
  type DecideInput,
  type DecideSettings,
  decide,
  REQUEST_TOKENS,
  STATE_AND_QUESTION_TOKENS,
} from '../../../../src/change-requests/core/decide/decide.js';
import { FakeDecisionLog } from '../../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionLog.js';
import {
  FakeDecisionModel,
  type ScriptedDecision,
} from '../../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionModel.js';
import {
  registerDecisionLog,
  resetDecisionLog,
} from '../../../../src/change-requests/core/decide/ports/DecisionLog.port.js';
import {
  type DecisionModelReply,
  registerDecisionModel,
  resetDecisionModel,
} from '../../../../src/change-requests/core/decide/ports/DecisionModel.port.js';
import type {
  ChoiceQuestion,
  DecisionQuestion,
} from '../../../../src/change-requests/core/decide/types.js';
import { toWireQuestion } from '../../../../src/change-requests/core/decide/wire.js';
import { correlationStore, getLogger } from '../../../../src/logger.js';
import {
  registerModelUses,
  resetModelUses,
} from '../../../../src/models/core/ports/ModelUses.port.js';
import { FakeModelUses } from '../../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { fakeEntry } from '../../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';

const JEV = fakeEntry({
  id: 'e-jev',
  providerId: 'typesafe',
  servedName: 'jev-1.13.0',
  label: 'Jev 1.13',
  family: 'jev',
  contextWindow: 64_000,
});
const GATEWAY = fakeEntry({
  id: 'e-gw',
  providerId: 'openrouter',
  servedName: 'typesafe/jev-1.13.0',
  label: 'Jev via OpenRouter',
  family: 'jev',
  contextWindow: 64_000,
});
const LOCAL = fakeEntry({
  id: 'e-local',
  providerId: 'splash',
  servedName: 'system-one-local',
  label: 'Local System One',
  family: null,
  contextWindow: 32_000,
});
// Jev through OpenRouter takes 32,000 prompt tokens (_plans/jev/jev-openrouter-and-fallback.md 2.2).
const JEV_32K = fakeEntry({
  id: 'e-or-jev',
  providerId: 'openrouter',
  servedName: 'typesafe/jev-1.13',
  label: 'Jev 1.13 (OpenRouter)',
  family: 'jev',
  contextWindow: 32_000,
});
const NO_WINDOW = fakeEntry({
  id: 'e-no-window',
  providerId: 'typesafe',
  servedName: 'jev-unstated',
  label: 'Jev, no window stated',
  family: 'jev',
  contextWindow: null,
});
const SOLAR = fakeEntry({
  id: 'e-solar',
  providerId: 'openrouter',
  servedName: 'upstage/solar-decide-flash',
  label: 'Solar Decide Flash',
  family: 'solar',
  contextWindow: 524_288,
});

const CAUSE: ChoiceQuestion = {
  id: 'cause',
  kind: 'choice',
  instructions: 'What caused this park?',
  options: [
    { key: 'provider', criterion: 'A provider or transport failure.' },
    { key: 'environment', criterion: 'The box or the repository, not the agent.' },
  ],
};
const RESUME: DecisionQuestion = {
  id: 'resume_alone_passes',
  kind: 'noul',
  instructions: 'Would resuming the step, unchanged, get past it?',
  criteria: { yes: 'The failure is transient.' },
};
const SEVERITY: DecisionQuestion = {
  id: 'severity',
  kind: 'score',
  instructions: 'How bad is it?',
  levels: ['Nothing lost', 'A step lost', 'The run lost'],
};

const SETTINGS: DecideSettings = {
  timeoutMs: 1000,
  maxInFlight: 8,
  act: [],
  captureContent: false,
  // Fisher–Yates with 0 always swaps with the first: [a, b, unknown] → [b, unknown, a].
  random: () => 0,
};

function input(overrides: Partial<DecideInput> = {}): DecideInput {
  return {
    state: { reason: 'post-run: push failed: gnutls_handshake() failed', step: 'design_review' },
    questions: [CAUSE, RESUME, SEVERITY],
    subject: { kind: 'park', key: 'cr-1:7' },
    scope: { customerId: 'k1', changeRequestId: 'cr-1' },
    correlationId: 'corr-1',
    ...overrides,
  };
}

// A reply that settles only when the spec says so.
function deferred(): { reply: ScriptedDecision; release: () => void } {
  const opened: (() => void)[] = [];
  const gate = new Promise<void>((resolve) => {
    opened.push(resolve);
  });
  return {
    reply: async (request) => {
      await gate;
      return await new FakeDecisionModel().decide(request);
    },
    release: () => {
      for (const open of opened) open();
    },
  };
}

const hang = (): Promise<never> =>
  new Promise<never>(() => {
    // Never settles.
  });

const failedReply = (detail: string): DecisionModelReply => ({
  ok: false,
  reason: 'failed',
  detail,
});

// A request as Decide counts it, in characters: its state's JSON, and each question's id and wire
// JSON.
function requestChars(request: { state: object; questions: readonly DecisionQuestion[] }): number {
  return (
    JSON.stringify(request.state).length +
    request.questions.reduce(
      (sum, q) => sum + q.id.length + JSON.stringify(toWireQuestion(q)).length,
      0,
    )
  );
}

describe('decide', () => {
  let model: FakeDecisionModel;
  let log: FakeDecisionLog;
  let uses: FakeModelUses;

  beforeEach(async () => {
    model = new FakeDecisionModel();
    log = new FakeDecisionLog();
    uses = new FakeModelUses([JEV, GATEWAY, LOCAL]);
    await uses.set('decide.park_triage', { entryId: 'e-jev', fallbackEntryIds: [] }, 'test');
    registerDecisionModel(model);
    registerDecisionLog(log);
    registerModelUses(uses);
    configureDecide(SETTINGS);
  });

  afterEach(() => {
    resetDecisionModel();
    resetDecisionLog();
    resetModelUses();
    configureDecide(SETTINGS);
  });

  it('answers every question and completes the row it claimed', async () => {
    const result = await decide('park_triage', input());
    expect(result).toMatchObject({
      status: 'answered',
      model: 'typesafe/jev-1.13.0',
      modelVersion: 'jev-1.13.0',
      // park_triage is advisory, and nothing acts without ROGO_DECIDE_ACT and a threshold.
      mode: 'advise',
    });
    if (result.status !== 'answered') throw new Error('not answered');
    expect(Object.keys(result.answers).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'cause',
      'resume_alone_passes',
      'severity',
    ]);
    expect(result.answers['resume_alone_passes']).toEqual({ kind: 'noul', pYes: 0.8 });

    const row = log.rows.get(result.decisionId);
    expect(row).toMatchObject({
      purpose: 'park_triage',
      questionVersion: 1,
      mode: 'advise',
      subject: { kind: 'park', key: 'cr-1:7' },
      customerId: 'k1',
      changeRequestId: 'cr-1',
      clientId: null,
      correlationId: 'corr-1',
      outcome: 'ok',
      model: 'typesafe/jev-1.13.0',
      provider: 'typesafe',
      modelEntryId: 'e-jev',
      modelVersion: 'jev-1.13.0',
      tokensInput: 300,
      costUsd: 0.000_012_6,
      answers: result.answers,
      // The whole state is kept only with CAPTURE_AGENT_CONTENT.
      state: null,
    });
    expect(row?.stateSummary).toBe(
      'reason: post-run: push failed: gnutls_handshake() failed\nstep: design_review',
    );
    expect(row?.attempts).toEqual([
      expect.objectContaining({
        model: 'typesafe/jev-1.13.0',
        modelEntryId: 'e-jev',
        outcome: 'ok',
        inputTokens: 300,
        modelVersion: 'jev-1.13.0',
        detail: null,
      }),
    ]);
    expect(row?.completedAt).toBeInstanceOf(Date);
  });

  it('adds `unknown` to a Choice that leaves it out, and keeps the one it has', async () => {
    const withOwn: ChoiceQuestion = {
      ...CAUSE,
      id: 'own',
      options: [...CAUSE.options, { key: 'unknown', criterion: 'Cannot tell from the reason.' }],
    };
    await decide('park_triage', input({ questions: [CAUSE, withOwn] }));
    const [cause, own] = model.requests[0]?.questions ?? [];
    expect(
      cause?.kind === 'choice' &&
        cause.options.map((o) => o.key).toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['environment', 'provider', 'unknown']);
    expect(own?.kind === 'choice' && own.options.filter((o) => o.key === 'unknown')).toEqual([
      { key: 'unknown', criterion: 'Cannot tell from the reason.' },
    ]);
  });

  it('shuffles Choice options per call and stores the order the model read', async () => {
    const result = await decide('park_triage', input());
    const sent = model.requests[0]?.questions.find((q) => q.id === 'cause');
    // random() = 0: [provider, environment, unknown] → [environment, unknown, provider].
    expect(sent?.kind === 'choice' && sent.options.map((o) => o.key)).toEqual([
      'environment',
      'unknown',
      'provider',
    ]);
    const stored = log.rows.get(result.decisionId ?? '')?.questions.find((q) => q.id === 'cause');
    expect(stored).toEqual(sent);
  });

  it('scrubs secrets from the state and every question text, sent and stored', async () => {
    const token = `ghp_${'a'.repeat(36)}`;
    const key = `sk-${'b'.repeat(40)}`;
    const result = await decide(
      'park_triage',
      input({
        state: { reason: `push failed: https://x-access-token:${token}@github.com/o/r.git` },
        questions: [
          { ...CAUSE, instructions: `Why? The key was ${key}.` },
          { ...RESUME, criteria: { yes: `Retry with ${token}.`, no: `Not with ${key}.` } },
        ],
      }),
    );
    const sent = JSON.stringify(model.requests[0]);
    const row = JSON.stringify(log.rows.get(result.decisionId ?? ''));
    for (const text of [sent, row]) {
      expect(text).not.toContain(token);
      expect(text).not.toContain(key);
      expect(text).toContain('[REDACTED]');
    }
  });

  it('keeps the whole state on the row only with CAPTURE_AGENT_CONTENT', async () => {
    configureDecide({ ...SETTINGS, captureContent: true });
    const result = await decide('park_triage', input());
    expect(log.rows.get(result.decisionId ?? '')?.state).toBe(
      JSON.stringify({
        reason: 'post-run: push failed: gnutls_handshake() failed',
        step: 'design_review',
      }),
    );
  });

  it('cuts a long state in the middle to the caps, keeping short fields whole', async () => {
    const long = `HEAD${'x'.repeat(400_000)}TAIL`;
    await decide('park_triage', input({ state: { error: long, step: 'developer' } }));
    const sent = model.requests[0];
    const stateChars = JSON.stringify(sent?.state).length;
    const questionChars = Math.max(
      ...(sent?.questions ?? []).map((q) => q.id.length + JSON.stringify(toWireQuestion(q)).length),
    );
    expect(stateChars + questionChars).toBeLessThanOrEqual(STATE_AND_QUESTION_TOKENS * 3);
    expect(stateChars).toBeLessThanOrEqual(REQUEST_TOKENS * 3);
    expect(sent?.state['step']).toBe('developer');
    expect(sent?.state['error']).toMatch(/^HEADx+\n… \[\d+ characters cut\] …\nx+TAIL$/);
  });

  it('never sends a request whose questions alone are over the caps, and writes no row', async () => {
    const huge: DecisionQuestion = {
      id: 'huge',
      kind: 'noul',
      instructions: 'y'.repeat(STATE_AND_QUESTION_TOKENS * 3),
    };
    const result = await decide('park_triage', input({ questions: [huge] }));
    expect(result).toMatchObject({
      status: 'abstained',
      reason: 'failed',
      decisionId: null,
      answers: { huge: { kind: 'abstained', reason: 'failed' } },
    });
    expect(model.requests).toEqual([]);
    expect(log.rows.size).toBe(0);
  });

  it('refuses more questions than the purpose allows, and invalid questions, before sending', async () => {
    const five = [1, 2, 3, 4, 5].map(
      (n): DecisionQuestion => ({ id: `q${String(n)}`, kind: 'noul', instructions: 'Yes?' }),
    );
    const tooMany = await decide('park_triage', input({ questions: five }));
    const oneLevel = await decide('park_triage', {
      ...input({ questions: [{ ...SEVERITY, levels: ['only'] }] }),
      subject: { kind: 'park', key: 'other' },
    });
    expect([tooMany.status, oneLevel.status]).toEqual(['abstained', 'abstained']);
    expect(model.requests).toEqual([]);
    expect(log.rows.size).toBe(0);
  });

  describe('asked once per subject', () => {
    it('claims before the call: two concurrent askers, one model call', async () => {
      const slow = deferred();
      model.script('typesafe/jev-1.13.0', slow.reply);
      const first = decide('park_triage', input());
      await vi.waitFor(() => {
        expect(model.requests).toHaveLength(1);
      });
      const second = await decide('park_triage', input());
      expect(second.status).toBe('pending');
      slow.release();
      const answered = await first;
      expect(answered.status).toBe('answered');
      expect(second).toEqual({ status: 'pending', decisionId: answered.decisionId });
      expect(model.requests).toHaveLength(1);
      expect(log.rows.size).toBe(1);
    });

    it('two askers started together still make one call', async () => {
      const [a, b] = await Promise.all([
        decide('park_triage', input()),
        decide('park_triage', input()),
      ]);
      expect(a.status).toBe('answered');
      // The second found the first's row: pending, or answered if the first was quicker.
      expect(['pending', 'answered']).toContain(b.status);
      expect(b.decisionId).toBe(a.decisionId);
      expect(model.requests).toHaveLength(1);
      expect(log.rows.size).toBe(1);
    });

    it('a subject already answered returns its row, with no second call', async () => {
      const first = await decide('park_triage', input());
      const again = await decide('park_triage', input());
      expect(again).toEqual(first);
      expect(model.requests).toHaveLength(1);
    });

    it('a subject whose row failed returns the failure, with its row', async () => {
      model.script('typesafe/jev-1.13.0', failedReply('529 Overloaded'));
      const first = await decide('park_triage', input());
      const again = await decide('park_triage', input());
      expect(again).toMatchObject({ status: 'abstained', reason: 'failed' });
      expect(again.decisionId).toBe(first.decisionId);
      expect(model.requests).toHaveLength(1);
    });
  });

  describe('no row when nothing reaches a model', () => {
    it('no model set for the use: no_route', async () => {
      await uses.set('decide.park_triage', { entryId: null, fallbackEntryIds: [] }, 'test');
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({ status: 'abstained', reason: 'no_route', decisionId: null });
      expect(model.requests).toEqual([]);
      expect(log.rows.size).toBe(0);
    });

    it('a use another purpose has does not answer this one', async () => {
      const result = await decide('tool_call_guard', input({ questions: [RESUME] }));
      expect(result).toMatchObject({ status: 'abstained', reason: 'no_route' });
    });

    it('no model it names can be reached from this box: no_route', async () => {
      await uses.set('decide.park_triage', { entryId: 'e-jev', fallbackEntryIds: ['e-gw'] }, 't');
      model.unrouted.add('typesafe/jev-1.13.0');
      model.unrouted.add('openrouter/typesafe/jev-1.13.0');
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({ status: 'abstained', reason: 'no_route' });
      expect(log.rows.size).toBe(0);
    });

    it('a disabled entry is not a model', async () => {
      const disabled = new FakeModelUses([{ ...JEV, disabled: true }]);
      await disabled.set('decide.park_triage', { entryId: 'e-jev', fallbackEntryIds: [] }, 't');
      registerModelUses(disabled);
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({ status: 'abstained', reason: 'no_route' });
    });
  });

  describe('the in-flight bound', () => {
    it('abstains `off` over DECIDE_MAX_IN_FLIGHT, writes no row, and frees the slot after', async () => {
      configureDecide({ ...SETTINGS, maxInFlight: 1 });
      const slow = deferred();
      model.script('typesafe/jev-1.13.0', slow.reply);
      const first = decide('park_triage', input());
      await vi.waitFor(() => {
        expect(model.requests).toHaveLength(1);
      });
      const over = await decide('park_triage', input({ subject: { kind: 'park', key: 'b' } }));
      expect(over).toMatchObject({ status: 'abstained', reason: 'off', decisionId: null });
      expect(log.rows.size).toBe(1);
      slow.release();
      await first;
      const after = await decide('park_triage', input({ subject: { kind: 'park', key: 'c' } }));
      expect(after.status).toBe('answered');
    });
  });

  describe('timeouts', () => {
    beforeEach(() => {
      configureDecide({ ...SETTINGS, timeoutMs: 40 });
    });

    it('a model that hangs: timeout, and the row says so', async () => {
      model.script('typesafe/jev-1.13.0', hang);
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({ status: 'abstained', reason: 'timeout' });
      expect(log.rows.get(result.decisionId ?? '')).toMatchObject({
        outcome: 'timeout',
        model: 'typesafe/jev-1.13.0',
        modelVersion: null,
        answers: null,
        costUsd: null,
        attempts: [expect.objectContaining({ outcome: 'timeout', detail: 'no answer in time' })],
      });
    });

    it('a claim that hangs: timeout, and no model is called', async () => {
      log.beforeClaim = hang;
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({ status: 'abstained', reason: 'timeout', decisionId: null });
      expect(model.requests).toEqual([]);
    });

    it('a model-use read that hangs: timeout', async () => {
      uses.beforeGet = hang;
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({ status: 'abstained', reason: 'timeout' });
      expect(model.requests).toEqual([]);
    });

    it('a completion that hangs: the answer still comes back, in bounded time', async () => {
      log.beforeComplete = hang;
      const started = Date.now();
      const result = await decide('park_triage', input());
      expect(result.status).toBe('answered');
      expect(Date.now() - started).toBeLessThan(1000);
      expect(log.rows.get(result.decisionId ?? '')?.outcome).toBe('pending');
    });

    it("the caller's own signal bounds the call", async () => {
      configureDecide({ ...SETTINGS, timeoutMs: 5000 });
      model.script('typesafe/jev-1.13.0', hang);
      const result = await decide('park_triage', { ...input(), signal: AbortSignal.timeout(30) });
      expect(result).toMatchObject({ status: 'abstained', reason: 'timeout' });
    });

    // 6.6: `within` is `withTimeout` — the model's signal is aborted before the call is decided a
    // timeout, and its failure after that is late: said at debug, never an unhandled rejection.
    it('the model hears the abort first; its late failure is said at debug', async () => {
      const debug = vi.spyOn(getLogger(), 'debug');
      const heard: string[] = [];
      model.script(
        'typesafe/jev-1.13.0',
        (request) =>
          new Promise<never>((_resolve, reject) => {
            request.signal.addEventListener(
              'abort',
              () => {
                heard.push((request.signal.reason as Error).message);
                reject(new Error('stopped by the caller'));
              },
              { once: true },
            );
          }),
      );
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({ status: 'abstained', reason: 'timeout' });
      expect(heard).toEqual(['decide: timed out']);
      await vi.waitFor(() => {
        expect(debug).toHaveBeenCalledWith(
          { err: expect.objectContaining({ message: 'stopped by the caller' }) as unknown },
          'decide.abandoned.settled',
        );
      });
    });

    it('a model that fails inside the bound is a failure, not a timeout nor abandoned', async () => {
      const debug = vi.spyOn(getLogger(), 'debug');
      const own = new Error('decide: timed out');
      model.script('typesafe/jev-1.13.0', () => Promise.reject(own));
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({ status: 'abstained', reason: 'failed' });
      const abandoned = debug.mock.calls.filter(([, msg]) => msg === 'decide.abandoned.settled');
      expect(abandoned.some(([fields]) => (fields as { err?: unknown }).err === own)).toBe(false);
    });

    it("a caller's signal already aborted starts no work", async () => {
      const controller = new AbortController();
      controller.abort();
      const result = await decide('park_triage', { ...input(), signal: controller.signal });
      expect(result).toMatchObject({ status: 'abstained', reason: 'timeout' });
      expect(model.requests).toEqual([]);
    });
  });

  describe('fail-soft', () => {
    it('a model that throws: failed, recorded, never thrown', async () => {
      model.script('typesafe/jev-1.13.0', new Error('ECONNRESET'));
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({ status: 'abstained', reason: 'failed' });
      expect(log.rows.get(result.decisionId ?? '')).toMatchObject({
        outcome: 'failed',
        attempts: [expect.objectContaining({ outcome: 'failed', detail: 'ECONNRESET' })],
      });
    });

    it('an answer that does not fit its question is a failure', async () => {
      model.script('typesafe/jev-1.13.0', {
        ok: true,
        modelVersion: 'jev-1.13.0',
        answers: {
          cause: { kind: 'noul', pYes: 0.4 },
          resume_alone_passes: { kind: 'noul', pYes: 0.4 },
          severity: {
            kind: 'score',
            score: 1,
            probabilities: [0, 1, 0],
            legend: [],
            confidence: 1,
          },
        },
        inputTokens: 10,
        outputTokens: 0,
        costUsd: 0,
      });
      const warn = vi.spyOn(getLogger(), 'warn');
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({ status: 'abstained', reason: 'failed' });
      // run-logging 2.1 / 6.6: the misfit names the question it failed, on the row's attempt and
      // on its warn line, with the answers as evidence.
      const row = log.rows.get(result.decisionId ?? '');
      expect(row?.attempts[0]?.detail).toMatch(
        /^the answers do not fit the questions asked: cause: missing, or not an answer to this choice question/,
      );
      const line = warn.mock.calls.find((call) => call[1] === 'decide.attempt');
      expect(line?.[0]).toMatchObject({
        purpose: 'park_triage',
        model: 'typesafe/jev-1.13.0',
        outcome: 'failed',
        kind: 'schema',
        evidence: expect.stringContaining('"cause":{"kind":"noul","pYes":0.4}'),
      });
      warn.mockRestore();
    });

    it('a claim that fails: failed, and no model is called', async () => {
      log.beforeClaim = () => Promise.reject(new Error('database is down'));
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({ status: 'abstained', reason: 'failed', decisionId: null });
      expect(model.requests).toEqual([]);
    });

    it('a completion that fails only logs: the answer comes back', async () => {
      log.beforeComplete = () => Promise.reject(new Error('database is down'));
      const result = await decide('park_triage', input());
      expect(result.status).toBe('answered');
    });

    it('a model use that cannot be read: failed', async () => {
      uses.beforeGet = () => Promise.reject(new Error('rows unreadable'));
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({ status: 'abstained', reason: 'failed' });
    });
  });

  describe('fallbacks', () => {
    beforeEach(async () => {
      await uses.set(
        'decide.park_triage',
        { entryId: 'e-jev', fallbackEntryIds: ['e-gw', 'e-local'] },
        'test',
      );
    });

    it('tries each fallback in order after a failure, once, and the row names the one that answered', async () => {
      model.script('typesafe/jev-1.13.0', failedReply('429 Too Many Requests'));
      model.script('openrouter/typesafe/jev-1.13.0', new Error('socket hang up'));
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({
        status: 'answered',
        model: 'splash/system-one-local',
        modelVersion: 'system-one-local',
      });
      expect(model.requests.map((r) => r.model)).toEqual([
        'typesafe/jev-1.13.0',
        'openrouter/typesafe/jev-1.13.0',
        'splash/system-one-local',
      ]);
      const row = log.rows.get(result.decisionId ?? '');
      expect(row).toMatchObject({
        outcome: 'ok',
        model: 'splash/system-one-local',
        provider: 'splash',
        modelEntryId: 'e-local',
        modelVersion: 'system-one-local',
        // Two attempts failed and their cost is not known.
        costUsd: null,
      });
      expect(row?.attempts.map((a) => [a.model, a.outcome, a.detail])).toEqual([
        ['typesafe/jev-1.13.0', 'failed', '429 Too Many Requests'],
        ['openrouter/typesafe/jev-1.13.0', 'failed', 'socket hang up'],
        ['splash/system-one-local', 'ok', null],
      ]);
      // The same request went to each: same questions, same option order.
      const [a, b, c] = model.requests.map((r) => JSON.stringify(r.questions));
      expect(a).toBe(b);
      expect(b).toBe(c);
    });

    it('falls back after a timeout and after a reply that says no_route', async () => {
      configureDecide({ ...SETTINGS, timeoutMs: 40 });
      model.script('typesafe/jev-1.13.0', hang);
      model.script('openrouter/typesafe/jev-1.13.0', {
        ok: false,
        reason: 'no_route',
        detail: 'no key',
      });
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({ status: 'answered', model: 'splash/system-one-local' });
      expect(log.rows.get(result.decisionId ?? '')?.attempts.map((a) => a.outcome)).toEqual([
        'timeout',
        'no_route',
        'ok',
      ]);
    });

    it('skips a model with no route on this box without calling it, and records it', async () => {
      model.unrouted.add('typesafe/jev-1.13.0');
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({ status: 'answered', model: 'openrouter/typesafe/jev-1.13.0' });
      expect(model.requests.map((r) => r.model)).toEqual(['openrouter/typesafe/jev-1.13.0']);
      expect(log.rows.get(result.decisionId ?? '')?.attempts).toEqual([
        expect.objectContaining({ model: 'typesafe/jev-1.13.0', outcome: 'no_route', costUsd: 0 }),
        expect.objectContaining({ model: 'openrouter/typesafe/jev-1.13.0', outcome: 'ok' }),
      ]);
    });

    it('all failing: abstains with the last failure, every attempt on the row', async () => {
      configureDecide({ ...SETTINGS, timeoutMs: 40 });
      model.script('typesafe/jev-1.13.0', failedReply('500'));
      model.script('openrouter/typesafe/jev-1.13.0', failedReply('502'));
      model.script('splash/system-one-local', hang);
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({ status: 'abstained', reason: 'timeout' });
      expect(log.rows.get(result.decisionId ?? '')).toMatchObject({
        outcome: 'timeout',
        model: 'splash/system-one-local',
        answers: null,
      });
      expect(log.rows.get(result.decisionId ?? '')?.attempts).toHaveLength(3);
    });

    it('no fallback set: only the model is tried', async () => {
      await uses.set('decide.park_triage', { entryId: 'e-jev', fallbackEntryIds: [] }, 'test');
      model.script('typesafe/jev-1.13.0', failedReply('500'));
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({ status: 'abstained', reason: 'failed' });
      expect(model.requests).toHaveLength(1);
    });

    it('never falls back on `off`: the in-flight bound calls nothing', async () => {
      configureDecide({ ...SETTINGS, maxInFlight: 0 });
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({ status: 'abstained', reason: 'off' });
      expect(model.requests).toEqual([]);
    });

    it("the caller's signal stops the round: no fallback after it", async () => {
      model.script('typesafe/jev-1.13.0', hang);
      const result = await decide('park_triage', { ...input(), signal: AbortSignal.timeout(30) });
      expect(result).toMatchObject({ status: 'abstained', reason: 'timeout' });
      expect(model.requests.map((r) => r.model)).toEqual(['typesafe/jev-1.13.0']);
    });
  });

  // The request one asking sends with `entryId` as the model, under its own subject.
  async function sentTo(
    entryId: string,
    overrides: Partial<DecideInput> = {},
  ): Promise<(typeof model.requests)[number] | undefined> {
    await uses.set('decide.park_triage', { entryId, fallbackEntryIds: [] }, 'test');
    const before = model.requests.length;
    await decide('park_triage', input({ subject: { kind: 'park', key: entryId }, ...overrides }));
    return model.requests.length > before ? model.requests.at(-1) : undefined;
  }

  describe("the request cap: the model entry's context window (jev-openrouter-and-fallback 2.2)", () => {
    const long = { error: `HEAD${'x'.repeat(400_000)}TAIL`, step: 'developer' };

    beforeEach(() => {
      uses = new FakeModelUses([JEV, GATEWAY, LOCAL, JEV_32K, NO_WINDOW, SOLAR]);
      registerModelUses(uses);
    });

    it('a model whose window is under REQUEST_TOKENS gets requests under it, the state cut to fit', async () => {
      const today = await sentTo('e-jev', { state: long });
      const capped = await sentTo('e-or-jev', { state: long });
      if (today === undefined || capped === undefined) throw new Error('not sent');
      expect(capped.model).toBe('openrouter/typesafe/jev-1.13');
      // At 64K the whole request runs past 32,000 tokens by every question but the longest.
      expect(requestChars(today)).toBeGreaterThan(32_000 * 3);
      expect(requestChars(capped)).toBeLessThanOrEqual(32_000 * 3);
      expect(capped.questions).toEqual(today.questions);
      expect(capped.state['step']).toBe('developer');
      expect(capped.state['error']).toMatch(/^HEADx+\n… \[\d+ characters cut\] …\nx+TAIL$/);
    });

    it("never sends questions that alone are over the model's window, and writes no row", async () => {
      // Four of 30,000 characters fit 64K (the longest plus the state under 32K, all under 64K),
      // not 32K.
      const four = [1, 2, 3, 4].map(
        (n): DecisionQuestion => ({
          id: `q${String(n)}`,
          kind: 'noul',
          instructions: 'y'.repeat(30_000),
        }),
      );
      expect(await sentTo('e-jev', { questions: four })).toBeDefined();

      await uses.set('decide.park_triage', { entryId: 'e-or-jev', fallbackEntryIds: [] }, 'test');
      const refused = await decide(
        'park_triage',
        input({ questions: four, subject: { kind: 'park', key: 'capped' } }),
      );
      // Over the caps is `failed` before a route is looked at, as at today's caps.
      model.unrouted.add('openrouter/typesafe/jev-1.13');
      const unrouted = await decide(
        'park_triage',
        input({ questions: four, subject: { kind: 'park', key: 'unrouted' } }),
      );
      for (const result of [refused, unrouted]) {
        expect(result).toMatchObject({ status: 'abstained', reason: 'failed', decisionId: null });
      }
      expect(model.requests.map((r) => r.model)).toEqual(['typesafe/jev-1.13.0']);
      expect(log.rows.size).toBe(1);
    });

    it('no context window, or one at or over REQUEST_TOKENS, is capped as today', async () => {
      // Four questions of 33,000 characters: the whole request's REQUEST_TOKENS binds before the
      // state plus the longest question's STATE_AND_QUESTION_TOKENS, so a window over
      // REQUEST_TOKENS taken as the cap would send more state.
      const wordy = [1, 2, 3, 4].map(
        (n): DecisionQuestion => ({
          id: `q${String(n)}`,
          kind: 'noul',
          instructions: 'y'.repeat(33_000),
        }),
      );
      for (const [name, questions] of [
        ['three', input().questions],
        ['wordy', wordy],
      ] as const) {
        // e-jev states 64,000: REQUEST_TOKENS itself, today's caps.
        const sent = [];
        for (const entryId of ['e-jev', 'e-no-window', 'e-solar']) {
          const subject = { kind: 'park', key: `${entryId}:${name}` } as const;
          const request = await sentTo(entryId, { state: long, questions, subject });
          if (request === undefined) throw new Error('not sent');
          sent.push(request);
        }
        expect(sent.map((r) => r.model)).toEqual([
          'typesafe/jev-1.13.0',
          'typesafe/jev-unstated',
          'openrouter/upstage/solar-decide-flash',
        ]);
        const [today, ...rest] = sent.map((r) => ({ state: r.state, questions: r.questions }));
        if (today === undefined) throw new Error('not sent');
        for (const request of rest) expect(request).toEqual(today);
        const longest = Math.max(
          ...today.questions.map((q) => q.id.length + JSON.stringify(toWireQuestion(q)).length),
        );
        expect(JSON.stringify(today.state).length + longest).toBeLessThanOrEqual(
          STATE_AND_QUESTION_TOKENS * 3,
        );
        expect(requestChars(today)).toBeLessThanOrEqual(REQUEST_TOKENS * 3);
        // Today's caps, not 32,000.
        expect(requestChars(today)).toBeGreaterThan(32_000 * 3);
      }
    });

    it('every fallback gets the request fitted to the model, never re-fitted to its own window', async () => {
      await uses.set(
        'decide.park_triage',
        { entryId: 'e-or-jev', fallbackEntryIds: ['e-jev', 'e-solar'] },
        'test',
      );
      model.script('openrouter/typesafe/jev-1.13', failedReply('400 prompt too long'));
      model.script('typesafe/jev-1.13.0', failedReply('429 Too Many Requests'));
      const result = await decide('park_triage', input({ state: long }));
      expect(result).toMatchObject({
        status: 'answered',
        model: 'openrouter/upstage/solar-decide-flash',
      });
      expect(model.requests.map((r) => r.model)).toEqual([
        'openrouter/typesafe/jev-1.13',
        'typesafe/jev-1.13.0',
        'openrouter/upstage/solar-decide-flash',
      ]);
      const [primary, ...fallbacks] = model.requests.map((r) => ({
        state: r.state,
        questions: r.questions,
      }));
      if (primary === undefined) throw new Error('not sent');
      expect(requestChars(primary)).toBeLessThanOrEqual(32_000 * 3);
      for (const request of fallbacks) expect(request).toEqual(primary);
    });
  });

  // run-logging 6.6: one decide.attempt line per model asked and one decide.outcome per call,
  // at info on the success path, in the change request's frame.
  it('logs each attempt and the outcome at info, in the change request frame', async () => {
    const lines: { msg: string; fields: Record<string, unknown>; cr?: string | undefined }[] = [];
    const info = vi.spyOn(getLogger(), 'info').mockImplementation(((
      fields: Record<string, unknown>,
      msg: string,
    ) => {
      lines.push({ msg, fields, cr: correlationStore.getStore()?.changeRequestId });
    }) as never);
    const warn = vi.spyOn(getLogger(), 'warn');
    const result = await decide('park_triage', input());
    expect(lines.filter((l) => l.msg.startsWith('decide.'))).toEqual([
      {
        msg: 'decide.attempt',
        fields: expect.objectContaining({
          purpose: 'park_triage',
          model: 'typesafe/jev-1.13.0',
          outcome: 'ok',
          durationMs: expect.any(Number),
          costUsd: expect.any(Number),
        }),
        cr: 'cr-1',
      },
      {
        msg: 'decide.outcome',
        fields: expect.objectContaining({
          purpose: 'park_triage',
          decisionId: result.decisionId,
          outcome: 'ok',
          model: 'typesafe/jev-1.13.0',
          attempts: 1,
          costUsd: expect.any(Number),
        }),
        cr: 'cr-1',
      },
    ]);
    expect(warn).not.toHaveBeenCalled();
    info.mockRestore();
    warn.mockRestore();
  });

  it('an unknown purpose abstains `off` and asks nothing', async () => {
    const result = await decide('no_such_purpose' as never, input());
    expect(result).toMatchObject({ status: 'abstained', reason: 'off', decisionId: null });
    expect(model.requests).toEqual([]);
  });

  describe('the effective mode', () => {
    it('stays as declared when listed in ROGO_DECIDE_ACT with no threshold for the answering model', async () => {
      configureDecide({ ...SETTINGS, act: ['park_triage'] });
      const result = await decide('park_triage', input());
      expect(result).toMatchObject({ status: 'answered', mode: 'advise' });
    });

    it('a shadow purpose answers in shadow', async () => {
      await uses.set('decide.tool_call_guard', { entryId: 'e-jev', fallbackEntryIds: [] }, 't');
      const result = await decide(
        'tool_call_guard',
        input({ questions: [RESUME], subject: { kind: 'tool', key: 'a:1' } }),
      );
      expect(result).toMatchObject({ status: 'answered', mode: 'shadow' });
      expect(log.rows.get(result.decisionId ?? '')?.mode).toBe('shadow');
    });
  });
});
