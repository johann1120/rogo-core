import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chainForScope } from '../../src/agent-execution/core/assignments/resolve-effective-for-scope.js';
import { getEffectiveAgentResolver } from '../../src/agent-execution/core/ports/EffectiveAgentResolver.port.js';
import { liveActivityTypes } from '../../src/change-requests/core/activities/activity-types.js';
import type { Agent, ScopeLevel } from '../../src/shared/core/domain/types.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import {
  buildTestApp,
  recordedBranch,
  resetAllPorts,
  SEEDED_ACTIVITIES,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const auth = { 'x-test-user': 'tester' };
// The seeded `human` agent row (test/integration/_setup.ts).
const HUMAN_AGENT_ID = '00000000-0000-4000-8000-000000000031';

describe('/api/activity-assignments', () => {
  let harness: TestHarness;
  const put = (body: Record<string, unknown>) =>
    request(harness.app).put('/api/activity-assignments').set(auth).send(body);
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  describe('PUT / (upsert)', () => {
    // Change request intake is worked only as a hosted session or headless
    // (stage 2, chunk 4e): an own-editor profile is refused for it.
    it('refuses a user_session agent for a hosted-only activity (cr_intake), and allows it elsewhere', async () => {
      const base = harness.store.agents.get(TEST_IDS.nullAgentId);
      if (!base) throw new Error('the harness seeds the null agent');
      const editorId = '00000000-0000-4000-8000-0000000000ed';
      harness.store.agents.set(editorId, { ...base, id: editorId, mode: 'user_session' });

      const refused = await put({
        activityType: 'cr_intake',
        agentId: editorId,
        scopeLevel: 'global',
        scopeId: null,
      });
      expect(refused.status).toBe(422);
      expect(refused.body.error.code).toBe('USER_SESSION_NOT_ALLOWED');

      const hosted = await put({
        activityType: 'cr_intake',
        agentId: TEST_IDS.nullAgentId,
        scopeLevel: 'global',
        scopeId: null,
      });
      expect(hosted.status).toBe(200);

      const elsewhere = await put({
        activityType: 'solution_architect',
        agentId: editorId,
        scopeLevel: 'repository',
        scopeId: TEST_IDS.repositoryId,
      });
      expect(elsewhere.status).toBe(200);
    });

    it('upserts a client-scoped assignment', async () => {
      const res = await request(harness.app).put('/api/activity-assignments').set(auth).send({
        activityType: 'developer',
        agentId: TEST_IDS.nullAgentId,
        scopeLevel: 'client',
        scopeId: TEST_IDS.clientId,
      });
      expect(res.status).toBe(200);
      expect(res.body.data.scopeLevel).toBe('client');
      expect(res.body.data.clientId).toBe(TEST_IDS.clientId);
    });

    it('upserts at customer / repository / change_request scope', async () => {
      const cr = '00000000-0000-4000-8000-aaaaaaaaaaaa';
      for (const [scopeLevel, scopeId] of [
        ['customer', TEST_IDS.customerId],
        ['repository', TEST_IDS.repositoryId],
        ['change_request', cr],
      ] as const) {
        const res = await request(harness.app).put('/api/activity-assignments').set(auth).send({
          activityType: 'developer',
          agentId: TEST_IDS.nullAgentId,
          scopeLevel,
          scopeId,
        });
        expect(res.status).toBe(200);
        expect(res.body.data.scopeLevel).toBe(scopeLevel);
      }
    });

    // five-signal-design-triage Phase 3 — the level is part of the row's identity.
    it('a level-keyed row sits beside the every-level row for the same activity and scope', async () => {
      const every = await put({
        activityType: 'solution_architect',
        agentId: TEST_IDS.nullAgentId,
        scopeLevel: 'global',
        scopeId: null,
      });
      const full = await put({
        activityType: 'solution_architect',
        agentId: TEST_IDS.nullAgentId,
        scopeLevel: 'global',
        scopeId: null,
        assuranceLevel: 3,
      });
      expect(every.status).toBe(200);
      expect(full.status).toBe(200);
      expect(full.body.data.assuranceLevel).toBe(3);
      expect(every.body.data.assuranceLevel).toBeNull();
      expect(full.body.data.id).not.toBe(every.body.data.id);
      // A second PUT at the same level updates that row, not the other.
      const again = await put({
        activityType: 'solution_architect',
        agentId: null,
        scopeLevel: 'global',
        scopeId: null,
        assuranceLevel: 3,
      });
      expect(again.body.data.id).toBe(full.body.data.id);
      expect(again.body.data.agentId).toBeNull();
    });

    // admin-ui-execution-and-defaults Phase 0 — who wrote the row.
    it('defaults source to operator, and accepts an explicit source', async () => {
      const defaulted = await put({
        activityType: 'developer',
        agentId: TEST_IDS.nullAgentId,
        scopeLevel: 'client',
        scopeId: TEST_IDS.clientId,
      });
      expect(defaulted.body.data.source).toBe('operator');

      const explicit = await put({
        activityType: 'solution_architect',
        agentId: TEST_IDS.nullAgentId,
        scopeLevel: 'client',
        scopeId: TEST_IDS.clientId,
        source: 'architect',
      });
      expect(explicit.body.data.source).toBe('architect');
    });

    it('400s on a level outside the vocabulary', async () => {
      const res = await put({
        activityType: 'solution_architect',
        agentId: TEST_IDS.nullAgentId,
        scopeLevel: 'global',
        scopeId: null,
        assuranceLevel: 9,
      });
      expect(res.status).toBe(400);
    });

    it('400s if global has a scopeId', async () => {
      const res = await request(harness.app).put('/api/activity-assignments').set(auth).send({
        activityType: 'developer',
        agentId: null,
        scopeLevel: 'global',
        scopeId: TEST_IDS.clientId,
      });
      expect(res.status).toBe(400);
    });

    it('400s if non-global has scopeId=null', async () => {
      const res = await request(harness.app).put('/api/activity-assignments').set(auth).send({
        activityType: 'developer',
        agentId: null,
        scopeLevel: 'client',
        scopeId: null,
      });
      expect(res.status).toBe(400);
    });

    it('updates the existing row on second upsert (idempotent)', async () => {
      const sizeBefore = harness.store.activityAgents.size;
      await request(harness.app).put('/api/activity-assignments').set(auth).send({
        activityType: 'developer',
        agentId: TEST_IDS.nullAgentId,
        scopeLevel: 'client',
        scopeId: TEST_IDS.clientId,
      });
      await request(harness.app).put('/api/activity-assignments').set(auth).send({
        activityType: 'developer',
        agentId: null,
        scopeLevel: 'client',
        scopeId: TEST_IDS.clientId,
      });
      expect(harness.store.activityAgents.size).toBe(sizeBefore + 1);
    });
  });

  describe('GET /by-repository/:repositoryId', () => {
    it('returns global + scoped assignments along the chain', async () => {
      await request(harness.app).put('/api/activity-assignments').set(auth).send({
        activityType: 'developer',
        agentId: TEST_IDS.nullAgentId,
        scopeLevel: 'repository',
        scopeId: TEST_IDS.repositoryId,
      });
      const res = await request(harness.app)
        .get(`/api/activity-assignments/by-repository/${TEST_IDS.repositoryId}`)
        .set(auth);
      expect(res.status).toBe(200);
      // SEEDED_ACTIVITIES globals + 1 repo-scoped.
      expect(res.body.data).toHaveLength(SEEDED_ACTIVITIES.length + 1);
    });

    it('404s on unknown repository', async () => {
      const res = await request(harness.app)
        .get('/api/activity-assignments/by-repository/00000000-0000-4000-8000-999999999999')
        .set(auth);
      expect(res.status).toBe(404);
    });
  });

  describe('DELETE /:id', () => {
    it('deletes a single assignment', async () => {
      const created = await request(harness.app).put('/api/activity-assignments').set(auth).send({
        activityType: 'developer',
        agentId: TEST_IDS.nullAgentId,
        scopeLevel: 'client',
        scopeId: TEST_IDS.clientId,
      });
      const sizeBefore = harness.store.activityAgents.size;
      const res = await request(harness.app)
        .delete(`/api/activity-assignments/${created.body.data.id as string}`)
        .set(auth);
      expect(res.status).toBe(204);
      expect(harness.store.activityAgents.size).toBe(sizeBefore - 1);
    });
  });
});

