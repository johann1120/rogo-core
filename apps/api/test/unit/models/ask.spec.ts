// Ask (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 3b):
// one question, one answer in a known shape, against a fake ModelCompletion.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  checkFollowUpSummary,
  FOLLOW_UP_SUMMARY_SCHEMA,
} from '../../../src/change-requests/core/review-protocol/follow-up-summary.js';
import { correlationStore, getLogger } from '../../../src/logger.js';
import {
  ask,
  askHasModel,
  askResolution,
  configureAsk,
  prepareModelUse,
} from '../../../src/models/core/ask/ask.js';
import { FakeAskLog } from '../../../src/models/core/ask/ports/__fakes__/FakeAskLog.js';
import { FakeModelCompletion } from '../../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import { registerAskLog, resetAskLog } from '../../../src/models/core/ask/ports/AskLog.port.js';
import {
  registerModelCompletion,
  resetModelCompletion,
} from '../../../src/models/core/ask/ports/ModelCompletion.port.js';
import type { AskQuestion } from '../../../src/models/core/ask/types.js';
import {
  registerModelRequestPricer,
  resetModelRequestPricer,
} from '../../../src/models/core/ports/ModelRequestPricer.port.js';
import {
  registerModelUses,
  resetModelUses,
} from '../../../src/models/core/ports/ModelUses.port.js';
import {
  registerProviderRegistry,
  resetProviderRegistry,
} from '../../../src/models/core/ports/ProviderRegistry.port.js';
import { FakeModelUses } from '../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import {
  FakeProviderRegistry,
  fakeEntry,
} from '../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';

const schema = z.object({
  items: z.array(z.object({ id: z.string(), reason: z.string() })).max(3),
});

type Question = AskQuestion<z.infer<typeof schema>>;

// A question, with `model: undefined` meaning "names no model".
function question(overrides: { [K in keyof Question]?: Question[K] | undefined } = {}): Question {
  const base: Question = {
    purpose: 'similar_work',
    prompt: 'Is this already in the list?',
    output: { description: 'Up to three similar work items, each with its reason.', schema },
    scope: { clientId: 'c1', customerId: 'k1', repositoryId: null },
    model: 'fake/qwen',
  };
  const merged = { ...base, ...overrides };
  return Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  ) as unknown as Question;
}

// A reply that never comes: it rejects only when its signal aborts.
const hanging = (request: { signal?: AbortSignal }): Promise<string> =>
  new Promise<string>((_resolve, reject) => {
    request.signal?.addEventListener('abort', () => {
      reject(new Error('aborted'));
    });
  });

