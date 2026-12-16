// A review panel as data (_plans/review-panels.md, Phase 2: 2.2, 2.6), over the integration
// harness's in-memory store. A panel hangs off an `activity_agents` row: its members, in order,
// on `panelMemberIds`, and the row's `agentId` its consolidator. Pinned here:
//
//   - the effective projection (`GET /api/activity-assignments/effective`, `/resolve`) and the
//     effective resolver carry a row's members, in order, through an inherited row and a
//     level-keyed one, and `[]` for a single agent and for a row nobody runs;
//   - the cascade is unchanged: a change-request single row beats a global panel row;
//   - switching a row back to a single agent, or clearing a panel override, reads `[]`;
//   - an agent that sits only on a panel is in use: deleting it is a 409; a row it is on twice
//     (consolidator and member) counts once.
//
// These specs are about the READ side, so they seat members straight into the fake store, as the
// Prisma twin seats them straight into the table. The PUT takes members too (2.4,
// `panelMemberIds`): writing them through it, with its refusals, is `panel-save.int.spec.ts`.

import {
  activityAgentSchema,
  effectiveAssignmentRowSchema,
  resolvedAssignmentSchema,
} from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getEffectiveAgentResolver } from '../../src/agent-execution/core/ports/EffectiveAgentResolver.port.js';
import { getPriorOutputReader } from '../../src/change-requests/core/ports/PriorOutputReader.port.js';
import type { Agent, ScopeLevel } from '../../src/shared/core/domain/types.js';
import type { FakePriorOutputReader } from '../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import {
  buildTestApp,
  recordedBranch,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const auth = { 'x-test-user': 'tester' };
const ACTIVITY = 'design_review_l2';

// The seeded `human` agent, cloned under these ids so each one is distinguishable.
const AGENTS = {
  consolidator: '00000000-0000-4000-8000-0000000000d0',
  m1: '00000000-0000-4000-8000-0000000000d1',
  m2: '00000000-0000-4000-8000-0000000000d2',
  m3: '00000000-0000-4000-8000-0000000000d3',
  single: '00000000-0000-4000-8000-0000000000d4',
} as const;

function seedAgents(h: TestHarness): void {
  const human = h.store.agents.get('00000000-0000-4000-8000-000000000031');
  if (human === undefined) throw new Error('the harness seeds no human agent');
  for (const [key, id] of Object.entries(AGENTS)) {
    const agent: Agent = { ...human, id, name: `panel-${key}` };
    h.store.agents.set(id, agent);
  }
}

