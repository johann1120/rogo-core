// The subscriptions of this environment through the api (_plans/subscription-fallback/design.md,
// D1, D11; Phase 2): one row per subscription harness with the defaults, the operator's settings
// changed and refused, a cooldown cleared, the leases dropped.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { registerSubscriptionLogin } from '../../src/models/core/ports/SubscriptionLogin.port.js';
import { registerSubscriptionUsageProbe } from '../../src/models/core/ports/SubscriptionUsageProbe.port.js';
import { closeEditors, editorOf } from '../_helpers/editor-session.js';
import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };

describe('/api/subscriptions', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('lists one row per subscription harness, with the defaults', async () => {
    const res = await request(harness.app).get('/api/subscriptions').set(auth);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      {
        harness: 'claude_code',
        displayName: 'Claude Code',
        concurrencyNote: null,
        loggedIn: expect.any(Boolean),
        enabled: true,
        maxConcurrent: 6,
        minPercentLeft: 10,
        planPriceUsdMonthly: null,
        maxAnalysis: 1,
        maxQuestions: 4,
        cooldown: null,
        usage: null,
        leases: [],
      },
      {
        harness: 'codex',
        displayName: 'Codex',
        concurrencyNote: expect.stringContaining('no lock across processes'),
        loggedIn: expect.any(Boolean),
        enabled: true,
        maxConcurrent: 6,
        minPercentLeft: 10,
        planPriceUsdMonthly: null,
        maxAnalysis: 1,
        maxQuestions: 4,
        cooldown: null,
        usage: null,
        leases: [],
      },
      {
        harness: 'grok',
        displayName: 'Grok',
        concurrencyNote: null,
        loggedIn: expect.any(Boolean),
        enabled: true,
        maxConcurrent: 6,
        minPercentLeft: 10,
        planPriceUsdMonthly: null,
        maxAnalysis: 1,
        maxQuestions: 4,
        cooldown: null,
        usage: null,
        leases: [],
      },
    ]);
  });

  it('changes the settings it is sent, and only those', async () => {
    const res = await request(harness.app)
      .patch('/api/subscriptions/claude_code')
      .set(auth)
      .send({ maxConcurrent: 2, minPercentLeft: 5 });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ enabled: true, maxConcurrent: 2, minPercentLeft: 5 });
    expect(await harness.subscriptions.get('claude_code')).toMatchObject({ maxConcurrent: 2 });
  });

  it('refuses a setting out of range, an unknown field and an empty change', async () => {
    for (const body of [{ maxConcurrent: 0 }, { minPercentLeft: 101 }, { model: 'x' }, {}]) {
      const res = await request(harness.app)
        .patch('/api/subscriptions/claude_code')
        .set(auth)
        .send(body);
      expect(res.status).toBe(400);
    }
    expect(await harness.subscriptions.get('claude_code')).toMatchObject({
      maxConcurrent: 6,
      minPercentLeft: 10,
    });
  });

  // tokens-and-cost-everywhere 6.2: the plan's monthly price.
  it('sets a plan price to the cent, keeps it when not sent, and clears it with null', async () => {
    const patch = (body: object) =>
      request(harness.app).patch('/api/subscriptions/claude_code').set(auth).send(body);
    const set = await patch({ planPriceUsdMonthly: 200 });
    expect(set.status).toBe(200);
    expect(set.body.data).toMatchObject({ planPriceUsdMonthly: 200 });
    const kept = await patch({ maxConcurrent: 2 });
    expect(kept.body.data).toMatchObject({ planPriceUsdMonthly: 200, maxConcurrent: 2 });
    const cleared = await patch({ planPriceUsdMonthly: null });
    expect(cleared.body.data).toMatchObject({ planPriceUsdMonthly: null });
    expect(await harness.subscriptions.get('claude_code')).toMatchObject({
      planPriceUsdMonthly: null,
    });
  });

  it('refuses a negative price, one above the cap and fractions of a cent', async () => {
    for (const planPriceUsdMonthly of [-1, 100_001, 19.999, 'twenty']) {
      const res = await request(harness.app)
        .patch('/api/subscriptions/claude_code')
        .set(auth)
        .send({ planPriceUsdMonthly });
      expect(res.status).toBe(400);
    }
    expect(await harness.subscriptions.get('claude_code')).toMatchObject({
      planPriceUsdMonthly: null,
    });
  });

  it('answers 404 for a harness with no subscription and 400 for no harness at all', async () => {
    const dsh = await request(harness.app)
      .patch('/api/subscriptions/dsh')
      .set(auth)
      .send({ enabled: false });
    expect(dsh.status).toBe(404);
    const unknown = await request(harness.app).get('/api/subscriptions/gemini').set(auth);
    expect(unknown.status).toBe(400);
  });

  it('keeps a refused login cooling down until there is a login again', async () => {
    await harness.subscriptions.setCooldown('claude_code', {
      until: new Date(Date.now() + 3_600_000),
      reason: 'needs_login',
    });
    const refused = await request(harness.app)
      .post('/api/subscriptions/claude_code/clear-cooldown')
      .set(auth);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain('log in first');

    registerSubscriptionLogin('claude_code', { hasLogin: () => Promise.resolve(true) });
    const cleared = await request(harness.app)
      .post('/api/subscriptions/claude_code/clear-cooldown')
      .set(auth);
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.cooldown).toBeNull();
    expect(cleared.body.data.loggedIn).toBe(true);
  });

  // D11: the page says Needs login from this, not only from a cooldown.
  it('says whether this environment holds each plan’s login', async () => {
    registerSubscriptionLogin('codex', { hasLogin: () => Promise.resolve(true) });
    const res = await request(harness.app).get('/api/subscriptions').set(auth);
    expect(
      Object.fromEntries(
        (res.body.data as { harness: string; loggedIn: boolean }[]).map((s) => [
          s.harness,
          s.loggedIn,
        ]),
      ),
    ).toEqual({ claude_code: false, codex: true, grok: false });
  });

  it('clears a cooldown and drops the leases', async () => {
    await harness.subscriptions.setCooldown('claude_code', {
      until: new Date(Date.now() + 3_600_000),
      reason: 'exhausted',
    });
    await harness.subscriptions.acquireLease('claude_code', {
      kind: 'headless',
      holder: 'record-1',
      ttlMs: 90_000,
    });
    const before = await request(harness.app).get('/api/subscriptions/claude_code').set(auth);
    expect(before.body.data.cooldown).toMatchObject({ reason: 'exhausted', model: null });
    expect(before.body.data.leases).toMatchObject([{ kind: 'headless', holder: 'record-1' }]);

    const cleared = await request(harness.app)
      .post('/api/subscriptions/claude_code/clear-cooldown')
      .set(auth);
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.cooldown).toBeNull();

    const dropped = await request(harness.app)
      .delete('/api/subscriptions/claude_code/leases')
      .set(auth);
    expect(dropped.status).toBe(200);
    expect(dropped.body.data.leases).toEqual([]);
  });

  it('refreshes usage where the harness can be asked, under a usage_probe lease', async () => {
    const none = await request(harness.app)
      .post('/api/subscriptions/claude_code/refresh-usage')
      .set(auth);
    expect(none.status).toBe(409);
    expect(none.body.error.message).toContain('does not report its usage on demand');

    const leases: unknown[] = [];
    registerSubscriptionUsageProbe('codex', {
      read: async () => {
        leases.push((await harness.subscriptions.get('codex'))?.leases.map((l) => l.kind));
        return {
          windows: [
            { name: 'five_hour', usedPercent: 33, resetsAt: new Date('2026-10-03T07:40:00.000Z') },
          ],
          source: 'account/rateLimits/read',
          observedAt: new Date('2026-10-03T05:00:00.000Z'),
          overage: false,
        };
      },
    });
    const res = await request(harness.app).post('/api/subscriptions/codex/refresh-usage').set(auth);
    expect(res.status).toBe(200);
    expect(leases).toEqual([['usage_probe']]);
    expect(res.body.data.usage).toMatchObject({
      windows: [{ name: 'five_hour', usedPercent: 33, resetsAt: '2026-10-03T07:40:00.000Z' }],
      source: 'account/rateLimits/read',
    });
    expect(res.body.data.leases).toEqual([]);
    const editor = await editorOf(harness, 'tester');
    expect(await editor.ok('subscription_refresh_usage', { harness: 'codex' })).toMatchObject({
      usage: { windows: [{ name: 'five_hour', usedPercent: 33 }] },
      leases: [],
    });
    await closeEditors();

    await harness.subscriptions.updateSettings('codex', { maxConcurrent: 1 });
    await harness.subscriptions.acquireLease('codex', {
      kind: 'headless',
      holder: 'r',
      ttlMs: 90_000,
    });
    const busy = await request(harness.app)
      .post('/api/subscriptions/codex/refresh-usage')
      .set(auth);
    expect(busy.status).toBe(409);
  });
});

