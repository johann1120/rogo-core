import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SEED_AGENTS, seedAgentFields } from '../../prisma/seed-agents.js';
import { CATALOG_AGENT_IDS } from '../../src/agent-execution/core/assignments/global-default-policy.js';
import {
  SUBSCRIPTION_CHAIN_AGENT_IDS,
  subscriptionChainAssignments,
} from '../../src/agent-execution/core/assignments/subscription-chain-policy.js';
import type { HarnessId } from '../../src/agent-execution/core/domain/execution-profile.js';
import { subscriptionHarnessesOf } from '../../src/models/core/domain/subscriptions/chain.js';
import {
  hasSubscriptionLogin,
  registerSubscriptionLogin,
} from '../../src/models/core/ports/SubscriptionLogin.port.js';
import { getSubscriptionStore } from '../../src/models/core/ports/SubscriptionStore.port.js';
import { ProvidersReadinessCheck } from '../../src/platform/core/health/ProvidersReadinessCheck.js';
import { ReadinessGuardedWorkflowEngine } from '../../src/platform/core/health/ReadinessGuardedWorkflowEngine.js';
import { RepoEnvReadinessCheck } from '../../src/platform/core/health/RepoEnvReadinessCheck.js';
import { invalidateSystemStatus } from '../../src/platform/core/health/report.js';
import { SubscriptionsReadinessCheck } from '../../src/platform/core/health/SubscriptionsReadinessCheck.js';
import { registerReadinessCheck } from '../../src/platform/core/ports/ReadinessCheck.port.js';
import { FakeProviderProbe } from '../../src/shared/core/ports/__fakes__/FakeProviderProbe.js';
import { FakeProviderRegistry } from '../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import {
  getWorkflowEngine,
  registerWorkflowEngine,
} from '../../src/shared/core/ports/WorkflowEngine.port.js';
import { mapAgent } from '../../src/shared/infrastructure/data/prisma/mappers.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };

// Registers a failing BLOCKING check and puts the guard in front of the fake
// engine — what `wireSharedPorts` does for the real one.
function makeSystemDown(): void {
  registerReadinessCheck({
    id: 'assignments.global',
    title: 'Every activity has a global assignment',
    blocking: true,
    run: () =>
      Promise.resolve({
        passed: false,
        detail: '2 activities have no global assignment: developer, cr_closer',
        fix: { label: 'Activities (global)', href: '/activities?scope=global' },
      }),
  });
  registerWorkflowEngine(new ReadinessGuardedWorkflowEngine(getWorkflowEngine(), 'test'));
}

// What `ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS=true` leaves in a database: the
// Claude ⇄ GPT pairs as seeded, and their rows on the governed repository.
function assignSubscriptionPair(harness: TestHarness): void {
  const now = new Date();
  for (const id of SUBSCRIPTION_CHAIN_AGENT_IDS) seedAgent(harness, id);
  for (const row of subscriptionChainAssignments()) {
    const id = `sub-${row.activityType}`;
    harness.store.activityAgents.set(id, {
      id,
      activityType: row.activityType,
      agentId: row.agentId,
      scopeLevel: 'repository',
      scopeId: TEST_IDS.repositoryId,
      assuranceLevel: null,
      source: 'operator',
      clientId: null,
      customerId: null,
      repositoryId: TEST_IDS.repositoryId,
      changeRequestId: null,
      panelMemberIds: [],
      createdAt: now,
      updatedAt: now,
    });
  }
}

// One seeded agent, as the seed writes it.
function seedAgent(harness: TestHarness, id: string): void {
  const now = new Date();
  const seed = SEED_AGENTS.find((s) => s.id === id);
  if (seed === undefined) throw new Error(`no seeded agent ${id}`);
  harness.store.agents.set(
    id,
    mapAgent({
      id,
      description: seed.description,
      type: seed.type,
      family: seed.family,
      ...seedAgentFields(seed),
      modelEntryId: seed.modelEntryId,
      configuration: seed.configuration,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    }),
  );
}