describe('ask', () => {
  let model: FakeModelCompletion;
  let log: FakeAskLog;

  beforeEach(() => {
    model = new FakeModelCompletion(
      new Map([
        ['fake', { billed: false }],
        ['paid', { billed: true }],
      ]),
    );
    log = new FakeAskLog();
    registerModelCompletion(model);
    registerModelUses(new FakeModelUses());
    registerAskLog(log);
    configureAsk({ defaultModel: null, timeoutMs: 1000, captureContent: false });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetModelCompletion();
    resetAskLog();
    resetModelRequestPricer();
    resetProviderRegistry();
  });

  it('returns a valid answer, typed, and records it', async () => {
    model.reply('{"items":[{"id":"B-17","reason":"Same symptom"}]}');
    const answer = await ask(question());
    expect(answer).toEqual({
      ok: true,
      value: { items: [{ id: 'B-17', reason: 'Same symptom' }] },
      askId: expect.any(String),
    });
    await vi.waitFor(() => {
      expect(log.rows).toHaveLength(1);
    });
    // The answer names the row it is recorded under (stage 4, 7c).
    expect(log.rows[0]?.id).toBe(answer.askId);
    expect(log.rows[0]).toMatchObject({
      purpose: 'similar_work',
      model: 'fake/qwen',
      customerId: 'k1',
      outcome: 'ok',
      repairs: 0,
      tokensInput: 100,
      tokensOutput: 20,
      // A free route costs nothing.
      costUsd: 0,
      prompt: null,
      reply: null,
    });
  });

  it('sends the schema as structured output and describes it in the system message', async () => {
    model.reply('{"items":[]}');
    await ask(question());
    const sent = model.requests[0];
    expect(sent).toMatchObject({ route: 'fake', model: 'qwen', maxOutputTokens: 800 });
    expect(sent?.jsonSchema?.name).toBe('similar_work');
    expect(sent?.jsonSchema?.schema).toMatchObject({ type: 'object' });
    expect(sent?.messages[0]?.role).toBe('system');
    expect(sent?.messages[0]?.content).toContain('Up to three similar work items');
    expect(sent?.messages[1]).toEqual({ role: 'user', content: 'Is this already in the list?' });
    expect(sent?.messages).toHaveLength(2);
    expect(sent).not.toHaveProperty('sessionTools');
    expect(sent).not.toHaveProperty('maxTurns');
  });

  it('keeps the configured 20-second deadline for a question without evidence', async () => {
    configureAsk({ defaultModel: null, timeoutMs: 20_000, captureContent: false });
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    model.reply('{"items":[]}');
    await expect(ask(question())).resolves.toMatchObject({ ok: true });
    expect(timeout).toHaveBeenCalledWith(20_000);
  });

  it('repairs an invalid answer once, in the same conversation', async () => {
    model.reply('{"items":[{"id":"B-17"}]}', '{"items":[{"id":"B-17","reason":"Same"}]}');
    const answer = await ask(question());
    expect(answer.ok).toBe(true);
    const repair = model.requests[1];
    expect(repair?.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(repair?.messages[3]?.content).toContain('items.0.reason');
    await vi.waitFor(() => {
      expect(log.rows[0]).toMatchObject({ outcome: 'ok', repairs: 1, tokensInput: 200 });
    });
  });

  it('answers invalid after a second bad answer', async () => {
    const warn = vi.spyOn(getLogger(), 'warn');
    model.reply('{"items":"no"}', '{"items":"still no"}');
    await expect(ask(question())).resolves.toEqual({
      ok: false,
      reason: 'invalid',
      askId: expect.any(String),
    });
    expect(model.requests).toHaveLength(2);
    await vi.waitFor(() => {
      expect(warn.mock.calls.find((call) => call[1] === 'ask.failed')?.[0]).toMatchObject({
        outcome: 'invalid',
        failure: 'unfit',
        repairs: 1,
      });
    });
  });

  it('reads JSON a model wrapped in a code fence, and repairs what is not JSON at all', async () => {
    model.reply('```json\n{"items":[]}\n```');
    await expect(ask(question())).resolves.toEqual({
      ok: true,
      value: { items: [] },
      askId: expect.any(String),
    });
    model.reply('Sure! Here you go.', '{"items":[]}');
    await expect(ask(question())).resolves.toEqual({
      ok: true,
      value: { items: [] },
      askId: expect.any(String),
    });
    expect(model.requests[2]?.messages[3]?.content).toContain('not JSON');
  });

  it('answers timeout when the model takes too long', async () => {
    const warn = vi.spyOn(getLogger(), 'warn');
    model.reply(
      (request) =>
        new Promise((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
    );
    await expect(ask(question({ timeoutMs: 20 }))).resolves.toEqual({
      ok: false,
      reason: 'timeout',
      askId: expect.any(String),
    });
    await vi.waitFor(() => {
      expect(warn.mock.calls.find((call) => call[1] === 'ask.failed')?.[0]).toMatchObject({
        outcome: 'timeout',
        failure: 'timeout',
      });
      expect(log.rows[0]?.outcome).toBe('timeout');
    });
  });

  it('timeoutMs null sets no time limit: a slow answer past ASK_TIMEOUT_MS is still read', async () => {
    configureAsk({ defaultModel: null, timeoutMs: 20, captureContent: false });
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    model.reply(
      () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve(JSON.stringify({ items: [] }));
          }, 60);
        }),
    );
    await expect(ask(question({ timeoutMs: null }))).resolves.toMatchObject({
      ok: true,
      value: { items: [] },
    });
    expect(timeout).not.toHaveBeenCalled();
  });

  it('timeoutMs null still stops on the caller’s abort', async () => {
    const controller = new AbortController();
    model.reply(
      (request) =>
        new Promise((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
    );
    const answer = ask(question({ timeoutMs: null, signal: controller.signal }));
    controller.abort();
    await expect(answer).resolves.toMatchObject({ ok: false, reason: 'failed' });
  });

  it('answers failed when the caller aborts, or the route fails', async () => {
    const warn = vi.spyOn(getLogger(), 'warn');
    const controller = new AbortController();
    controller.abort();
    await expect(ask(question({ signal: controller.signal }))).resolves.toEqual({
      ok: false,
      reason: 'failed',
      askId: expect.any(String),
    });
    model.reply(new Error('route answered 500'));
    await expect(ask(question())).resolves.toEqual({
      ok: false,
      reason: 'failed',
      askId: expect.any(String),
    });
    await vi.waitFor(() => {
      const failed = warn.mock.calls.filter((call) => call[1] === 'ask.failed');
      expect(failed.map((call) => call[0])).toEqual([
        expect.objectContaining({ outcome: 'failed', failure: 'aborted', provider: null }),
        expect.objectContaining({ outcome: 'failed', failure: 'provider_error', provider: 'fake' }),
      ]);
      expect(log.rows.map((row) => row.outcome)).toEqual(['failed', 'failed']);
    });
  });

  it('answers no_model with no model, or a route the box does not declare', async () => {
    await expect(ask(question({ model: undefined }))).resolves.toEqual({
      ok: false,
      reason: 'no_model',
      askId: expect.any(String),
    });
    await expect(ask(question({ model: 'nowhere/qwen' }))).resolves.toEqual({
      ok: false,
      reason: 'no_model',
      askId: expect.any(String),
    });
    expect(model.requests).toHaveLength(0);
    await vi.waitFor(() => {
      expect(log.rows.map((r) => r.outcome)).toEqual(['no_model', 'no_model']);
    });
  });

  it('answers failed, never no_model, when the provider rows cannot be read', async () => {
    vi.spyOn(model, 'hasRoute').mockRejectedValue(new Error('database unreachable'));
    await expect(ask(question())).resolves.toEqual({
      ok: false,
      reason: 'failed',
      askId: expect.any(String),
    });
    expect(model.requests).toHaveLength(0);
    await vi.waitFor(() => {
      expect(log.rows.map((r) => r.outcome)).toEqual(['failed']);
    });
  });

  it('says whether a purpose would reach a model: named, routed, and the rows readable', async () => {
    expect(await askHasModel('review_follow_up_summary')).toBe(false);
    configureAsk({ defaultModel: 'nowhere/qwen', timeoutMs: 1000, captureContent: false });
    expect(await askHasModel('review_follow_up_summary')).toBe(false);
    configureAsk({ defaultModel: 'fake/qwen', timeoutMs: 1000, captureContent: false });
    expect(await askHasModel('review_follow_up_summary')).toBe(true);
    vi.spyOn(model, 'hasRoute').mockRejectedValue(new Error('database unreachable'));
    expect(await askHasModel('review_follow_up_summary')).toBe(false);
  });

  it('uses ROGO_ASK_MODEL for a purpose that names none', async () => {
    configureAsk({ defaultModel: 'fake/default', timeoutMs: 1000, captureContent: false });
    model.reply('{"items":[]}');
    await ask(question({ model: undefined, purpose: 'review_follow_up_summary' }));
    expect(model.requests[0]?.model).toBe('default');
  });

  it('prices a billed route through the pricer', async () => {
    registerModelRequestPricer({
      price: (input) =>
        Promise.resolve(
          input.requests.map(() => ({ costUsd: 0.0025, costSource: 'charged' as const })),
        ),
    });
    model.reply('{"items":[]}');
    await ask(question({ model: 'paid/qwen' }));
    await vi.waitFor(() => {
      expect(log.rows[0]?.costUsd).toBe(0.0025);
    });
  });

  it('records an answer unpriced when the rows cannot say whether its route is billed', async () => {
    vi.spyOn(model, 'routeIsBilled').mockRejectedValue(new Error('database unreachable'));
    model.reply('{"items":[]}');
    await expect(ask(question({ model: 'paid/qwen' }))).resolves.toMatchObject({ ok: true });
    await vi.waitFor(() => {
      expect(log.rows[0]).toMatchObject({ outcome: 'ok', costUsd: null });
    });
  });

  // llm-provider-design D15: `model` keeps its string; the provider the
  // question went to and the entry its key names tie it to the rows.
  it('records the provider it asked and the model entry the key names, null for what it lacks', async () => {
    const entryId = '00000000-0000-4000-8000-0000000000e1';
    registerProviderRegistry(
      new FakeProviderRegistry({
        providers: [{ id: 'fake', kind: 'openai_compatible', baseURL: 'https://fake.test/v1' }],
        entries: [
          {
            id: entryId,
            providerId: 'fake',
            servedName: 'qwen',
            label: 'Qwen',
            family: 'qwen',
            contextWindow: 32_768,
          },
        ],
      }),
    );
    model.reply('{"items":[]}', '{"items":[]}', new Error('route answered 500'));
    const named = await ask(question());
    const unnamed = await ask(question({ model: 'fake/other' }));
    // Sent, and failed: it still went to the provider.
    const failed = await ask(question());
    const nowhere = await ask(question({ model: undefined }));

    await vi.waitFor(() => {
      expect(log.rows).toHaveLength(4);
    });
    const byId = new Map(log.rows.map((r) => [r.id, r]));
    expect(byId.get(named.askId)).toMatchObject({
      model: 'fake/qwen',
      outcome: 'ok',
      provider: 'fake',
      modelEntryId: entryId,
    });
    expect(byId.get(unnamed.askId)).toMatchObject({
      model: 'fake/other',
      outcome: 'ok',
      provider: 'fake',
      modelEntryId: null,
    });
    expect(byId.get(failed.askId)).toMatchObject({
      outcome: 'failed',
      provider: 'fake',
      modelEntryId: entryId,
    });
    expect(byId.get(nowhere.askId)).toMatchObject({
      outcome: 'no_model',
      provider: null,
      modelEntryId: null,
    });
  });

  it('records the entry as null, and still records, when the rows cannot be read for it', async () => {
    const registry = new FakeProviderRegistry();
    vi.spyOn(registry, 'entry').mockRejectedValue(new Error('database unreachable'));
    registerProviderRegistry(registry);
    model.reply('{"items":[]}');
    await expect(ask(question())).resolves.toMatchObject({ ok: true });
    await vi.waitFor(() => {
      expect(log.rows[0]).toMatchObject({ outcome: 'ok', provider: 'fake', modelEntryId: null });
    });
  });

  it('keeps the prompt and the reply only with CAPTURE_AGENT_CONTENT', async () => {
    configureAsk({ defaultModel: null, timeoutMs: 1000, captureContent: true });
    model.reply('{"items":[]}');
    await ask(question());
    await vi.waitFor(() => {
      expect(log.rows[0]).toMatchObject({
        prompt: 'Is this already in the list?',
        reply: '{"items":[]}',
      });
    });
  });

  // run-logging 2.6: a failed ask keeps what it was decided on, whatever CAPTURE says.
  describe('failure evidence', () => {
    it('keeps the first reply and its schema errors when the repair times out, capture off', async () => {
      // Old: `converse` threw, `ask` recorded `[]` replies — no reply, no schema errors, no tokens.
      // New: the row keeps the first reply's excerpt and why it did not fit.
      model.reply('{"items":"no"}', hanging);
      const warn = vi.spyOn(getLogger(), 'warn');
      await expect(ask(question({ timeoutMs: 50 }))).resolves.toEqual({
        ok: false,
        reason: 'timeout',
        askId: expect.any(String),
      });
      await vi.waitFor(() => {
        expect(log.rows).toHaveLength(1);
      });
      expect(log.rows[0]).toMatchObject({
        outcome: 'timeout',
        prompt: null,
        reply: '{"items":"no"}',
        tokensInput: 100,
        schemaErrors: [{ reply: 1, errors: expect.stringContaining('items') }],
      });
      const line = warn.mock.calls.find((call) => call[1] === 'ask.failed');
      expect(line?.[0]).toMatchObject({
        outcome: 'timeout',
        purpose: 'similar_work',
        model: 'fake/qwen',
        evidence: '{"items":"no"}',
        schemaErrors: [{ reply: 1 }],
        err: expect.any(Error),
      });
    });

    it("keeps an invalid ask's last reply, bounded, and its schema errors without capture", async () => {
      const long = `{"items":"${'x'.repeat(10_000)}"}`;
      model.reply('{"items":"no"}', long);
      await ask(question());
      await vi.waitFor(() => {
        expect(log.rows).toHaveLength(1);
      });
      const row = log.rows[0];
      expect(row?.outcome).toBe('invalid');
      expect(row?.reply?.length).toBeLessThanOrEqual(4096);
      expect(row?.reply).toContain('characters cut');
      expect(row?.schemaErrors).toHaveLength(2);
    });

    it("keeps no reply for an ok ask without capture, but its repair's schema errors", async () => {
      model.reply('{"items":[{"id":"B-17"}]}', '{"items":[]}');
      await ask(question());
      await vi.waitFor(() => {
        expect(log.rows).toHaveLength(1);
      });
      expect(log.rows[0]).toMatchObject({
        outcome: 'ok',
        reply: null,
        schemaErrors: [{ reply: 1, errors: expect.stringContaining('items.0.reason') }],
      });
    });

    it('logs one ask.answered line at info for an ok ask, with tokens and cost', async () => {
      const info = vi.spyOn(getLogger(), 'info');
      model.reply('{"items":[]}');
      await ask(question());
      await vi.waitFor(() => {
        expect(info.mock.calls.filter((call) => call[1] === 'ask.answered')).toHaveLength(1);
      });
      expect(info.mock.calls.find((call) => call[1] === 'ask.answered')?.[0]).toMatchObject({
        purpose: 'similar_work',
        model: 'fake/qwen',
        provider: 'fake',
        outcome: 'ok',
        tokensInput: 100,
        tokensOutput: 20,
        costUsd: 0,
        durationMs: expect.any(Number),
      });
    });

    it('keeps the thrown error when the provider rows cannot be read', async () => {
      const failure = new Error('database unreachable');
      vi.spyOn(model, 'hasRoute').mockRejectedValue(failure);
      const warn = vi.spyOn(getLogger(), 'warn');
      await ask(question());
      await vi.waitFor(() => {
        expect(warn.mock.calls.find((call) => call[1] === 'ask.failed')?.[0]).toMatchObject({
          outcome: 'failed',
          failure: 'route_unread',
          err: failure,
        });
      });
    });

    it('logs a record that cannot be written', async () => {
      vi.spyOn(log, 'record').mockRejectedValue(new Error('insert refused'));
      const warn = vi.spyOn(getLogger(), 'warn');
      model.reply('{"items":[]}');
      await expect(ask(question())).resolves.toMatchObject({ ok: true });
      await vi.waitFor(() => {
        expect(warn.mock.calls.find((call) => call[1] === 'ask.record.failed')?.[0]).toMatchObject({
          purpose: 'similar_work',
          err: expect.any(Error),
        });
      });
    });

    it("stores the scope's change request, and enters its frame for the lines", async () => {
      const crId = '00000000-0000-4000-8000-0000000000c1';
      const seen: (string | undefined)[] = [];
      vi.spyOn(getLogger(), 'info').mockImplementation(() => {
        seen.push(correlationStore.getStore()?.changeRequestId);
      });
      model.reply('{"items":[]}');
      await ask(question({ scope: { customerId: 'k1', changeRequestId: crId } }));
      await vi.waitFor(() => {
        expect(log.rows).toHaveLength(1);
      });
      expect(log.rows[0]?.changeRequestId).toBe(crId);
      expect(seen).toContain(crId);
    });
  });
});

const entryOf = (id: string, servedName: string, disabled = false) =>
  fakeEntry({
    id,
    providerId: 'fake',
    servedName,
    label: servedName,
    family: 'qwen',
    contextWindow: 32_768,
    disabled,
  });

// Every line the logger was handed, as one string.
function lines(): () => string {
  const spies = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
    vi.spyOn(getLogger(), level),
  );
  return () => JSON.stringify(spies.map((spy) => spy.mock.calls));
}

