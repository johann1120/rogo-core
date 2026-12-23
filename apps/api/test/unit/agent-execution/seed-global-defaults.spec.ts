// The seed's every-level global fill (`prisma/seed-assignments.ts` `ensureGlobalDefaults`, run by
// `prisma/seed.ts` at every container start): a row for every activity the registry still runs,
// and none for a dead type. The old review flow's activities are dead since
// obligation-list-review-and-scoped-revision Phase 5, and migration
// `20261017120000_retire_old_review_flow_activities` deleted their rows — a fill that wrote them
// again would undo it on the next boot.
//
// And the ask setting the subscription switch turns on beside its rows (mvp-rework 09,
// `ensureAskPersonActivities`): the governed repository's `workflow.askPerson.activities` holds
// both design consolidators and developer after every boot, as a union; the cap is never written.

import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';
import {
  type AssignmentDb,
  type AssignmentWrite,
  ensureAskPersonActivities,
  ensureGlobalDefaults,
  ensureStopPoint,
  setRepositoryAssignment,
} from '../../../prisma/seed-assignments.js';
import {
  CATALOG_AGENT_IDS,
  globalDefaultPolicy,
} from '../../../src/agent-execution/core/assignments/global-default-policy.js';
import {
  SUBSCRIPTION_ASK_PERSON_ACTIVITIES,
  subscriptionChainAssignments,
} from '../../../src/agent-execution/core/assignments/subscription-chain-policy.js';
import { activitySeedRows } from '../../../src/change-requests/core/activities/activity-types.js';
import { transactionalEventLog } from '../../_helpers/transactional-event-log.js';

const RETIRED = [
  'design_review_security',
  'design_review_ops',
  'design_review_cost',
  'answer_review_questions',
  'refutation',
];

interface Row {
  id?: string;
  activityType: string;
  agentId: string | null;
  scopeLevel: string;
  scopeId?: string | null;
  repositoryId?: string | null;
  assuranceLevel: number | null;
}

interface MemberRow {
  id: string;
  activityAgentId: string;
  position: number;
  agentId: string;
}

interface Seat {
  position: number;
  agentId: string;
}

// The `activityAgent` and `activityAgentPanelMember` delegates the fill and the repository rows
// use, over in-memory tables. A member's `(activityAgentId, position)` is unique, as the table's
// key is: a second insert of a seat throws, as Postgres would. `writes` counts every write.
function fakeDb(existing: Row[] = []) {
  const rows: Row[] = existing.map((row) => ({ id: randomUUID(), ...row }));
  const members: MemberRow[] = [];
  let writes = 0;
  const insertSeat = (activityAgentId: string, seat: Seat) => {
    if (members.some((m) => m.activityAgentId === activityAgentId && m.position === seat.position))
      throw new Error(`unique (activity_agent_id, position) violated at ${String(seat.position)}`);
    members.push({ id: randomUUID(), activityAgentId, ...seat });
  };
  const membersOf = (activityAgentId: string | undefined) =>
    members
      .filter((m) => m.activityAgentId === activityAgentId)
      .toSorted((a, b) => a.position - b.position);
  const activityAgent = {
    findFirst: ({
      where,
      include,
    }: {
      where: Partial<Row>;
      include?: { panelMembers?: unknown };
    }) => {
      const found = rows.find(
        (r) =>
          r.activityType === where.activityType &&
          r.scopeLevel === where.scopeLevel &&
          (!('scopeId' in where) || (r.scopeId ?? null) === where.scopeId) &&
          r.assuranceLevel === (where.assuranceLevel ?? null),
      );
      if (found === undefined) return Promise.resolve(null);
      return Promise.resolve(
        include?.panelMembers === undefined
          ? { ...found }
          : { ...found, panelMembers: membersOf(found.id).map((m) => ({ agentId: m.agentId })) },
      );
    },
    create: ({
      data,
    }: {
      data: Omit<Row, 'assuranceLevel'> & {
        assuranceLevel?: number;
        panelMembers?: { create: Seat[] };
      };
    }) => {
      writes += 1;
      const { panelMembers, ...fields } = data;
      const row: Row = { id: randomUUID(), ...fields, assuranceLevel: data.assuranceLevel ?? null };
      rows.push(row);
      for (const seat of panelMembers?.create ?? []) insertSeat(row.id ?? '', seat);
      return Promise.resolve(row);
    },
    update: ({
      where,
      data,
    }: {
      where: { id: string };
      data: { agentId?: string | null; panelMembers?: { create: Seat[] } };
    }) => {
      writes += 1;
      const row = rows.find((r) => r.id === where.id);
      if (row === undefined) throw new Error(`no activity_agents row ${where.id}`);
      if (data.agentId !== undefined) row.agentId = data.agentId;
      for (const seat of data.panelMembers?.create ?? []) insertSeat(where.id, seat);
      return Promise.resolve(row);
    },
  };
  const activityAgentPanelMember = {
    deleteMany: ({ where }: { where: { activityAgentId: string } }) => {
      writes += 1;
      const kept = members.filter((m) => m.activityAgentId !== where.activityAgentId);
      const count = members.length - kept.length;
      members.splice(0, members.length, ...kept);
      return Promise.resolve({ count });
    },
  };
  return {
    db: { activityAgent, activityAgentPanelMember } as unknown as AssignmentDb,
    rows,
    members,
    insertSeat,
    membersOf,
    writes: () => writes,
  };
}