// The subscriptions check as `wireSharedPorts` registers it, its "in use" read
// from the fake store the way `subscriptionHarnessesInUse` reads the database:
// every agent an assignment names — as its agent or as a review-panel member
// (_plans/review-panels.md, 2.6) — its own harness and its fallbacks'.
function registerSubscriptionsCheck(harness: TestHarness): void {
  const inUse = () => {
    const assigned = new Set(
      [...harness.store.activityAgents.values()].flatMap((row) => [
        ...(row.agentId === null ? [] : [row.agentId]),
        ...row.panelMemberIds,
      ]),
    );
    const harnesses = [...assigned].flatMap((id) => {
      const agent = harness.store.agents.get(id);
      return agent === undefined
        ? []
        : subscriptionHarnessesOf(agent.harness, agent.subscriptionFallbacks);
    });
    return Promise.resolve(new Set<HarnessId>(harnesses));
  };
  registerReadinessCheck(
    new SubscriptionsReadinessCheck({
      store: getSubscriptionStore(),
      hasLogin: hasSubscriptionLogin,
      inUse,
    }),
  );
}

async function createDraftCr(harness: TestHarness): Promise<string> {
  const res = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
    repositoryId: TEST_IDS.repositoryId,
    title: 'Tune the engine',
    requirements: 'Make the engine faster.',
  });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