// tokens-and-cost-everywhere 6.3–6.5: a plan's month through the api — every plan listed, its
// value against its current price, each model's $ per 1M tokens, cache-hit and savings at
// current rates.
describe('/api/subscriptions/figures', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  function session(over: {
    id: string;
    subscriptionId: string | null;
    startedAt: string;
    apiCostUsd: number | null;
    model: string;
  }) {
    harness.store.agentSessions.set(over.id, {
      id: over.id,
      activityRecordId: null,
      agentId: 'agent-1',
      status: 'success',
      authMode: 'subscription',
      subscriptionId: over.subscriptionId,
      tokensInput: 1_000_000,
      tokensOutput: 0,
      tokensCachedInput: 1_000_000,
      apiCostUsd: over.apiCostUsd,
      model: over.model,
      errorMessage: null,
      metadata: {},
      startedAt: new Date(over.startedAt),
      endedAt: new Date(over.startedAt),
    });
  }

  it('reads one month: plan value at current price, $ per 1M, cache-hit and savings', async () => {
    await harness.subscriptions.updateSettings('claude_code', { planPriceUsdMonthly: 200 });
    harness.modelRates.answer = () =>
      Promise.resolve({
        ok: true,
        byModel: new Map([
          ['claude-opus-5-5', { prompt: 2e-6, completion: 1e-5, cacheRead: 1e-7, request: 0 }],
        ]),
      });
    session({
      id: 's-1',
      subscriptionId: 'claude_code',
      startedAt: '2026-11-03T10:00:00.000Z',
      apiCostUsd: 400,
      model: 'claude-opus-5-5',
    });
    // Another month, and an unstamped session: neither counts.
    session({
      id: 's-2',
      subscriptionId: 'claude_code',
      startedAt: '2026-10-03T10:00:00.000Z',
      apiCostUsd: 99,
      model: 'claude-opus-5-5',
    });
    session({
      id: 's-3',
      subscriptionId: null,
      startedAt: '2026-11-03T10:00:00.000Z',
      apiCostUsd: 99,
      model: 'claude-opus-5-5',
    });

    const res = await request(harness.app)
      .get('/api/subscriptions/figures?month=2026-11')
      .set(auth);

    expect(res.status).toBe(200);
    expect(res.body.data.month).toBe('2026-11');
    const plans = res.body.data.plans as { subscription: string; planValue: number | null }[];
    expect(plans.map((p) => [p.subscription, p.planValue])).toEqual([
      ['claude_code', 2],
      ['codex', null],
      ['grok', null],
    ]);
    expect(res.body.data.models).toEqual([
      expect.objectContaining({
        model: 'claude-opus-5-5',
        sessions: 1,
        usage: expect.objectContaining({ chargedUsd: 0, estimatedUsd: 400 }),
        usdPerMillionTokens: 400,
        cacheHitRate: 1,
        savings: { status: 'known', usd: 1.9 },
      }),
    ]);
    expect(harness.modelRates.calls.map((c) => c.models)).toEqual([['claude-opus-5-5']]);
  });

  it('defaults to the current UTC month; a failed rates read leaves all but savings', async () => {
    harness.modelRates.answer = () => Promise.resolve({ ok: false, reason: 'timeout' });
    session({
      id: 's-now',
      subscriptionId: 'codex',
      startedAt: new Date().toISOString(),
      apiCostUsd: 1,
      model: 'gpt-6.1-sol',
    });
    const res = await request(harness.app).get('/api/subscriptions/figures').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.month).toBe(new Date().toISOString().slice(0, 7));
    expect(res.body.data.models[0]).toMatchObject({
      model: 'gpt-6.1-sol',
      usage: { estimatedUsd: 1 },
      savings: { status: 'rates_unavailable', usd: null },
    });
  });

  it('refuses a month that is not YYYY-MM', async () => {
    for (const month of ['2026-13', '2026-1', 'november']) {
      const res = await request(harness.app)
        .get(`/api/subscriptions/figures?month=${month}`)
        .set(auth);
      expect(res.status).toBe(400);
    }
  });
});
