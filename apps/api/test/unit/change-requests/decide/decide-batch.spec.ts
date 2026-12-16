// The batch form of decide() (_plans/jev/jev-pilots-implementation.md 5.2) against the fakes: many
// subjects, each its own row with its own question ids, in as few requests as the purpose's
// question count and the caps allow; the claim per subject (concurrent batches share a row per
// subject, each item asked once); refusals before sending; the fallbacks; timeouts and hangs;
// each row's share of its request's tokens and cost; fail-soft.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  configureDecide,
  type DecideBatchInput,
  type DecideBatchItem,
  type DecideSettings,
  decide,
  decideBatch,
  startDecideBatch,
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
  DecisionQuestion,
  NoulQuestion,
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

const SETTINGS: DecideSettings = {
  timeoutMs: 200,
  maxInFlight: 8,
  act: [],
  captureContent: false,
  random: () => 0,
};

const PURPOSE = 'gate_comment_addressed';

function addressed(field: string): NoulQuestion {
  return {
    id: 'addressed',
    kind: 'noul',
    instructions: `Does the delivery address the item in \`${field}\`?`,
    criteria: { yes: 'It makes the change.', no: 'It does not, or the delivery does not show it.' },
  };
}

function item(n: number, text = `Item ${String(n)}: name the bound.`): DecideBatchItem {
  return {
    subject: { kind: 'ledger', key: `cr-1:3:cr:2:abc:${String(n)}` },
    state: { [`item_${String(n)}`]: text },
    questions: [addressed(`item_${String(n)}`)],
  };
}

function batch(
  items: DecideBatchItem[],
  overrides: Partial<DecideBatchInput> = {},
): DecideBatchInput {
  return {
    state: { delivery: 'The sender stops after three attempts.' },
    items,
    scope: { changeRequestId: 'cr-1', repositoryId: 'repo-1' },
    correlationId: 'corr-1',
    ...overrides,
  };
}

// A reply that waits until the spec opens it.
function gated(): { reply: ScriptedDecision; open: () => void } {
  const opened: (() => void)[] = [];
  const gate = new Promise<void>((resolve) => {
    opened.push(resolve);
  });
  return {
    reply: async (request) => {
      await gate;
      return await new FakeDecisionModel().decide(request);
    },
    open: () => {
      for (const open of opened) open();
    },
  };
}