// five-signal-design-triage Phase 3 — at one scope level a row keyed on the
// told assurance level beats the every-level row; a row keyed on another level
// never applies; and scope precedence still comes first.
describe('level-keyed resolution', () => {
  let harness: TestHarness;
  const put = (body: Record<string, unknown>) =>
    request(harness.app).put('/api/activity-assignments').set(auth).send(body);
  beforeEach(async () => {
    harness = buildTestApp();
    // The seeded global every-level row is the Null agent. Add a level-3 row
    // at global naming the human agent, so the two are distinguishable.
    await put({
      activityType: 'solution_architect',
      agentId: HUMAN_AGENT_ID,
      scopeLevel: 'global',
      scopeId: null,
      assuranceLevel: 3,
    });
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('picks the level-keyed row when that level is told', async () => {
    expect((await resolve(3))?.assignment.agentId).toBe(HUMAN_AGENT_ID);
  });

  it('falls back to the every-level row for another level, and when none is told', async () => {
    expect((await resolve(1))?.assignment.agentId).toBe(TEST_IDS.nullAgentId);
    expect((await resolve())?.assignment.agentId).toBe(TEST_IDS.nullAgentId);
  });

  it('a more specific scope still wins over a level match at a broader one', async () => {
    await put({
      activityType: 'solution_architect',
      agentId: TEST_IDS.nullAgentId,
      scopeLevel: 'repository',
      scopeId: TEST_IDS.repositoryId,
    });
    const resolved = await resolve(3);
    expect(resolved?.resolvedFrom).toBe('repository');
    expect(resolved?.assignment.agentId).toBe(TEST_IDS.nullAgentId);
  });
});

function resolve(assuranceLevel?: 1 | 2 | 3) {
  return getEffectiveAgentResolver().resolve({
    activityType: 'solution_architect',
    repositoryId: TEST_IDS.repositoryId,
    ...(assuranceLevel !== undefined && { assuranceLevel }),
  });
}

// admin-ui-execution-and-defaults Phase 0 — "what is in force at this scope,
// for every live activity type at once".
describe('GET /api/activity-assignments/effective', () => {
  let harness: TestHarness;
  const put = (body: Record<string, unknown>) =>
    request(harness.app).put('/api/activity-assignments').set(auth).send(body);
  const effective = (scopeLevel: string, scopeId?: string) =>
    request(harness.app)
      .get('/api/activity-assignments/effective')
      .query({ scopeLevel, ...(scopeId !== undefined && { scopeId }) })
      .set(auth);

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('one row per live activity type, chain ending in global', async () => {
    const res = await effective('global');
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(liveActivityTypes().length);
    for (const row of res.body.data) {
      expect(row.chain).toEqual(['global']);
      expect(typeof row.stage).toBe('string');
    }
  });

  it('a live type with no row anywhere resolves to no effective agent', async () => {
    // `merge_resolution` with its one global row taken away — nothing is assigned to it at any
    // scope.
    const gone = [...harness.store.activityAgents.values()].find(
      (r) => r.activityType === 'merge_resolution' && r.scopeLevel === 'global',
    );
    if (gone === undefined) throw new Error('the harness seeds no global merge_resolution row');
    harness.store.activityAgents.delete(gone.id);
    const res = await effective('global');
    const row = res.body.data.find(
      (r: { activityType: string }) => r.activityType === 'merge_resolution',
    );
    expect(row.effective).toBeNull();
  });

  it('a dead type has no row in the list', async () => {
    const res = await effective('global');
    const types = res.body.data.map((r: { activityType: string }) => r.activityType);
    for (const dead of ['refutation', 'answer_review_questions', 'design_review_security']) {
      expect(types).not.toContain(dead);
    }
  });

  it('a seeded global row resolves who runs it', async () => {
    const res = await effective('global');
    const row = res.body.data.find(
      (r: { activityType: string }) => r.activityType === 'solution_architect',
    );
    expect(row.effective).toEqual({
      id: expect.any(String),
      agentId: TEST_IDS.nullAgentId,
      from: 'global',
      panelMemberIds: [],
    });
  });

  // A row that explicitly skips (`agentId: null`) is NOT the same as no row
  // at all — losing that distinction would make "Clear this override"
  // permanently disappear for a step an operator skipped (StepEditor keys
  // "can clear" off `effective.from === scope`, which needs `effective`
  // non-null even when nobody runs the step).
  it('an explicit skip still resolves a non-null effective, so it stays clearable', async () => {
    await put({
      activityType: 'developer',
      agentId: null,
      scopeLevel: 'repository',
      scopeId: TEST_IDS.repositoryId,
    });
    const res = await effective('repository', TEST_IDS.repositoryId);
    const row = res.body.data.find((r: { activityType: string }) => r.activityType === 'developer');
    expect(row.effective).toEqual({
      id: expect.any(String),
      agentId: null,
      from: 'repository',
      panelMemberIds: [],
    });
  });

  it('a client-scope override beats global, and the chain says so', async () => {
    await put({
      activityType: 'developer',
      agentId: HUMAN_AGENT_ID,
      scopeLevel: 'client',
      scopeId: TEST_IDS.clientId,
    });
    const res = await effective('client', TEST_IDS.clientId);
    expect(res.status).toBe(200);
    expect(
      res.body.data.find((r: { activityType: string }) => r.activityType === 'developer'),
    ).toMatchObject({
      chain: ['client', 'global'],
      effective: { agentId: HUMAN_AGENT_ID, from: 'client' },
    });
  });

  it('repository scope walks repository → customer → client → global', async () => {
    await put({
      activityType: 'developer',
      agentId: HUMAN_AGENT_ID,
      scopeLevel: 'repository',
      scopeId: TEST_IDS.repositoryId,
    });
    const res = await effective('repository', TEST_IDS.repositoryId);
    expect(
      res.body.data.find((r: { activityType: string }) => r.activityType === 'developer'),
    ).toMatchObject({
      chain: ['repository', 'customer', 'client', 'global'],
      effective: { agentId: HUMAN_AGENT_ID, from: 'repository' },
    });
  });

  it('change_request scope resolves through the CR’s own repository, told level included', async () => {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Effective scope test', requirements: 'x' },
      'tester',
    );
    recordedBranch(cr);
    await put({
      activityType: 'solution_architect',
      agentId: HUMAN_AGENT_ID,
      scopeLevel: 'global',
      scopeId: null,
      assuranceLevel: 3,
    });
    const res = await effective('change_request', cr.id);
    const row = res.body.data.find(
      (r: { activityType: string }) => r.activityType === 'solution_architect',
    );
    expect(row.chain).toEqual(['change_request', 'repository', 'customer', 'client', 'global']);
    // No design triage ran, so no level is told — the every-level (Null) row
    // applies, not the level-3 row just added.
    expect(row.effective.agentId).toBe(TEST_IDS.nullAgentId);
  });

  // five-signal-design-triage Phase 3 put a level-keyed row in the cascade and
  // nothing showed it: the page listed the every-level row and said
  // `headless / dsh` about a step that opens a Claude session whenever the
  // triage escalates. `levels` is what the Activities table draws its extra
  // lines from.
  it('lists the levels whose winner is a different row than the every-level one', async () => {
    await put({
      activityType: 'solution_architect',
      agentId: HUMAN_AGENT_ID,
      scopeLevel: 'global',
      scopeId: null,
      assuranceLevel: 3,
    });
    const res = await effective('global');
    const row = res.body.data.find(
      (r: { activityType: string }) => r.activityType === 'solution_architect',
    );
    // The base line is unchanged — with no level told, the every-level row is
    // what runs.
    expect(row.effective.agentId).toBe(TEST_IDS.nullAgentId);
    expect(row.toldAssuranceLevel).toBeNull();
    expect(row.levels).toEqual([
      {
        level: 3,
        effective: {
          id: expect.any(String),
          agentId: HUMAN_AGENT_ID,
          from: 'global',
          panelMemberIds: [],
        },
      },
    ]);
  });

  it('a step with no level-keyed row anywhere lists no levels, so it stays one line', async () => {
    const res = await effective('global');
    for (const row of res.body.data) {
      expect(row.levels).toEqual([]);
    }
  });

  // The variants go through the SAME `pickAlongChain` the executor resolves
  // through, so scope specificity still beats level keying: a repository that
  // names its own architect runs it at every level, and the table must stop
  // advertising the global escalation.
  it('a more specific every-level override wins at every level, and no level is listed', async () => {
    await put({
      activityType: 'solution_architect',
      agentId: HUMAN_AGENT_ID,
      scopeLevel: 'global',
      scopeId: null,
      assuranceLevel: 3,
    });
    await put({
      activityType: 'solution_architect',
      agentId: TEST_IDS.nullAgentId,
      scopeLevel: 'repository',
      scopeId: TEST_IDS.repositoryId,
    });
    const res = await effective('repository', TEST_IDS.repositoryId);
    const row = res.body.data.find(
      (r: { activityType: string }) => r.activityType === 'solution_architect',
    );
    expect(row.effective.from).toBe('repository');
    expect(row.levels).toEqual([]);
  });

  it('404s on an unknown repository scope', async () => {
    const res = await effective('repository', '00000000-0000-4000-8000-999999999999');
    expect(res.status).toBe(404);
  });

  it('400s when scopeId is missing for a non-global level', async () => {
    const res = await effective('client');
    expect(res.status).toBe(400);
  });

  it('400s when scopeId is given for global', async () => {
    const res = await request(harness.app)
      .get('/api/activity-assignments/effective')
      .query({ scopeLevel: 'global', scopeId: TEST_IDS.clientId })
      .set(auth);
    expect(res.status).toBe(400);
  });
});

describe('GET /api/activity-assignments/resolve — effective field', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('carries the resolved agent/profile alongside the raw assignment', async () => {
    const res = await request(harness.app)
      .get(`/api/activity-assignments/resolve/${TEST_IDS.repositoryId}/solution_architect`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.effective).toEqual({
      id: expect.any(String),
      agentId: TEST_IDS.nullAgentId,
      from: 'global',
      panelMemberIds: [],
    });
  });
});