describe('the seed’s global fill', () => {
  const policy = globalDefaultPolicy(null);

  it('fills a row for every live activity, and none for a dead type', async () => {
    const { db, rows } = fakeDb();
    const activities = activitySeedRows();
    const { filled, kept } = await ensureGlobalDefaults(db, activities, policy.defaultAgentFor);

    const live = activities.filter((a) => a.live).map((a) => a.activityType);
    expect(rows.map((r) => r.activityType).toSorted((a, b) => a.localeCompare(b))).toEqual(
      live.toSorted((a, b) => a.localeCompare(b)),
    );
    expect(filled).toBe(live.length);
    expect(kept).toBe(0);
    for (const type of RETIRED) {
      expect(
        rows.some((r) => r.activityType === type),
        type,
      ).toBe(false);
    }
  });

  it('the old review flow’s activities are seeded as dead types', () => {
    const rows = activitySeedRows();
    for (const type of RETIRED) {
      expect(rows.find((r) => r.activityType === type)?.live, type).toBe(false);
    }
  });

  it('keeps a row that exists, and fills nothing on a second boot', async () => {
    const { db, rows } = fakeDb();
    const activities = activitySeedRows();
    await ensureGlobalDefaults(db, activities, policy.defaultAgentFor);
    const before = rows.length;
    const second = await ensureGlobalDefaults(db, activities, policy.defaultAgentFor);
    expect(second.filled).toBe(0);
    expect(second.kept).toBe(before);
    expect(rows).toHaveLength(before);
  });
});

// ── The ask setting the subscription switch turns on (mvp-rework 09) ─────────

interface OverrideRow {
  id: string;
  key: string;
  scopeLevel: string;
  scopeId: string | null;
  value: unknown;
  changedBy: string;
}