const hang = (): Promise<never> =>
  new Promise<never>(() => {
    // Never settles.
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

// What each request sent, without the model it went to.
const asSent = (requests: FakeDecisionModel['requests']): unknown[] =>
  requests.map((r) => ({ state: r.state, questions: r.questions }));

describe('decideBatch', () => {
  let model: FakeDecisionModel;
  let log: FakeDecisionLog;
  let uses: FakeModelUses;

  beforeEach(async () => {
    model = new FakeDecisionModel();
    log = new FakeDecisionLog();
    uses = new FakeModelUses([JEV, GATEWAY]);
    await uses.set(`decide.${PURPOSE}`, { entryId: 'e-jev', fallbackEntryIds: [] }, 'test');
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

  it('asks every item in one request, each its own row with its own question id and answer', async () => {
    model.script('typesafe/jev-1.13.0', {
      ok: true,
      modelVersion: 'jev-1.13.0',
      answers: {
        '1.addressed': { kind: 'noul', pYes: 0.9 },
        '2.addressed': { kind: 'noul', pYes: 0.1 },
        '3.addressed': { kind: 'noul', pYes: 0.5 },
      },
      inputTokens: 900,
      outputTokens: 0,
      costUsd: 0.000_037_8,
    });
    const results = await decideBatch(PURPOSE, batch([item(1), item(2), item(3)]));

    expect(model.requests).toHaveLength(1);
    expect(model.requests[0]?.questions.map((q) => q.id)).toEqual([
      '1.addressed',
      '2.addressed',
      '3.addressed',
    ]);
    expect(Object.keys(model.requests[0]?.state ?? {})).toEqual([
      'delivery',
      'item_1',
      'item_2',
      'item_3',
    ]);
    expect(results.map((r) => r.status)).toEqual(['answered', 'answered', 'answered']);
    expect(results.map((r) => (r.status === 'answered' ? r.answers['addressed'] : null))).toEqual([
      { kind: 'noul', pYes: 0.9 },
      { kind: 'noul', pYes: 0.1 },
      { kind: 'noul', pYes: 0.5 },
    ]);
    expect(results[0]).toMatchObject({ model: 'typesafe/jev-1.13.0', mode: 'shadow' });

    const rows = [...log.rows.values()];
    expect(rows).toHaveLength(3);
    for (const [n, row] of rows.entries()) {
      expect(row).toMatchObject({
        purpose: PURPOSE,
        questionVersion: 1,
        mode: 'shadow',
        subject: { kind: 'ledger', key: `cr-1:3:cr:2:abc:${String(n + 1)}` },
        changeRequestId: 'cr-1',
        repositoryId: 'repo-1',
        correlationId: 'corr-1',
        outcome: 'ok',
        modelVersion: 'jev-1.13.0',
        tokensInput: 300,
      });
      // The row keeps its item's own id, and the item's field first.
      expect(row.questions.map((q) => q.id)).toEqual(['addressed']);
      expect(row.stateSummary).toBe(
        `item_${String(n + 1)}: Item ${String(n + 1)}: name the bound.\ndelivery: The sender stops after three attempts.`,
      );
      expect(row.attempts).toEqual([
        expect.objectContaining({ outcome: 'ok', inputTokens: 300, modelVersion: 'jev-1.13.0' }),
      ]);
    }
    // Each row's share of the request: summed, the rows are the request.
    const cost = rows.reduce((sum, r) => sum + (r.costUsd ?? 0), 0);
    expect(cost).toBeCloseTo(0.000_037_8, 12);
  });

  it('keeps the whole state as sent on each row only with CAPTURE_AGENT_CONTENT', async () => {
    configureDecide({ ...SETTINGS, captureContent: true });
    await decideBatch(PURPOSE, batch([item(1), item(2)]));
    const states = [...log.rows.values()].map((r) => JSON.parse(r.state ?? '{}') as unknown);
    expect(states).toEqual([
      { item_1: 'Item 1: name the bound.', delivery: 'The sender stops after three attempts.' },
      { item_2: 'Item 2: name the bound.', delivery: 'The sender stops after three attempts.' },
    ]);
  });

  it("cuts the items into requests under the purpose's question count", async () => {
    const items = Array.from({ length: 41 }, (_, i) => item(i + 1));
    const results = await decideBatch(PURPOSE, batch(items));
    expect(model.requests.map((r) => r.questions.length)).toEqual([40, 1]);
    expect(results.every((r) => r.status === 'answered')).toBe(true);
    expect(log.rows.size).toBe(41);
  });

  it("cuts them under the state caps: the items' own fields in half a request, the shared state cut", async () => {
    const big = 'x'.repeat(30_000);
    const items = [1, 2, 3, 4].map((n) => item(n, `${big} ${String(n)}`));
    const results = await decideBatch(
      PURPOSE,
      batch(items, { state: { delivery: big.repeat(4) } }),
    );
    expect(model.requests.length).toBeGreaterThan(1);
    for (const request of model.requests) {
      expect(JSON.stringify(request.state).length).toBeLessThanOrEqual(32_000 * 3);
      // An item's own field is never cut; the shared delivery is.
      for (const [key, value] of Object.entries(request.state)) {
        if (key.startsWith('item_')) expect(value.length).toBeGreaterThan(30_000);
      }
      expect(request.state['delivery']?.includes('characters cut')).toBe(true);
    }
    expect(model.requests.flatMap((r) => r.questions)).toHaveLength(4);
    expect(results.every((r) => r.status === 'answered')).toBe(true);
  });

  // run-logging 6.6: one decide.outcome (info) per request the batch settles, in the batch's CR
  // frame, naming its rows; no warn on the success path.
  it('logs one decide.outcome per request, in the change request frame', async () => {
    const outcomes: { fields: Record<string, unknown>; cr: string | undefined }[] = [];
    const info = vi.spyOn(getLogger(), 'info').mockImplementation(((
      fields: Record<string, unknown>,
      msg: string,
    ) => {
      if (msg === 'decide.outcome') {
        outcomes.push({ fields, cr: correlationStore.getStore()?.changeRequestId });
      }
    }) as never);
    const warn = vi.spyOn(getLogger(), 'warn');
    const items = Array.from({ length: 41 }, (_, i) => item(i + 1));
    await decideBatch(PURPOSE, batch(items));
    expect(outcomes).toHaveLength(2);
    expect(outcomes.map((o) => o.cr)).toEqual(['cr-1', 'cr-1']);
    expect(outcomes.map((o) => o.fields['items'])).toEqual([40, 1]);
    expect(outcomes[0]?.fields).toMatchObject({
      purpose: PURPOSE,
      outcome: 'ok',
      model: 'typesafe/jev-1.13.0',
      attempts: 1,
      durationMs: expect.any(Number),
    });
    const ids = outcomes.flatMap((o) => o.fields['decisionIds'] as string[]);
    expect(new Set(ids)).toEqual(new Set(log.rows.keys()));
    expect(warn).not.toHaveBeenCalled();
    info.mockRestore();
    warn.mockRestore();
  });

  it('refuses an item that cannot be sent — no row, the rest asked', async () => {
    const twice: DecideBatchItem = { ...item(2), state: { item_1: 'Same field as item 1.' } };
    const invalid: DecideBatchItem = {
      ...item(3),
      questions: [{ ...addressed('item_3'), instructions: '  ' }],
    };
    const tooMany: DecideBatchItem = {
      ...item(4),
      questions: Array.from({ length: 41 }, (_, i) => ({
        ...addressed('item_4'),
        id: `q${String(i)}`,
      })),
    };
    const results = await decideBatch(PURPOSE, batch([item(1), twice, invalid, tooMany, item(5)]));
    expect(results.map((r) => r.status)).toEqual([
      'answered',
      'abstained',
      'abstained',
      'abstained',
      'answered',
    ]);
    expect(results[1]).toMatchObject({ reason: 'failed', decisionId: null });
    expect([...log.rows.values()].map((r) => r.subject.key)).toEqual([
      'cr-1:3:cr:2:abc:1',
      'cr-1:3:cr:2:abc:5',
    ]);
    expect(model.requests[0]?.questions.map((q) => q.id)).toEqual(['1.addressed', '2.addressed']);
  });

  it('gives a subject asked already its row, and leaves it out of the request', async () => {
    await decideBatch(PURPOSE, batch([item(2)]));
    model.requests.length = 0;
    const results = await decideBatch(PURPOSE, batch([item(1), item(2), item(3)]));
    expect(results.map((r) => r.status)).toEqual(['answered', 'answered', 'answered']);
    expect(model.requests).toHaveLength(1);
    expect(Object.keys(model.requests[0]?.state ?? {})).toEqual(['delivery', 'item_1', 'item_3']);
    expect(log.rows.size).toBe(3);
  });

  it('four concurrent batches of the same subjects: one row each, every item asked exactly once', async () => {
    // Claims settle out of order, so the four batches interleave.
    let claims = 0;
    log.beforeClaim = () => {
      claims += 1;
      return new Promise((resolve) => setTimeout(resolve, (claims * 7) % 5));
    };
    const items = [1, 2, 3, 4, 5, 6].map((n) => item(n));
    const all = await Promise.all([1, 2, 3, 4].map(() => decideBatch(PURPOSE, batch(items))));
    expect(log.rows.size).toBe(6);
    const asked = model.requests.flatMap((r) =>
      Object.keys(r.state).filter((k) => k !== 'delivery'),
    );
    expect(asked.toSorted((a, b) => a.localeCompare(b))).toEqual([
      'item_1',
      'item_2',
      'item_3',
      'item_4',
      'item_5',
      'item_6',
    ]);
    for (const results of all) {
      for (const result of results) expect(['answered', 'pending']).toContain(result.status);
    }
  });

  it('settles `claimed` once the rows are claimed, before the answer', async () => {
    configureDecide({ ...SETTINGS, timeoutMs: 2000 });
    const gate = gated();
    model.script('typesafe/jev-1.13.0', gate.reply);
    const run = startDecideBatch(PURPOSE, batch([item(1), item(2)]));
    await run.claimed;
    expect([...log.rows.values()].map((r) => r.outcome)).toEqual(['pending', 'pending']);
    gate.open();
    const results = await run.results;
    expect(results.map((r) => r.status)).toEqual(['answered', 'answered']);
    expect([...log.rows.values()].map((r) => r.outcome)).toEqual(['ok', 'ok']);
  });

  it('writes no row without a route', async () => {
    model.unrouted.add('typesafe/jev-1.13.0');
    const results = await decideBatch(PURPOSE, batch([item(1), item(2)]));
    expect(results).toEqual([
      {
        status: 'abstained',
        decisionId: null,
        reason: 'no_route',
        answers: { addressed: { kind: 'abstained', reason: 'no_route' } },
      },
      {
        status: 'abstained',
        decisionId: null,
        reason: 'no_route',
        answers: { addressed: { kind: 'abstained', reason: 'no_route' } },
      },
    ]);
    expect(log.rows.size).toBe(0);
  });

  it('abstains `off` past the in-flight bound, a batch holding one place', async () => {
    configureDecide({ ...SETTINGS, maxInFlight: 1, timeoutMs: 2000 });
    const gate = gated();
    model.script('typesafe/jev-1.13.0', gate.reply);
    const first = startDecideBatch(PURPOSE, batch([item(1), item(2)]));
    await first.claimed;
    const second = await decide(PURPOSE, {
      state: { item_9: 'Another item.' },
      questions: [addressed('item_9')],
      subject: { kind: 'ledger', key: 'other' },
      scope: {},
    });
    expect(second).toMatchObject({ status: 'abstained', reason: 'off', decisionId: null });
    gate.open();
    expect((await first.results).map((r) => r.status)).toEqual(['answered', 'answered']);
  });

  it('a claim that fails leaves that item `failed` and out of the request', async () => {
    const real = log.claim.bind(log);
    log.claim = (claim) =>
      claim.subject.key.endsWith(':2') ? Promise.reject(new Error('db down')) : real(claim);
    const results = await decideBatch(PURPOSE, batch([item(1), item(2), item(3)]));
    expect(results.map((r) => r.status)).toEqual(['answered', 'abstained', 'answered']);
    expect(results[1]).toMatchObject({ reason: 'failed', decisionId: null });
    expect(Object.keys(model.requests[0]?.state ?? {})).toEqual(['delivery', 'item_1', 'item_3']);
  });

  it('falls back on a failed request; every row records both attempts', async () => {
    await uses.set(`decide.${PURPOSE}`, { entryId: 'e-jev', fallbackEntryIds: ['e-gw'] }, 'test');
    const failed: DecisionModelReply = { ok: false, reason: 'failed', detail: '429' };
    model.script('typesafe/jev-1.13.0', failed);
    const results = await decideBatch(PURPOSE, batch([item(1), item(2)]));
    expect(results.map((r) => (r.status === 'answered' ? r.model : r.status))).toEqual([
      'openrouter/typesafe/jev-1.13.0',
      'openrouter/typesafe/jev-1.13.0',
    ]);
    for (const row of log.rows.values()) {
      expect(row.attempts.map((a) => `${a.model}:${a.outcome}`)).toEqual([
        'typesafe/jev-1.13.0:failed',
        'openrouter/typesafe/jev-1.13.0:ok',
      ]);
      // An unpriced failed attempt leaves the row unpriced.
      expect(row.costUsd).toBeNull();
    }
  });

  it('a model that hangs: every row times out, and the batch returns in time', async () => {
    model.script('typesafe/jev-1.13.0', () => hang());
    const started = Date.now();
    const results = await decideBatch(PURPOSE, batch([item(1), item(2)]));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(results.map((r) => (r.status === 'abstained' ? r.reason : r.status))).toEqual([
      'timeout',
      'timeout',
    ]);
    expect([...log.rows.values()].map((r) => r.outcome)).toEqual(['timeout', 'timeout']);
  });

  it('a log that hangs on the claim: every item abstains `timeout`, nothing asked', async () => {
    log.beforeClaim = () => hang();
    const results = await decideBatch(PURPOSE, batch([item(1), item(2)]));
    expect(results.map((r) => (r.status === 'abstained' ? r.reason : r.status))).toEqual([
      'timeout',
      'timeout',
    ]);
    expect(model.requests).toHaveLength(0);
  });

  it('a completion that fails only logs: the answers still return', async () => {
    log.beforeComplete = () => Promise.reject(new Error('db down'));
    const results = await decideBatch(PURPOSE, batch([item(1), item(2)]));
    expect(results.map((r) => r.status)).toEqual(['answered', 'answered']);
    expect([...log.rows.values()].map((r) => r.outcome)).toEqual(['pending', 'pending']);
  });

  it('never throws: nothing wired abstains every item', async () => {
    resetModelUses();
    resetDecisionLog();
    resetDecisionModel();
    const results = await decideBatch(PURPOSE, batch([item(1), item(2)]));
    expect(results.map((r) => (r.status === 'abstained' ? r.reason : r.status))).toEqual([
      'failed',
      'failed',
    ]);
  });

  it('an empty batch asks nothing', async () => {
    expect(await decideBatch(PURPOSE, batch([]))).toEqual([]);
    expect(model.requests).toHaveLength(0);
  });

  describe("the request cap: the model entry's context window (jev-openrouter-and-fallback 2.2)", () => {
    // A delivery's ledger: 40 Nouls, the purpose's most, whose own fields fill half a 64K request
    // but not half a 32K one, beside a delivery longer than either.
    const ledger = batch(
      Array.from({ length: 40 }, (_, i) => item(i + 1, 'y'.repeat(1130))),
      { state: { delivery: 'd'.repeat(200_000) } },
    );
    // Forty questions of over 3,000 characters: the whole request's REQUEST_TOKENS binds before
    // the state plus the longest question's STATE_AND_QUESTION_TOKENS.
    const wordy = batch(
      Array.from({ length: 40 }, (_, i) => {
        const plain = item(i + 1);
        return {
          ...plain,
          questions: plain.questions.map((q) => ({
            ...q,
            instructions: `${q.instructions} ${'z'.repeat(3000)}`,
          })),
        };
      }),
      { state: { delivery: 'd'.repeat(200_000) } },
    );

    beforeEach(() => {
      uses = new FakeModelUses([JEV, GATEWAY, JEV_32K, NO_WINDOW, SOLAR]);
      registerModelUses(uses);
    });

    // The requests a batch is sent as with `entryId` as the model, on a fresh log so every item
    // is asked again.
    async function sentTo(
      entryId: string,
      asked: DecideBatchInput = ledger,
      fallbackEntryIds: string[] = [],
    ): Promise<typeof model.requests> {
      log = new FakeDecisionLog();
      registerDecisionLog(log);
      model.requests.length = 0;
      await uses.set(`decide.${PURPOSE}`, { entryId, fallbackEntryIds }, 'test');
      const results = await decideBatch(PURPOSE, asked);
      expect(results.map((r) => r.status)).toEqual(asked.items.map(() => 'answered'));
      return [...model.requests];
    }

    it('cuts a ledger batch to a 32,000-token model: more, smaller requests than at 64K', async () => {
      const today = await sentTo('e-jev');
      const capped = await sentTo('e-or-jev');
      expect(today.map((r) => r.questions.length)).toEqual([40]);
      expect(capped.length).toBeGreaterThan(today.length);
      expect(capped.flatMap((r) => r.questions)).toHaveLength(40);
      // At 64K the whole request runs past 32,000 tokens by every question but the longest.
      expect(today.map((r) => requestChars(r) > 32_000 * 3)).toEqual([true]);
      for (const request of capped) {
        expect(request.model).toBe('openrouter/typesafe/jev-1.13');
        expect(requestChars(request)).toBeLessThanOrEqual(32_000 * 3);
        // An item's own field is never cut; the shared delivery is.
        for (const [key, value] of Object.entries(request.state)) {
          if (key.startsWith('item_')) expect(value).toHaveLength(1130);
        }
        expect(request.state['delivery']?.includes('characters cut')).toBe(true);
      }
    });

    it('no context window, or one over REQUEST_TOKENS, cuts the batch as today', async () => {
      for (const asked of [ledger, wordy]) {
        const today = await sentTo('e-jev', asked);
        expect(today.map((r) => r.questions.length)).toEqual([40]);
        expect(asSent(await sentTo('e-no-window', asked))).toEqual(asSent(today));
        expect(asSent(await sentTo('e-solar', asked))).toEqual(asSent(today));
      }
    });

    it('a fallback gets the requests cut to the model, never re-cut to its own window', async () => {
      const failed: DecisionModelReply = { ok: false, reason: 'failed', detail: '400 too long' };
      model.script('openrouter/typesafe/jev-1.13', failed, failed, failed);
      const sent = await sentTo('e-or-jev', ledger, ['e-solar']);
      const primary = asSent(sent.filter((r) => r.model === 'openrouter/typesafe/jev-1.13'));
      const fallback = sent.filter((r) => r.model === 'openrouter/upstage/solar-decide-flash');
      expect(primary.length).toBeGreaterThan(1);
      expect(asSent(fallback)).toEqual(primary);
    });
  });
});