describe('a review panel as data', () => {
  let harness: TestHarness;
  let crId: string;

  const put = async (body: {
    scopeLevel: ScopeLevel;
    scopeId: string | null;
    agentId: string | null;
    assuranceLevel?: 1 | 2 | 3;
  }): Promise<string> => {
    const res = await request(harness.app)
      .put('/api/activity-assignments')
      .set(auth)
      .send({ activityType: ACTIVITY, ...body });
    expect(res.status).toBe(200);
    return res.body.data.id as string;
  };
  // Seats members directly, past the PUT's panel rules (2.4 writes the same through the route).
  const seat = (rowId: string, memberIds: readonly string[]): void => {
    const row = harness.store.activityAgents.get(rowId);
    if (row === undefined) throw new Error(`no assignment ${rowId}`);
    harness.store.activityAgents.set(rowId, { ...row, panelMemberIds: [...memberIds] });
  };
  const globalRowId = (): string => {
    const row = [...harness.store.activityAgents.values()].find(
      (r) => r.activityType === ACTIVITY && r.scopeLevel === 'global' && r.assuranceLevel === null,
    );
    if (row === undefined) throw new Error(`the harness seeds no global ${ACTIVITY} row`);
    return row.id;
  };
  const effectiveRow = async (scopeLevel: ScopeLevel, scopeId?: string) => {
    const res = await request(harness.app)
      .get('/api/activity-assignments/effective')
      .query({ scopeLevel, ...(scopeId !== undefined && { scopeId }) })
      .set(auth);
    expect(res.status).toBe(200);
    const row = (res.body.data as { activityType: string }[]).find(
      (r) => r.activityType === ACTIVITY,
    );
    if (row === undefined) throw new Error(`${ACTIVITY} is not a live activity`);
    // The wire schema the web parses: members are a required, ordered array.
    return effectiveAssignmentRowSchema.parse(row);
  };

  beforeEach(async () => {
    harness = buildTestApp();
    seedAgents(harness);
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Panel data', requirements: 'x' },
      'tester',
    );
    recordedBranch(cr);
    crId = cr.id;
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('a single-agent row carries no members, on every read', async () => {
    const id = await put({
      scopeLevel: 'repository',
      scopeId: TEST_IDS.repositoryId,
      agentId: AGENTS.single,
    });

    const listed = await request(harness.app)
      .get(`/api/activity-assignments/by-repository/${TEST_IDS.repositoryId}`)
      .set(auth);
    const row = (listed.body.data as { id: string }[]).find((r) => r.id === id);
    expect(activityAgentSchema.parse(row).panelMemberIds).toEqual([]);
    expect((await effectiveRow('repository', TEST_IDS.repositoryId)).effective).toEqual({
      id,
      agentId: AGENTS.single,
      from: 'repository',
      panelMemberIds: [],
    });
  });

  it('an inherited global panel reaches every scope below it, members in order', async () => {
    const id = globalRowId();
    await put({ scopeLevel: 'global', scopeId: null, agentId: AGENTS.consolidator });
    seat(id, [AGENTS.m2, AGENTS.m1, AGENTS.m3]);

    const panel = {
      id,
      agentId: AGENTS.consolidator,
      from: 'global',
      panelMemberIds: [AGENTS.m2, AGENTS.m1, AGENTS.m3],
    };
    for (const [level, scopeId] of [
      ['global', undefined],
      ['client', TEST_IDS.clientId],
      ['customer', TEST_IDS.customerId],
      ['repository', TEST_IDS.repositoryId],
      ['change_request', crId],
    ] as const) {
      expect((await effectiveRow(level, scopeId)).effective, level).toEqual(panel);
    }

    // What a step runs: the resolver hands back the row, members and all.
    const resolved = await getEffectiveAgentResolver().resolve({
      activityType: ACTIVITY,
      repositoryId: TEST_IDS.repositoryId,
      changeRequestId: crId,
    });
    expect(resolved?.resolvedFrom).toBe('global');
    expect(resolved?.assignment.agentId).toBe(AGENTS.consolidator);
    expect(resolved?.assignment.panelMemberIds).toEqual([AGENTS.m2, AGENTS.m1, AGENTS.m3]);

    // The single-type `/resolve` route serves both the row and its projection.
    const res = await request(harness.app)
      .get(`/api/activity-assignments/resolve/${TEST_IDS.repositoryId}/${ACTIVITY}`)
      .query({ changeRequestId: crId })
      .set(auth);
    expect(res.status).toBe(200);
    const wire = resolvedAssignmentSchema.parse(res.body.data);
    expect(wire.assignment.panelMemberIds).toEqual([AGENTS.m2, AGENTS.m1, AGENTS.m3]);
    expect(wire.effective).toEqual(panel);
  });

  it('a level-keyed panel applies at its level only, and shows as that level’s line', async () => {
    const id = await put({
      scopeLevel: 'customer',
      scopeId: TEST_IDS.customerId,
      agentId: AGENTS.consolidator,
      assuranceLevel: 2,
    });
    seat(id, [AGENTS.m1, AGENTS.m2]);

    // No level told above a change request: the every-level (global, single) row is the base
    // line, and the panel is level 2's line.
    const repo = await effectiveRow('repository', TEST_IDS.repositoryId);
    expect(repo.effective).toMatchObject({ from: 'global', panelMemberIds: [] });
    expect(repo.levels).toEqual([
      {
        level: 2,
        effective: {
          id,
          agentId: AGENTS.consolidator,
          from: 'customer',
          panelMemberIds: [AGENTS.m1, AGENTS.m2],
        },
      },
    ]);

    // The resolver: the panel at level 2, the single row at the other levels.
    const at = (assuranceLevel: 1 | 2 | 3) =>
      getEffectiveAgentResolver().resolve({
        activityType: ACTIVITY,
        repositoryId: TEST_IDS.repositoryId,
        assuranceLevel,
      });
    expect((await at(2))?.assignment.panelMemberIds).toEqual([AGENTS.m1, AGENTS.m2]);
    expect((await at(1))?.assignment.panelMemberIds).toEqual([]);
    expect((await at(3))?.assignment.panelMemberIds).toEqual([]);

    // A change request whose triage told level 2: one answer, and it is the panel.
    (getPriorOutputReader() as FakePriorOutputReader).set(crId, 'design_triage', {
      assuranceLevel: 2,
    });
    const told = await effectiveRow('change_request', crId);
    expect(told.toldAssuranceLevel).toBe(2);
    expect(told.levels).toEqual([]);
    expect(told.effective).toEqual({
      id,
      agentId: AGENTS.consolidator,
      from: 'customer',
      panelMemberIds: [AGENTS.m1, AGENTS.m2],
    });
  });

  it('a change-request single row beats a global panel, as it beats a global single row', async () => {
    const id = globalRowId();
    await put({ scopeLevel: 'global', scopeId: null, agentId: AGENTS.consolidator });
    seat(id, [AGENTS.m1, AGENTS.m2]);
    const pin = await put({ scopeLevel: 'change_request', scopeId: crId, agentId: AGENTS.single });

    expect((await effectiveRow('change_request', crId)).effective).toEqual({
      id: pin,
      agentId: AGENTS.single,
      from: 'change_request',
      panelMemberIds: [],
    });
    const resolved = await getEffectiveAgentResolver().resolve({
      activityType: ACTIVITY,
      repositoryId: TEST_IDS.repositoryId,
      changeRequestId: crId,
    });
    expect(resolved?.resolvedFrom).toBe('change_request');
    expect(resolved?.assignment.panelMemberIds).toEqual([]);
    // The repository above it still inherits the panel.
    expect(
      (await effectiveRow('repository', TEST_IDS.repositoryId)).effective?.panelMemberIds,
    ).toEqual([AGENTS.m1, AGENTS.m2]);
  });

  it('a row switched back to a single agent reads no members', async () => {
    const id = await put({
      scopeLevel: 'repository',
      scopeId: TEST_IDS.repositoryId,
      agentId: AGENTS.consolidator,
    });
    seat(id, [AGENTS.m1, AGENTS.m2]);
    expect(
      (await effectiveRow('repository', TEST_IDS.repositoryId)).effective?.panelMemberIds,
    ).toEqual([AGENTS.m1, AGENTS.m2]);

    seat(id, []);
    expect((await effectiveRow('repository', TEST_IDS.repositoryId)).effective).toEqual({
      id,
      agentId: AGENTS.consolidator,
      from: 'repository',
      panelMemberIds: [],
    });
  });

  it('clearing a panel override falls back to the inherited single row', async () => {
    const id = await put({
      scopeLevel: 'repository',
      scopeId: TEST_IDS.repositoryId,
      agentId: AGENTS.consolidator,
    });
    seat(id, [AGENTS.m1, AGENTS.m2]);

    const res = await request(harness.app).delete(`/api/activity-assignments/${id}`).set(auth);
    expect(res.status).toBe(204);
    expect((await effectiveRow('repository', TEST_IDS.repositoryId)).effective).toEqual({
      id: globalRowId(),
      agentId: TEST_IDS.nullAgentId,
      from: 'global',
      panelMemberIds: [],
    });
  });

  it('a panel whose consolidator is gone reads as nobody, with no members', async () => {
    const id = await put({
      scopeLevel: 'repository',
      scopeId: TEST_IDS.repositoryId,
      agentId: AGENTS.consolidator,
    });
    seat(id, [AGENTS.m1, AGENTS.m2]);
    harness.store.agents.delete(AGENTS.consolidator);

    expect((await effectiveRow('repository', TEST_IDS.repositoryId)).effective).toEqual({
      id,
      agentId: null,
      from: 'repository',
      panelMemberIds: [],
    });
  });

  // 2.6: a seat on a panel is a use, so the agents route's delete guard holds for it.
  it('refuses to delete an agent that sits only on a panel', async () => {
    const id = await put({
      scopeLevel: 'repository',
      scopeId: TEST_IDS.repositoryId,
      agentId: AGENTS.consolidator,
    });
    seat(id, [AGENTS.m1, AGENTS.m2]);
    expect([...harness.store.activityAgents.values()].some((r) => r.agentId === AGENTS.m1)).toBe(
      false,
    );

    const res = await request(harness.app).delete(`/api/agents/${AGENTS.m1}`).set(auth);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
    expect(res.body.error.message).toContain('assigned to 1 activity');
    expect(harness.store.agents.has(AGENTS.m1)).toBe(true);

    // Off the panel, nothing points at it, and it goes.
    seat(id, [AGENTS.m2, AGENTS.m3]);
    const after = await request(harness.app).delete(`/api/agents/${AGENTS.m1}`).set(auth);
    expect(after.status).toBe(204);
    expect(harness.store.agents.has(AGENTS.m1)).toBe(false);
  });

  // A consolidator that also sits on its own panel (every default tuple) is on ONE row.
  it('counts a row once when its consolidator also sits on its panel', async () => {
    const id = await put({
      scopeLevel: 'repository',
      scopeId: TEST_IDS.repositoryId,
      agentId: AGENTS.consolidator,
    });
    seat(id, [AGENTS.consolidator, AGENTS.m1]);

    const res = await request(harness.app).delete(`/api/agents/${AGENTS.consolidator}`).set(auth);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain('assigned to 1 activity)');
  });
});