const failedLine = (all: string) =>
  (JSON.parse(all) as [Record<string, unknown>, string][][])
    .flat()
    .find((call) => call[1] === 'ask.failed')?.[0];

// Asking through a model use (CR-12): the use is read once per batch, then the entry and each
// fallback are asked in order under the caller's signal, each attempt its own record.
describe('prepareModelUse', () => {
  const USE = 'ask.review_follow_up_summary';
  const A = entryOf('00000000-0000-4000-8000-0000000000a1', 'a');
  const B = entryOf('00000000-0000-4000-8000-0000000000a2', 'b');
  const C = entryOf('00000000-0000-4000-8000-0000000000a3', 'c');
  const OFF = entryOf('00000000-0000-4000-8000-0000000000a4', 'off', true);
  let model: FakeModelCompletion;
  let log: FakeAskLog;
  let uses: FakeModelUses;

  beforeEach(() => {
    model = new FakeModelCompletion();
    log = new FakeAskLog();
    uses = new FakeModelUses([A, B, C, OFF]);
    registerModelCompletion(model);
    registerAskLog(log);
    registerModelUses(uses);
    configureAsk({ defaultModel: 'fake/default', timeoutMs: 1000, captureContent: false });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetModelCompletion();
    resetAskLog();
    resetModelUses();
  });

  const choose = (entryId: string | null, fallbackEntryIds: string[]) =>
    uses.set(USE, { entryId, fallbackEntryIds }, 'auth0|ada');
  const sentTo = () => model.requests.map((r) => r.model);
  const outcomes = async (n: number) => {
    await vi.waitFor(() => {
      expect(log.rows).toHaveLength(n);
    });
    return log.rows.map((r) => [r.model, r.outcome]);
  };

  it('asks the entry, then each fallback in order, and stops at the first ok', async () => {
    await choose(A.id, [B.id, C.id]);
    model.reply(new Error('route answered 500'), '{"items":[]}');
    const asker = await prepareModelUse(USE, new AbortController().signal);
    const answer = await asker(question({ model: undefined }));
    expect(answer).toMatchObject({ ok: true, value: { items: [] } });
    expect(sentTo()).toEqual(['a', 'b']);
    expect(await outcomes(2)).toEqual([
      ['fake/a', 'failed'],
      ['fake/b', 'ok'],
    ]);
  });

  it('leaves a disabled fallback out', async () => {
    await choose(A.id, [OFF.id, C.id]);
    model.reply(new Error('route answered 500'), '{"items":[]}');
    const asker = await prepareModelUse(USE, new AbortController().signal);
    await expect(asker(question({ model: undefined }))).resolves.toMatchObject({ ok: true });
    expect(sentTo()).toEqual(['a', 'c']);
  });

  it('moves past a value the caller refuses, recorded invalid with no repair turn', async () => {
    await choose(A.id, [B.id]);
    model.reply('{"items":[]}', '{"items":[{"id":"B-1","reason":"Same"}]}');
    const asker = await prepareModelUse(USE, new AbortController().signal);
    const answer = await asker(
      question({ accept: (value) => (value.items.length === 0 ? 'names no item' : null) }),
    );
    expect(answer).toMatchObject({ ok: true, value: { items: [{ id: 'B-1' }] } });
    expect(sentTo()).toEqual(['a', 'b']);
    await outcomes(2);
    expect(log.rows[0]).toMatchObject({
      outcome: 'invalid',
      repairs: 0,
      schemaErrors: [{ reply: 1, errors: 'refused: names no item' }],
    });
  });

  it('records a throwing check as failed and moves on', async () => {
    await choose(A.id, [B.id]);
    model.reply('{"items":[]}', '{"items":[]}');
    let calls = 0;
    const asker = await prepareModelUse(USE, new AbortController().signal);
    const answer = await asker(
      question({
        accept: () => {
          calls += 1;
          if (calls === 1) throw new Error('the check broke');
          return null;
        },
      }),
    );
    expect(answer.ok).toBe(true);
    expect(await outcomes(2)).toEqual([
      ['fake/a', 'failed'],
      ['fake/b', 'ok'],
    ]);
  });

  it('answers the last answer of an exhausted chain, with no default appended: one record per attempt, three at most', async () => {
    await choose(A.id, [B.id, C.id]);
    model.reply(new Error('500'), '{"items":"no"}', '{"items":"no"}', new Error('503'));
    const asker = await prepareModelUse(USE, new AbortController().signal);
    await expect(asker(question({ model: undefined }))).resolves.toMatchObject({
      ok: false,
      reason: 'failed',
    });
    // The second candidate repaired once, in its own attempt.
    expect(sentTo()).toEqual(['a', 'b', 'b', 'c']);
    expect(await outcomes(3)).toEqual([
      ['fake/a', 'failed'],
      ['fake/b', 'invalid'],
      ['fake/c', 'failed'],
    ]);
  });

  it('asks once through the purpose and ROGO_ASK_MODEL for a use nothing is set for', async () => {
    model.reply('{"items":[]}');
    const asker = await prepareModelUse(USE, new AbortController().signal);
    await expect(
      asker(question({ model: undefined, purpose: 'review_follow_up_summary' })),
    ).resolves.toMatchObject({ ok: true });
    expect(sentTo()).toEqual(['default']);
    expect(await outcomes(1)).toEqual([['fake/default', 'ok']]);
  });

  it('answers no_model for an unset use when there is no default either', async () => {
    configureAsk({ defaultModel: null, timeoutMs: 1000, captureContent: false });
    const asker = await prepareModelUse(USE, new AbortController().signal);
    await expect(asker(question({ model: undefined }))).resolves.toMatchObject({
      ok: false,
      reason: 'no_model',
    });
    expect(sentTo()).toEqual([]);
  });

  it('answers failed, never the default, when the use cannot be read', async () => {
    uses.beforeGet = () => Promise.reject(new Error('database unreachable: ada@example.com'));
    const warn = vi.spyOn(getLogger(), 'warn');
    const asker = await prepareModelUse(USE, new AbortController().signal);
    await expect(asker(question({ model: undefined }))).resolves.toMatchObject({
      ok: false,
      reason: 'failed',
    });
    expect(sentTo()).toEqual([]);
    expect(await outcomes(1)).toEqual([['', 'failed']]);
    expect(warn.mock.calls.find((call) => call[1] === 'ask.use.unread')?.[0]).toEqual({
      useId: USE,
      failure: 'read_failed',
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('ada@example.com');
  });

  it('answers failed when a read that never answers is cut by the signal', async () => {
    uses.beforeGet = () =>
      new Promise<void>(() => {
        // Never settles.
      });
    const warn = vi.spyOn(getLogger(), 'warn');
    const controller = new AbortController();
    const prepared = prepareModelUse(USE, controller.signal);
    controller.abort();
    const asker = await prepared;
    await expect(asker(question({ model: undefined }))).resolves.toMatchObject({
      ok: false,
      reason: 'failed',
    });
    expect(sentTo()).toEqual([]);
    expect(warn.mock.calls.find((call) => call[1] === 'ask.use.unread')?.[0]).toEqual({
      useId: USE,
      failure: 'aborted',
    });
  });

  it('starts no completion when the route lookup answers after the abort', async () => {
    await choose(A.id, [B.id]);
    const controller = new AbortController();
    vi.spyOn(model, 'hasRoute').mockImplementation(() => {
      controller.abort();
      return Promise.resolve(true);
    });
    const asker = await prepareModelUse(USE, controller.signal);
    await expect(asker(question({ model: undefined }))).resolves.toMatchObject({
      ok: false,
      reason: 'failed',
    });
    expect(sentTo()).toEqual([]);
    expect(await outcomes(1)).toEqual([['fake/a', 'failed']]);
  });

  it('starts no repair and no fallback when the reply comes back after the abort', async () => {
    await choose(A.id, [B.id]);
    const controller = new AbortController();
    model.reply(() => {
      controller.abort();
      return Promise.resolve('{"items":"no"}');
    });
    const asker = await prepareModelUse(USE, controller.signal);
    await expect(asker(question({ model: undefined }))).resolves.toMatchObject({
      ok: false,
      reason: 'failed',
    });
    expect(sentTo()).toEqual(['a']);
    await outcomes(1);
    // The reply that came back is still on the record.
    expect(log.rows[0]).toMatchObject({ outcome: 'failed', tokensInput: 100 });
  });

  it('gives a review follow-up summary 600 output tokens', async () => {
    model.reply('{"items":[]}');
    const asker = await prepareModelUse(USE, new AbortController().signal);
    await asker(question({ purpose: 'review_follow_up_summary', model: undefined }));
    expect(model.requests[0]?.maxOutputTokens).toBe(600);
  });

  // dd-cond-1: a review follow-up's finding may quote a person; its failure lines say a fixed word.
  describe('a review follow-up summary that fails', () => {
    const EMAIL = 'ada@example.com';
    const summaryQuestion = {
      purpose: 'review_follow_up_summary',
      prompt: `Finding: mail ${EMAIL} about the retention.`,
      output: { description: 'A title and a summary.', schema: FOLLOW_UP_SUMMARY_SCHEMA },
      scope: { changeRequestId: null },
      accept: checkFollowUpSummary,
    };

    it('refused by checkFollowUpSummary: no email in any line, only the failure word', async () => {
      await choose(A.id, []);
      const all = lines();
      // Schema-valid, and refused: one sentence, the title repeated.
      model.reply(
        JSON.stringify({ title: `Write to ${EMAIL}`, summary: `Write to ${EMAIL} today.` }),
      );
      const asker = await prepareModelUse(USE, new AbortController().signal);
      await expect(asker(summaryQuestion)).resolves.toMatchObject({ ok: false, reason: 'invalid' });
      await vi.waitFor(() => {
        expect(failedLine(all())).toBeDefined();
      });
      expect(all()).not.toContain(EMAIL);
      const line = failedLine(all());
      expect(line).toMatchObject({
        purpose: 'review_follow_up_summary',
        outcome: 'invalid',
        failure: 'refused',
        model: 'fake/a',
        provider: 'fake',
        repairs: 0,
        tokensInput: 100,
        tokensOutput: 20,
        durationMs: expect.any(Number),
      });
      expect(line).toHaveProperty('askId');
      expect(line).toHaveProperty('costUsd');
      expect(line).not.toHaveProperty('evidence');
      expect(line).not.toHaveProperty('schemaErrors');
      expect(line).not.toHaveProperty('err');
    });

    it('a malformed reply, twice: no email in any line', async () => {
      await choose(A.id, []);
      const all = lines();
      model.reply(`Sure! ${EMAIL}`, `{"title":"${EMAIL}"}`);
      const asker = await prepareModelUse(USE, new AbortController().signal);
      await expect(asker(summaryQuestion)).resolves.toMatchObject({ ok: false, reason: 'invalid' });
      await vi.waitFor(() => {
        expect(failedLine(all())).toMatchObject({ failure: 'unfit', repairs: 1 });
      });
      expect(all()).not.toContain(EMAIL);
    });

    it('a thrown provider error quoting the prompt: no email in any line', async () => {
      await choose(A.id, []);
      const all = lines();
      const thrown = Object.assign(new Error(`400: bad input "${EMAIL}"`), {
        evidence: `{"error":"${EMAIL}"}`,
      });
      model.reply(thrown);
      const asker = await prepareModelUse(USE, new AbortController().signal);
      await expect(asker(summaryQuestion)).resolves.toMatchObject({ ok: false, reason: 'failed' });
      await vi.waitFor(() => {
        expect(failedLine(all())).toMatchObject({ failure: 'provider_error' });
      });
      expect(all()).not.toContain(EMAIL);
    });
  });
});

// A question that names no model goes through its purpose's use (dispatcher-keeps-work-moving 1.2):
// the use's entry and fallbacks before the purpose's model and ROGO_ASK_MODEL; and a question that
// reached no model is a warning that says why (1.3).
describe("a purpose's model use", () => {
  const A = entryOf('00000000-0000-4000-8000-0000000000b1', 'judge-a');
  const B = entryOf('00000000-0000-4000-8000-0000000000b2', 'judge-b');
  let model: FakeModelCompletion;
  let log: FakeAskLog;
  let uses: FakeModelUses;

  beforeEach(() => {
    model = new FakeModelCompletion();
    log = new FakeAskLog();
    uses = new FakeModelUses([A, B]);
    registerModelCompletion(model);
    registerAskLog(log);
    registerModelUses(uses);
    configureAsk({ defaultModel: 'fake/default', timeoutMs: 1000, captureContent: false });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetModelCompletion();
    resetAskLog();
    resetModelUses();
  });

  it('resolves and asks a needsTools purpose on the assigned agent before any stored use or default', async () => {
    model = new FakeModelCompletion(new Map([['agent', { billed: false, tools: true }]]));
    registerModelCompletion(model);
    await uses.set('ask.evidence_summary', { entryId: A.id, fallbackEntryIds: [B.id] }, 'seed');
    const get = vi.spyOn(uses, 'get').mockRejectedValue(new Error('use unread'));
    expect(await askResolution('evidence_summary')).toEqual({
      from: 'assigned',
      refs: ['agent/ask'],
    });
    expect(await askHasModel('evidence_summary')).toBe(true);
    model.reply('{"items":[]}');
    expect(
      await ask(question({ model: undefined, purpose: 'evidence_summary', evidence: [] })),
    ).toMatchObject({ ok: true });
    expect(model.requests).toMatchObject([{ route: 'agent', model: 'ask' }]);
    expect(get).not.toHaveBeenCalled();
  });

  it('prepares the assigned asker for a needsTools use without reading provider choices', async () => {
    model = new FakeModelCompletion(new Map([['agent', { billed: false, tools: true }]]));
    registerModelCompletion(model);
    const get = vi.spyOn(uses, 'get').mockRejectedValue(new Error('use unread'));
    const asker = await prepareModelUse('ask.evidence_summary', new AbortController().signal);
    model.reply('{"items":[]}');
    expect(await asker(question({ purpose: 'evidence_summary', evidence: [] }))).toMatchObject({
      ok: true,
    });
    expect(model.requests).toMatchObject([{ route: 'agent', model: 'ask' }]);
    expect(get).not.toHaveBeenCalled();
  });

  it('requires tool hosting for needsTools availability and refuses an explicit provider evidence question', async () => {
    expect(await askHasModel('evidence_summary')).toBe(false);
    model = new FakeModelCompletion(
      new Map([
        ['agent', { billed: false }],
        ['fake', { billed: false }],
      ]),
    );
    registerModelCompletion(model);
    expect(await askHasModel('evidence_summary')).toBe(false);
    expect(
      await ask(question({ model: 'fake/explicit', purpose: 'evidence_summary', evidence: [] })),
    ).toMatchObject({ ok: false, reason: 'failed' });
    expect(model.requests).toHaveLength(0);
  });

  it('asks the use before ROGO_ASK_MODEL, its fallback after it', async () => {
    await uses.set('ask.similar_work', { entryId: A.id, fallbackEntryIds: [B.id] }, 'seed');
    model.reply(new Error('route answered 500'), '{"items":[]}');
    const answer = await ask(question({ model: undefined }));
    expect(answer.ok).toBe(true);
    expect(model.requests.map((r) => r.model)).toEqual(['judge-a', 'judge-b']);
    expect(await askResolution('similar_work')).toEqual({
      from: 'use',
      refs: ['fake/judge-a', 'fake/judge-b'],
    });
  });

  it('falls to ROGO_ASK_MODEL when the use names nothing, and to none without it', async () => {
    expect(await askResolution('review_follow_up_summary')).toEqual({
      from: 'default',
      refs: ['fake/default'],
    });
    configureAsk({ defaultModel: null, timeoutMs: 1000, captureContent: false });
    // Nothing names a model: the agent the `ask` assignment names.
    expect(await askResolution('review_follow_up_summary')).toEqual({
      from: 'assigned',
      refs: ['agent/ask'],
    });
    expect(await askHasModel('review_follow_up_summary')).toBe(false);
  });

  it('a caller naming its model skips the use', async () => {
    await uses.set('ask.similar_work', { entryId: A.id, fallbackEntryIds: [] }, 'seed');
    model.reply('{"items":[]}');
    await ask(question({ model: 'fake/own' }));
    expect(model.requests.map((r) => r.model)).toEqual(['own']);
  });

  it('reaches a model through the use alone, with no ROGO_ASK_MODEL', async () => {
    configureAsk({ defaultModel: null, timeoutMs: 1000, captureContent: false });
    await uses.set('ask.similar_work', { entryId: A.id, fallbackEntryIds: [] }, 'seed');
    expect(await askHasModel('similar_work')).toBe(true);
  });

  it('a use that cannot be read reaches no model and sends nothing', async () => {
    uses.beforeGet = () => Promise.reject(new Error('database unreachable'));
    expect(await askResolution('change_impact')).toMatchObject({ from: 'unread' });
    expect(await askHasModel('change_impact')).toBe(false);
    const answer = await ask(question({ model: undefined }));
    expect(answer).toMatchObject({ ok: false, reason: 'failed' });
    expect(model.requests).toHaveLength(0);
  });

  it('logs no_model at warn, naming the purpose and why', async () => {
    configureAsk({ defaultModel: null, timeoutMs: 1000, captureContent: false });
    const warn = vi.spyOn(getLogger(), 'warn');
    const info = vi.spyOn(getLogger(), 'info');
    const answer = await ask(question({ model: undefined, purpose: 'review_follow_up_summary' }));
    expect(answer).toMatchObject({ ok: false, reason: 'no_model' });
    await vi.waitFor(() => {
      expect(warn.mock.calls.some((c) => c[1] === 'ask.no_model')).toBe(true);
    });
    const line = warn.mock.calls.find((c) => c[1] === 'ask.no_model')?.[0] as Record<
      string,
      unknown
    >;
    expect(line).toMatchObject({ purpose: 'review_follow_up_summary', outcome: 'no_model' });
    // With nothing named it goes to the `ask` assignment, which this box cannot route.
    expect(String(line['why'])).toContain("model 'agent/ask' names no wired provider route");
    expect(info.mock.calls.some((c) => c[1] === 'ask.no_model')).toBe(false);
  });
});