describe('system status', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('is operational with an empty registry — what every other spec sees', async () => {
    const res = await request(harness.app).get('/api/system-status').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('operational');
    expect(res.body.data.checks).toEqual([]);
  });

  it('names every failed check, with what is wrong and where to fix it', async () => {
    makeSystemDown();
    const res = await request(harness.app).get('/api/system-status').set(auth);

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('down');
    const check = res.body.data.checks[0];
    expect(check.id).toBe('assignments.global');
    expect(check.blocking).toBe(true);
    expect(check.detail).toContain('developer');
    expect(check.fix.href).toBe('/activities?scope=global');
  });

  it('refuses to start a change request while down, quoting the check id', async () => {
    const crId = await createDraftCr(harness);
    makeSystemDown();

    const res = await request(harness.app).post(`/api/change-requests/${crId}/start`).set(auth);

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('SYSTEM_DOWN');
    expect(res.body.error.details.failedChecks).toEqual(['assignments.global']);
  });

  it('starts one normally when nothing is failing', async () => {
    const crId = await createDraftCr(harness);
    registerWorkflowEngine(new ReadinessGuardedWorkflowEngine(getWorkflowEngine(), 'test'));

    const res = await request(harness.app).post(`/api/change-requests/${crId}/start`).set(auth);

    expect(res.status).toBe(202);
  });

  // `degraded` is not a refusal: a Redis blip must not stop work.
  it('names a repository checks key in the banner report without refusing work', async () => {
    const crId = await createDraftCr(harness);
    registerReadinessCheck(
      new RepoEnvReadinessCheck({
        repositories: () =>
          Promise.resolve([
            {
              id: TEST_IDS.repositoryId,
              name: 'sample-repo',
              clonePath: 'customer/product/_repos/sample-repo',
              defaultBranch: 'main',
              settings: {},
            },
          ]),
        requiredKeys: () => Promise.resolve({ keys: ['CHECK_KEY'] }),
        readEnv: () =>
          Promise.resolve({ state: 'present', keys: ['CHECK_KEY'], empty: ['CHECK_KEY'] }),
      }),
    );
    registerWorkflowEngine(new ReadinessGuardedWorkflowEngine(getWorkflowEngine(), 'test'));
    const status = await request(harness.app).get('/api/system-status').set(auth);
    expect(status.body.data.status).toBe('degraded');
    expect(status.body.data.checks).toEqual([
      expect.objectContaining({
        id: 'repos.env',
        blocking: false,
        passed: false,
        detail: 'sample-repo: empty keys: CHECK_KEY',
      }),
    ]);
    const res = await request(harness.app).post(`/api/change-requests/${crId}/start`).set(auth);
    expect(res.status).toBe(202);
  });

  it('starts one while degraded', async () => {
    const crId = await createDraftCr(harness);
    registerReadinessCheck({
      id: 'probe.redis',
      title: 'Redis reachable',
      blocking: false,
      run: () => Promise.resolve({ passed: false, detail: 'connection refused' }),
    });
    registerWorkflowEngine(new ReadinessGuardedWorkflowEngine(getWorkflowEngine(), 'test'));

    const status = await request(harness.app).get('/api/system-status').set(auth);
    expect(status.body.data.status).toBe('degraded');

    const res = await request(harness.app).post(`/api/change-requests/${crId}/start`).set(auth);
    expect(res.status).toBe(202);
  });

  // D11: a provider that does not answer fails the steps on it, never the
  // system — the `providers` check reports, and work still starts.
  it('reports a provider that does not answer as degraded, and still starts work', async () => {
    const crId = await createDraftCr(harness);
    const probe = new FakeProviderProbe();
    probe.answers.set('splash', {
      ok: false,
      reason: 'GET http://splash.test/v1/models failed: fetch failed',
      errorClass: 'unreachable',
    });
    registerReadinessCheck(
      new ProvidersReadinessCheck({
        registry: new FakeProviderRegistry({
          providers: [
            { id: 'splash', kind: 'openai_compatible', baseURL: 'http://splash.test/v1' },
          ],
        }),
        probe,
        discovery: { keySet: () => false },
        env: { ROGO_PROVIDER_OLLAMA_URL: 'http://ml01.test:11434/v1' },
      }),
    );
    registerWorkflowEngine(new ReadinessGuardedWorkflowEngine(getWorkflowEngine(), 'test'));

    const status = await request(harness.app).get('/api/system-status').set(auth);
    expect(status.body.data.status).toBe('degraded');
    expect(status.body.data.checks).toEqual([
      expect.objectContaining({
        id: 'providers',
        blocking: false,
        passed: false,
        detail: 'splash: unreachable — GET http://splash.test/v1/models failed: fetch failed',
        fix: { label: 'Providers', href: '/providers' },
      }),
    ]);

    const res = await request(harness.app).post(`/api/change-requests/${crId}/start`).set(auth);
    expect(res.status).toBe(202);
  });

  // claude-gpt-assignments-everywhere 3.1: an environment that switched the
  // pair on and has no Codex login is told so on every page, naming Codex.
  it('names Codex when the Claude ⇄ GPT pair is assigned and Codex has no login', async () => {
    assignSubscriptionPair(harness);
    registerSubscriptionsCheck(harness);
    registerSubscriptionLogin('claude_code', { hasLogin: () => Promise.resolve(true) });

    const status = await request(harness.app).get('/api/system-status').set(auth);
    expect(status.body.data.status).toBe('degraded');
    const check = status.body.data.checks.find((c: { id: string }) => c.id === 'subscriptions');
    expect(check).toEqual(
      expect.objectContaining({
        blocking: false,
        passed: false,
        fix: { label: 'Subscriptions', href: '/subscriptions' },
      }),
    );
    expect(check.detail.split('; ')[0]).toBe('codex: no login on this box');

    registerSubscriptionLogin('codex', { hasLogin: () => Promise.resolve(true) });
    // The report is cached for 5 s; the next read after that sees the login.
    invalidateSystemStatus();
    const after = await request(harness.app).get('/api/system-status').set(auth);
    const passed = after.body.data.checks.find((c: { id: string }) => c.id === 'subscriptions');
    expect(passed.passed).toBe(true);
    expect(passed.detail).toContain('codex: available');
    expect(passed.detail).toContain('claude_code: available');
  });

  // _plans/review-panels.md, 2.6: an agent that sits only on a review panel is
  // in use, so a harness only a member runs on goes red when it has no login.
  it('names Codex when a Codex agent sits only on a review panel', async () => {
    const sol = CATALOG_AGENT_IDS.gptChain;
    seedAgent(harness, sol);
    registerSubscriptionsCheck(harness);
    registerSubscriptionLogin('claude_code', { hasLogin: () => Promise.resolve(true) });

    // Every row names the Null agent, which runs on no subscription.
    const before = await request(harness.app).get('/api/system-status').set(auth);
    const unused = before.body.data.checks.find((c: { id: string }) => c.id === 'subscriptions');
    expect(unused.passed).toBe(true);
    expect(unused.detail).toContain('codex: no login on this box (no assigned agent runs on it)');

    // The global design_review_l2 row becomes a panel: still the Null agent as
    // its consolidator, Codex's agent a member and on no row of its own.
    const row = [...harness.store.activityAgents.values()].find(
      (r) => r.activityType === 'design_review_l2' && r.scopeLevel === 'global',
    );
    if (row === undefined) throw new Error('the harness seeds no global design_review_l2 row');
    harness.store.activityAgents.set(row.id, {
      ...row,
      panelMemberIds: [TEST_IDS.nullAgentId, sol],
    });
    expect([...harness.store.activityAgents.values()].some((r) => r.agentId === sol)).toBe(false);

    invalidateSystemStatus();
    const status = await request(harness.app).get('/api/system-status').set(auth);
    expect(status.body.data.status).toBe('degraded');
    const check = status.body.data.checks.find((c: { id: string }) => c.id === 'subscriptions');
    expect(check.passed).toBe(false);
    expect(check.detail.split('; ')[0]).toBe('codex: no login on this box');
  });

  // The whole point: the system is correctable while red.
  it('keeps the pages that fix it reachable while down', async () => {
    makeSystemDown();

    const status = await request(harness.app).get('/api/system-status').set(auth);
    expect(status.status).toBe(200);

    const assignments = await request(harness.app)
      .get('/api/activity-assignments/effective?scopeLevel=global')
      .set(auth);
    expect(assignments.status).toBe(200);

    // A live type whose global row is gone: what the default policy fills back in. (It was
    // `refutation`, left out of the fake roster, until the refuter was retired — a dead type gets
    // no default.)
    const gone = [...harness.store.activityAgents.values()].find(
      (r) => r.activityType === 'merge_resolution' && r.scopeLevel === 'global',
    );
    if (gone === undefined) throw new Error('the harness seeds no global merge_resolution row');
    harness.store.activityAgents.delete(gone.id);

    // The policy writes the CATALOG agent ids (`prisma/seed.ts` group 2, seeded
    // in every environment); the fake store mints its own, so give it the one
    // the off-rig policy names.
    const fakeNull = harness.store.agents.get(TEST_IDS.nullAgentId);
    if (!fakeNull) throw new Error('the fake store lost its null agent');
    harness.store.agents.set(CATALOG_AGENT_IDS.nullAgent, {
      ...fakeNull,
      id: CATALOG_AGENT_IDS.nullAgent,
    });

    // `ask` (dispatcher-keeps-work-moving 1.2) is not in the harness's roster (each one there mints
    // an id the other specs depend on): its activity and global row are given here, as the seed
    // gives them, so only the gone row is filled back in.
    const like = harness.store.activities.get('assist');
    const likeRow = [...harness.store.activityAgents.values()].find(
      (r) => r.activityType === 'assist' && r.scopeLevel === 'global',
    );
    if (like === undefined || likeRow === undefined) throw new Error('the harness lost assist');
    harness.store.activities.set('ask', { ...like, activityType: 'ask' });
    harness.store.activityAgents.set('ask-global-row', {
      ...likeRow,
      id: 'ask-global-row',
      activityType: 'ask',
    });
    harness.store.activities.set('claim_verifier', { ...like, activityType: 'claim_verifier' });
    harness.store.activityAgents.set('claim-verifier-global-row', {
      ...likeRow,
      id: 'claim-verifier-global-row',
      activityType: 'claim_verifier',
    });
    harness.store.activities.set('intake_needs', { ...like, activityType: 'intake_needs' });
    harness.store.activityAgents.set('intake-needs-global-row', {
      ...likeRow,
      id: 'intake-needs-global-row',
      activityType: 'intake_needs',
    });
    harness.store.activities.set('repository_question', {
      ...like,
      activityType: 'repository_question',
    });
    harness.store.activityAgents.set('repository-question-global-row', {
      ...likeRow,
      id: 'repository-question-global-row',
      activityType: 'repository_question',
    });
    harness.store.activities.set('test_determination', {
      ...like,
      activityType: 'test_determination',
    });
    harness.store.activityAgents.set('test-determination-global-row', {
      ...likeRow,
      id: 'test-determination-global-row',
      activityType: 'test_determination',
    });

    const applied = await request(harness.app)
      .post('/api/activity-assignments/apply-global-defaults')
      .set(auth);
    expect(applied.status).toBe(200);
    expect(applied.body.data.created).toEqual(['merge_resolution']);
  });
});