// Customer scope, as target chat resolves over it: the chain `chainForScope` builds for every level,
// and what a customer's chain never reads. Over the harness's one client, its customer, product,
// project and repository, plus a second customer of the same client added here.
describe('customer scope and chainForScope', () => {
  const ACTIVITY = 'developer';
  // One agent per level, so a winner names where it came from.
  const AGENTS = {
    change_request: '00000000-0000-4000-8000-0000000000e1',
    repository: '00000000-0000-4000-8000-0000000000e2',
    customer: '00000000-0000-4000-8000-0000000000e3',
    global: '00000000-0000-4000-8000-0000000000e5',
  } as const;
  // The second customer of the same client, with its own product, project and repository.
  const OTHER = {
    customerId: '00000000-0000-4000-8000-0000000000f2',
    productId: '00000000-0000-4000-8000-0000000000f3',
    projectId: '00000000-0000-4000-8000-0000000000f4',
    repositoryId: '00000000-0000-4000-8000-0000000000f5',
  };

  let harness: TestHarness;
  let crId: string;

  const put = async (body: {
    scopeLevel: ScopeLevel;
    scopeId: string | null;
    agentId: string | null;
  }): Promise<void> => {
    const res = await request(harness.app)
      .put('/api/activity-assignments')
      .set(auth)
      .send({ activityType: ACTIVITY, ...body });
    expect(res.status).toBe(200);
  };
  const effective = (scopeLevel: ScopeLevel, scopeId?: string) =>
    request(harness.app)
      .get('/api/activity-assignments/effective')
      .query(scopeId === undefined ? { scopeLevel } : { scopeLevel, scopeId })
      .set(auth);
  const effectiveRow = async (scopeLevel: ScopeLevel, scopeId?: string) => {
    const res = await effective(scopeLevel, scopeId);
    expect(res.status).toBe(200);
    const row = (
      res.body.data as {
        activityType: string;
        chain: ScopeLevel[];
        effective: { id: string; agentId: string | null; from: ScopeLevel } | null;
        levels: unknown[];
      }[]
    ).find((r) => r.activityType === ACTIVITY);
    if (row === undefined) throw new Error(`${ACTIVITY} is not a live activity`);
    return row;
  };

  beforeEach(async () => {
    harness = buildTestApp();
    const human = harness.store.agents.get(HUMAN_AGENT_ID);
    if (human === undefined) throw new Error('the harness seeds no human agent');
    for (const [level, id] of Object.entries(AGENTS)) {
      const agent: Agent = { ...human, id, name: `at-${level}` };
      harness.store.agents.set(id, agent);
    }
    const customer = harness.store.customers.get(TEST_IDS.customerId);
    const product = harness.store.products.get(TEST_IDS.productId);
    const project = harness.store.projects.get(TEST_IDS.projectId);
    const repository = harness.store.repositories.get(TEST_IDS.repositoryId);
    if (!customer || !product || !project || !repository) throw new Error('no seeded org tree');
    harness.store.customers.set(OTHER.customerId, {
      ...customer,
      id: OTHER.customerId,
      name: 'Other Customer',
    });
    harness.store.products.set(OTHER.productId, {
      ...product,
      id: OTHER.productId,
      customerId: OTHER.customerId,
    });
    harness.store.projects.set(OTHER.projectId, {
      ...project,
      id: OTHER.projectId,
      productId: OTHER.productId,
    });
    harness.store.repositories.set(OTHER.repositoryId, {
      ...repository,
      id: OTHER.repositoryId,
      projectId: OTHER.projectId,
      name: 'Other Repository',
    });
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Customer scope', requirements: 'x' },
      'tester',
    );
    recordedBranch(cr);
    crId = cr.id;
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('chainForScope: most specific first, always ending in global; null for a scope that does not exist', async () => {
    const G = { scopeLevel: 'global', scopeId: null };
    const CL = { scopeLevel: 'client', scopeId: TEST_IDS.clientId };
    const CU = { scopeLevel: 'customer', scopeId: TEST_IDS.customerId };
    const RE = { scopeLevel: 'repository', scopeId: TEST_IDS.repositoryId };
    expect(await chainForScope('global', null)).toEqual([G]);
    expect(await chainForScope('client', TEST_IDS.clientId)).toEqual([CL, G]);
    expect(await chainForScope('customer', TEST_IDS.customerId)).toEqual([CU, CL, G]);
    expect(await chainForScope('repository', TEST_IDS.repositoryId)).toEqual([RE, CU, CL, G]);
    expect(await chainForScope('change_request', crId)).toEqual([
      { scopeLevel: 'change_request', scopeId: crId },
      RE,
      CU,
      CL,
      G,
    ]);
    expect(await chainForScope('customer', OTHER.customerId)).toEqual([
      { scopeLevel: 'customer', scopeId: OTHER.customerId },
      CL,
      G,
    ]);
    const missing = '00000000-0000-4000-8000-999999999999';
    for (const level of ['client', 'customer', 'repository', 'change_request'] as const) {
      expect(await chainForScope(level, missing)).toBeNull();
      expect(await chainForScope(level, null)).toBeNull();
    }
    expect((await effective('customer', missing)).status).toBe(404);
  });

  it("customer scope reads customer → client → global only: never a repository's, a change request's or another customer's row", async () => {
    await put({ scopeLevel: 'global', scopeId: null, agentId: AGENTS.global });
    await put({ scopeLevel: 'change_request', scopeId: crId, agentId: AGENTS.change_request });
    await put({
      scopeLevel: 'repository',
      scopeId: TEST_IDS.repositoryId,
      agentId: AGENTS.repository,
    });
    await put({ scopeLevel: 'customer', scopeId: OTHER.customerId, agentId: AGENTS.customer });

    const ours = await effectiveRow('customer', TEST_IDS.customerId);
    expect(ours.chain).toEqual(['customer', 'client', 'global']);
    expect(ours.effective).toMatchObject({ agentId: AGENTS.global, from: 'global' });
    expect(ours.levels).toEqual([]);

    // The other customer's row is its own, at its scope and for its repository only.
    expect((await effectiveRow('customer', OTHER.customerId)).effective).toMatchObject({
      agentId: AGENTS.customer,
      from: 'customer',
    });
    expect(
      await getEffectiveAgentResolver().resolve({
        activityType: ACTIVITY,
        repositoryId: OTHER.repositoryId,
      }),
    ).toMatchObject({ resolvedFrom: 'customer', assignment: { agentId: AGENTS.customer } });
    expect(
      await getEffectiveAgentResolver().resolve({
        activityType: ACTIVITY,
        repositoryId: TEST_IDS.repositoryId,
      }),
    ).toMatchObject({ resolvedFrom: 'repository', assignment: { agentId: AGENTS.repository } });
  });
});