// The `settingOverride` and `eventLog` delegates the write uses, over in-memory tables.
function fakeSettingsDb(existing: Omit<OverrideRow, 'id' | 'changedBy'>[] = []) {
  const rows: OverrideRow[] = existing.map((r, i) => ({
    ...r,
    id: `row-${String(i)}`,
    changedBy: 'operator',
  }));
  const settingOverride = {
    findFirst: ({ where }: { where: Pick<OverrideRow, 'key' | 'scopeLevel' | 'scopeId'> }) =>
      Promise.resolve(
        rows.find(
          (r) =>
            r.key === where.key && r.scopeLevel === where.scopeLevel && r.scopeId === where.scopeId,
        ) ?? null,
      ),
    create: ({ data }: { data: Omit<OverrideRow, 'id'> }) => {
      rows.push({ ...data, id: `row-${String(rows.length)}` });
      return Promise.resolve(data);
    },
    update: ({ where, data }: { where: { id: string }; data: Partial<OverrideRow> }) => {
      const row = rows.find((r) => r.id === where.id);
      if (row === undefined) throw new Error('no row');
      Object.assign(row, data);
      return Promise.resolve(row);
    },
  };
  const events = transactionalEventLog();
  return {
    db: { settingOverride, ...events } as unknown as Parameters<
      typeof ensureAskPersonActivities
    >[0],
    rows,
    history: events.rows,
  };
}

const REPO = '00000000-0000-4000-8000-0000000000aa';
const ASK_KEY = 'workflow.askPerson.activities';

describe('the ask setting under the subscription switch', () => {
  it('lists both design consolidators and developer on the governed repository, with its history line', async () => {
    const { db, rows, history } = fakeSettingsDb();
    expect(await ensureAskPersonActivities(db, REPO, SUBSCRIPTION_ASK_PERSON_ACTIVITIES)).toBe(
      'created',
    );
    expect(rows).toMatchObject([
      {
        key: ASK_KEY,
        scopeLevel: 'repository',
        scopeId: REPO,
        value: ['solution_architect', 'detailed_design', 'developer'],
        changedBy: 'seed',
      },
    ]);
    expect(history).toMatchObject([
      { eventType: 'setting.set', userId: 'seed', eventData: { key: ASK_KEY, before: null } },
    ]);
    // The cap is the operator's off switch: the seed never writes it.
    expect(rows.some((r) => r.key === 'workflow.askPerson.maxPerStep')).toBe(false);
  });

  it('a second boot writes nothing', async () => {
    const { db, rows, history } = fakeSettingsDb();
    await ensureAskPersonActivities(db, REPO, SUBSCRIPTION_ASK_PERSON_ACTIVITIES);
    expect(await ensureAskPersonActivities(db, REPO, SUBSCRIPTION_ASK_PERSON_ACTIVITIES)).toBe(
      'unchanged',
    );
    expect(rows).toHaveLength(1);
    expect(history).toHaveLength(1);
  });

  it('keeps the types the operator listed, and brings back a design type taken out', async () => {
    const { db, rows } = fakeSettingsDb([
      {
        key: ASK_KEY,
        scopeLevel: 'repository',
        scopeId: REPO,
        value: ['release_planner', 'solution_architect'],
      },
      { key: 'workflow.askPerson.maxPerStep', scopeLevel: 'repository', scopeId: REPO, value: 0 },
    ]);
    expect(await ensureAskPersonActivities(db, REPO, SUBSCRIPTION_ASK_PERSON_ACTIVITIES)).toBe(
      'changed',
    );
    expect(rows.find((r) => r.key === ASK_KEY)?.value).toEqual([
      'release_planner',
      'solution_architect',
      'detailed_design',
      'developer',
    ]);
    // The operator's off switch is left as they set it.
    expect(rows.find((r) => r.key === 'workflow.askPerson.maxPerStep')?.value).toBe(0);
  });

  it('writes on the repository only: another scope’s row is left alone', async () => {
    const { db, rows } = fakeSettingsDb([
      { key: ASK_KEY, scopeLevel: 'global', scopeId: null, value: [] },
    ]);
    await ensureAskPersonActivities(db, REPO, SUBSCRIPTION_ASK_PERSON_ACTIVITIES);
    expect(rows.find((r) => r.scopeLevel === 'global')?.value).toEqual([]);
    expect(rows).toHaveLength(2);
  });
});

