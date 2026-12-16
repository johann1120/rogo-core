// The Prisma side of a review panel as data (_plans/review-panels.md, Phase 2: 2.2, 2.6), over
// stub clients: every `activity_agents` read includes the row's members in position order, the
// mapper hands them over in that order, a panel seat counts as a use of its agent, and the
// subscriptions a member runs on are in use. The fakes' twin is
// `test/integration/panel-members.int.spec.ts` and `system-status.int.spec.ts`.

import type { PrismaClient } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { PrismaActivityAssignmentService } from '../../../src/agent-execution/infrastructure/data/prisma/PrismaActivityAssignmentService.js';
import { PrismaAgentService } from '../../../src/agent-execution/infrastructure/data/prisma/PrismaAgentService.js';
import { PrismaEffectiveAgentResolver } from '../../../src/agent-execution/infrastructure/data/prisma/PrismaEffectiveAgentResolver.js';
import { subscriptionHarnessesInUse } from '../../../src/models/infrastructure/data/prisma/subscription-use.js';
import { PrismaGlobalAssignmentsCheck } from '../../../src/platform/infrastructure/data/prisma/PrismaGlobalAssignmentsCheck.js';
import {
  mapActivityAgent,
  WITH_PANEL_MEMBERS,
} from '../../../src/shared/infrastructure/data/prisma/mappers.js';

const NOW = new Date('2026-10-10T00:00:00.000Z');

function row(overrides: {
  id?: string;
  activityType?: string;
  agentId?: string | null;
  scopeLevel?: string;
  scopeId?: string | null;
  panelMembers?: { agentId: string; position: number }[];
}) {
  const scopeLevel = overrides.scopeLevel ?? 'global';
  return {
    id: overrides.id ?? 'row-1',
    activityType: overrides.activityType ?? 'design_review_l2',
    agentId: overrides.agentId === undefined ? 'consolidator' : overrides.agentId,
    scopeLevel,
    scopeId: overrides.scopeId ?? null,
    assuranceLevel: null,
    source: 'operator',
    clientId: null,
    customerId: null,
    repositoryId: scopeLevel === 'repository' ? (overrides.scopeId ?? null) : null,
    changeRequestId: null,
    createdAt: NOW,
    updatedAt: NOW,
    panelMembers: overrides.panelMembers ?? [],
  };
}

// The members out of position order, as a read without its `orderBy` could hand them back.
const SHUFFLED = [
  { agentId: 'm3', position: 2 },
  { agentId: 'm1', position: 0 },
  { agentId: 'm2', position: 1 },
];

describe('mapActivityAgent', () => {
  it('hands over the members in position order', () => {
    expect(mapActivityAgent(row({ panelMembers: SHUFFLED })).panelMemberIds).toEqual([
      'm1',
      'm2',
      'm3',
    ]);
  });

  it('a row with no members is a single agent', () => {
    const mapped = mapActivityAgent(row({}));
    expect(mapped.panelMemberIds).toEqual([]);
    expect(mapped.agentId).toBe('consolidator');
  });
});

// Each read site, with the arguments it queried with.
function recordingPrisma(rows: ReturnType<typeof row>[]) {
  const calls: { op: string; args: Record<string, unknown> }[] = [];
  const record =
    (op: string, answer: unknown) =>
    (args: Record<string, unknown>): Promise<unknown> => {
      calls.push({ op, args });
      return Promise.resolve(answer);
    };
  const prisma = {
    activityAgent: {
      findMany: record('findMany', rows),
      findFirst: record('findFirst', null),
      create: record('create', rows[0]),
      update: record('update', rows[0]),
      findUniqueOrThrow: record('findUniqueOrThrow', rows[0]),
    },
    // 2.4: an upsert writes the row and its members in one transaction.
    activityAgentPanelMember: {
      deleteMany: record('members.deleteMany', { count: 0 }),
      createMany: record('members.createMany', { count: 0 }),
    },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
    repository: {
      findUnique: () =>
        Promise.resolve({
          id: 'repo-1',
          project: { id: 'p', product: { id: 'pr', customer: { id: 'cu', clientId: 'cl' } } },
        }),
    },
  } as unknown as PrismaClient;
  return { prisma, calls };
}