// rogo-mvp's stop point (_plans/dispatcher-keeps-work-moving.md 6.1): written once, an operator's
// row never touched.
describe('the stop point on rogo-mvp', () => {
  // The setting's own default (`DISPATCH_STOP_AFTER`): solution_architect.
  it('sets `dispatcher.stopAfter` to its default, solution_architect, at the repository, once', async () => {
    const { db, rows } = fakeSettingsDb();
    expect(await ensureStopPoint(db, REPO)).toBe('created');
    expect(rows).toMatchObject([
      {
        key: 'dispatcher.stopAfter',
        scopeLevel: 'repository',
        scopeId: REPO,
        value: 'solution_architect',
        changedBy: 'seed',
      },
    ]);
    expect(await ensureStopPoint(db, REPO)).toBe('unchanged');
    expect(rows).toHaveLength(1);
  });

  it("keeps an operator's choice, whatever it says", async () => {
    const { db, rows } = fakeSettingsDb([
      { key: 'dispatcher.stopAfter', scopeLevel: 'repository', scopeId: REPO, value: 'none' },
    ]);
    expect(await ensureStopPoint(db, REPO)).toBe('unchanged');
    expect(rows[0]?.value).toBe('none');
  });
});

// ── A repository's rows from the subscription table (review-panels 6.2) ─────
//
// `setRepositoryAssignment` writes the table's agent and ordered panel members, writes nothing on
// a second boot, and sets a row the operator changed — its agent, its members or their order —
// back to the table's. The seed runs at every container start under `set -euo pipefail`, so a
// second write that broke the members' unique keys would stop api and worker. Every row of the
// table is one agent since one reviewer per level (obligation-list-review-and-scoped-revision
// 1.4), apart from the two design rows' panels (mvp-rework 09): a stack seeded with the review
// panels has them unmade on its next boot, and a design lens row it was seeded with is left as it
// is (formerly seed-assignments.prisma.e2e).

function keyOf(row: { activityType: string; assuranceLevel?: number | null }): string {
  return row.assuranceLevel === undefined || row.assuranceLevel === null
    ? row.activityType
    : `${row.activityType}@L${String(row.assuranceLevel)}`;
}