describe('every activity_agents read includes the members, in position order', () => {
  const panel = row({ panelMembers: SHUFFLED });

  it('the effective resolver', async () => {
    const { prisma, calls } = recordingPrisma([panel]);
    const resolved = await new PrismaEffectiveAgentResolver(prisma).resolve({
      activityType: 'design_review_l2',
      repositoryId: 'repo-1',
    });
    expect(calls.map((c) => c.args['include'])).toEqual([WITH_PANEL_MEMBERS]);
    expect(resolved?.assignment.panelMemberIds).toEqual(['m1', 'm2', 'm3']);
  });

  it('the assignment service: both lists and both writes', async () => {
    const { prisma, calls } = recordingPrisma([panel]);
    const service = new PrismaActivityAssignmentService(prisma);
    const listed = await service.listForRepository('repo-1');
    const byRefs = await service.listByScopeRefs([{ scopeLevel: 'global', scopeId: null }]);
    const created = await service.upsert({
      activityType: 'design_review_l2',
      agentId: 'consolidator',
      scopeLevel: 'global',
      scopeId: null,
    });
    // The write selects ids only; the row is read back, members included,
    // once its members are written (2.4).
    expect(calls.map((c) => [c.op, c.args['include']])).toEqual([
      ['findMany', WITH_PANEL_MEMBERS],
      ['findMany', WITH_PANEL_MEMBERS],
      ['findFirst', undefined],
      ['create', undefined],
      ['members.deleteMany', undefined],
      ['findUniqueOrThrow', WITH_PANEL_MEMBERS],
    ]);
    for (const read of [listed[0], byRefs[0], created]) {
      expect(read?.panelMemberIds).toEqual(['m1', 'm2', 'm3']);
    }
  });

  it('the assignment service: an update of an existing row', async () => {
    const { prisma, calls } = recordingPrisma([panel]);
    (prisma.activityAgent as unknown as { findFirst: () => Promise<unknown> }).findFirst = () =>
      Promise.resolve(panel);
    const updated = await new PrismaActivityAssignmentService(prisma).upsert({
      activityType: 'design_review_l2',
      agentId: 'consolidator',
      scopeLevel: 'global',
      scopeId: null,
    });
    expect(calls.map((c) => [c.op, c.args['include']])).toEqual([
      ['update', undefined],
      ['members.deleteMany', undefined],
      ['findUniqueOrThrow', WITH_PANEL_MEMBERS],
    ]);
    expect(updated.panelMemberIds).toEqual(['m1', 'm2', 'm3']);
  });

  it('the global-assignments readiness check', async () => {
    const { prisma, calls } = recordingPrisma([panel]);
    await new PrismaGlobalAssignmentsCheck(prisma).run();
    expect(calls.map((c) => c.args['include'])).toEqual([WITH_PANEL_MEMBERS]);
  });
});

// The three counts `countUsage` reads, each answering its number; the `activity_agents` count
// records what it was asked.
function counting(counts: { rows: number; records: number; sessions: number }) {
  const rowWheres: unknown[] = [];
  const prisma = {
    activityAgent: {
      count: (args: { where: unknown }) => {
        rowWheres.push(args.where);
        return Promise.resolve(counts.rows);
      },
    },
    activityRecord: { count: () => Promise.resolve(counts.records) },
    agentSession: { count: () => Promise.resolve(counts.sessions) },
  } as unknown as PrismaClient;
  return { prisma, rowWheres };
}

describe('a panel seat is a use of its agent (2.6)', () => {
  it('counts the rows the agent is on — naming it or seating it — in one count, each row once', async () => {
    const { prisma, rowWheres } = counting({ rows: 2, records: 4, sessions: 5 });
    expect(await new PrismaAgentService(prisma).countUsage('m1')).toEqual({
      assignments: 2,
      activityRecords: 4,
      sessions: 5,
    });
    // One count over the rows, never rows + seats: a consolidator that also sits on its own
    // panel is one row.
    expect(rowWheres).toEqual([
      { OR: [{ agentId: 'm1' }, { panelMembers: { some: { agentId: 'm1' } } }] },
    ]);
  });

  it('the subscriptions in use include the agents that sit only on a panel', async () => {
    const queries: unknown[] = [];
    const prisma = {
      agent: {
        findMany: (args: unknown) => {
          queries.push(args);
          return Promise.resolve([{ harness: 'codex', subscriptionFallbacks: [] }]);
        },
      },
    } as unknown as PrismaClient;
    expect([...(await subscriptionHarnessesInUse(prisma))]).toEqual(['codex']);
    expect(queries).toEqual([
      {
        where: { OR: [{ activityAgents: { some: {} } }, { panelMemberships: { some: {} } }] },
        select: { harness: true, subscriptionFallbacks: true },
      },
    ]);
  });
});