describe('setRepositoryAssignment', () => {
  const REPO = 'repo-seed-assignments';
  const TABLE = subscriptionChainAssignments();
  const everyType = (write: AssignmentWrite): Record<string, AssignmentWrite> =>
    Object.fromEntries(TABLE.map((row) => [keyOf(row), write]));

  async function seedTable(db: AssignmentDb): Promise<Record<string, AssignmentWrite>> {
    const writes: [string, AssignmentWrite][] = [];
    for (const row of TABLE) {
      writes.push([keyOf(row), await setRepositoryAssignment(db, row, REPO)]);
    }
    return Object.fromEntries(writes);
  }

  // The repository's rows by activity type: id, agent and its members in position order.
  function stored(fake: ReturnType<typeof fakeDb>) {
    return new Map(
      fake.rows
        .filter((r) => r.scopeLevel === 'repository' && r.scopeId === REPO)
        .map((r) => [
          keyOf(r),
          {
            id: r.id ?? '',
            agentId: r.agentId,
            members: fake
              .membersOf(r.id)
              .map((m) => ({ id: m.id, agentId: m.agentId, position: m.position })),
          },
        ]),
    );
  }

  function storedOf(rows: ReturnType<typeof stored>, activityType: string) {
    const row = rows.get(activityType);
    if (row === undefined) throw new Error(`no row for ${activityType}`);
    return row;
  }

  it('writes the table — agents and ordered members — and nothing on a second seed', async () => {
    const fake = fakeDb();

    expect(await seedTable(fake.db)).toEqual(everyType('created'));
    const first = stored(fake);
    expect(first.size).toBe(TABLE.length);
    for (const row of TABLE) {
      const got = storedOf(first, keyOf(row));
      expect(got.agentId, row.activityType).toBe(row.agentId);
      expect(
        got.members.map((m) => [m.position, m.agentId]),
        row.activityType,
      ).toEqual(row.members.map((agentId, position) => [position, agentId]));
    }
    const written = fake.writes();

    // The second boot: every row as it was — the same row ids, the same member rows, no write.
    expect(await seedTable(fake.db)).toEqual(everyType('unchanged'));
    expect(stored(fake)).toEqual(first);
    expect(fake.writes()).toBe(written);
  });

  it('sets back a stack seeded with review panels: every panel unmade, the lens rows left alone', async () => {
    const fake = fakeDb();
    await seedTable(fake.db);
    const seeded = stored(fake);
    const {
      claudeChain: OPUS,
      gptChain: SOL,
      sonnetChain: SONNET,
      solLowChain: SOL_LOW,
    } = CATALOG_AGENT_IDS;

    // The rows as the review-panels table seeded them: design_review_l2 a Sonnet + Sol panel
    // under Sonnet, code_review_l3 an Opus + Sol-low panel under Opus.
    const design = storedOf(seeded, 'design_review_l2');
    const designRow = fake.rows.find((r) => r.id === design.id);
    if (designRow === undefined) throw new Error('no design row');
    designRow.agentId = SONNET;
    fake.insertSeat(design.id, { position: 0, agentId: SONNET });
    fake.insertSeat(design.id, { position: 1, agentId: SOL });
    const code = storedOf(seeded, 'code_review_l3');
    fake.insertSeat(code.id, { position: 0, agentId: OPUS });
    fake.insertSeat(code.id, { position: 1, agentId: SOL_LOW });
    // cr_reviewer, one agent, made a panel on the Activities page.
    const cr = storedOf(seeded, 'cr_reviewer');
    fake.insertSeat(cr.id, { position: 0, agentId: OPUS });
    fake.insertSeat(cr.id, { position: 1, agentId: SOL_LOW });
    // A design lens row the old table seeded.
    const lensId = randomUUID();
    fake.rows.push({
      id: lensId,
      activityType: 'design_review_security',
      agentId: SOL_LOW,
      scopeLevel: 'repository',
      scopeId: REPO,
      repositoryId: REPO,
      assuranceLevel: null,
    });

    expect(await seedTable(fake.db)).toEqual({
      ...everyType('unchanged'),
      design_review_l2: 'changed',
      code_review_l3: 'changed',
      cr_reviewer: 'changed',
    });
    const after = stored(fake);
    for (const row of TABLE) {
      const got = storedOf(after, keyOf(row));
      // The same row, set back in place: one agent, or the table's own panel in seat order.
      expect(got.id, row.activityType).toBe(storedOf(seeded, keyOf(row)).id);
      expect(got.agentId, row.activityType).toBe(row.agentId);
      expect(
        got.members.map((m) => m.agentId),
        row.activityType,
      ).toEqual(row.members);
    }
    // The lens row stays as it was: no longer the table's, and nothing reads it.
    expect(storedOf(after, 'design_review_security')).toMatchObject({
      id: lensId,
      agentId: SOL_LOW,
      members: [],
    });
    // And the boot after that writes nothing again.
    const written = fake.writes();
    expect(await seedTable(fake.db)).toEqual(everyType('unchanged'));
    expect(fake.writes()).toBe(written);
  });

  it('sets back a row whose agent the operator changed', async () => {
    const fake = fakeDb();
    await seedTable(fake.db);
    const seeded = stored(fake);

    // plan_review_l2's agent changed on the Activities page.
    const plan = storedOf(seeded, 'plan_review_l2');
    const planRow = fake.rows.find((r) => r.id === plan.id);
    if (planRow === undefined) throw new Error('no plan row');
    planRow.agentId = CATALOG_AGENT_IDS.claudeChain;

    expect(await seedTable(fake.db)).toEqual({
      ...everyType('unchanged'),
      plan_review_l2: 'changed',
    });
    expect(storedOf(stored(fake), 'plan_review_l2')).toMatchObject({
      id: plan.id,
      agentId: plan.agentId,
      members: [],
    });
  });
});
