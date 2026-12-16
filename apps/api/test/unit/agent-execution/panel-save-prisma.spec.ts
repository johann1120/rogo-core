// The Prisma side of reading every row for system status (_plans/review-panels.md, 2.7), over a
// stub client: `assignmentSnapshot` reads every configured row (no change-request pins), its
// agents and each scope's chain in a few queries.
//
// Saving a panel — the row and its members in one transaction — is proven on Postgres by
// `test/e2e/agent-execution/panel-save.prisma.e2e.spec.ts`.

import type { PrismaClient } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { assignmentSnapshot } from '../../../src/agent-execution/infrastructure/data/prisma/assignment-snapshot.js';

const NOW = new Date('2026-10-10T00:00:00.000Z');

function storedRow(overrides: {
  id: string;
  activityType?: string;
  agentId?: string | null;
  scopeLevel: string;
  scopeId: string | null;
  assuranceLevel?: number | null;
  panelMembers?: { agentId: string; position: number }[];
}) {
  return {
    activityType: 'code_review_l3',
    agentId: 'agent-1',
    assuranceLevel: null,
    source: 'operator',
    clientId: null,
    customerId: null,
    repositoryId: null,
    changeRequestId: null,
    createdAt: NOW,
    updatedAt: NOW,
    panelMembers: [],
    ...overrides,
  };
}

// A stored agent row, as `mapAgent` reads it.
function storedAgent(id: string, family: string) {
  return {
    id,
    description: null,
    type: 'model',
    family,
    harness: 'claude_code',
    model: id,
    mode: 'headless',
    effort: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: null,
    contextWindow: null,
    modelEntryId: null,
    fallbackEntryIds: [],
    subscriptionFallbacks: [],
    modelEntry: null,
    configuration: {},
    isActive: true,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

// Every query `assignmentSnapshot` makes, answered from these tables; the row read honours its
// `scopeLevel: { not }`, as Postgres would.
function snapshotPrisma(rows: ReturnType<typeof storedRow>[]) {
  const queries: string[] = [];
  const rowWheres: unknown[] = [];
  const answer =
    <T extends { id: string }>(name: string, all: readonly T[]) =>
    (args: { where?: { id?: { in: string[] } } }): Promise<T[]> => {
      queries.push(name);
      const ids = args.where?.id?.in;
      return Promise.resolve(ids === undefined ? [...all] : all.filter((r) => ids.includes(r.id)));
    };
  const prisma = {
    activityAgent: {
      findMany: (args: { where?: { scopeLevel?: { not?: string } } }) => {
        queries.push('activityAgent');
        rowWheres.push(args.where);
        const not = args.where?.scopeLevel?.not;
        return Promise.resolve(rows.filter((r) => r.scopeLevel !== not));
      },
    },
    repository: {
      findMany: answer('repository', [
        {
          id: 'repo-1',
          project: { product: { customer: { id: 'cust-1', clientId: 'client-1' } } },
        },
      ]),
    },
    customer: { findMany: answer('customer', [{ id: 'cust-1', clientId: 'client-1' }]) },
    client: { findMany: answer('client', [{ id: 'client-1' }]) },
    agent: {
      findMany: answer('agent', [
        storedAgent('agent-1', 'anthropic'),
        storedAgent('agent-2', 'openai'),
        storedAgent('m1', 'openai'),
      ]),
    },
  } as unknown as PrismaClient;
  return { prisma, queries, rowWheres };
}

describe('assignmentSnapshot — every configured row and what the family rule reads about it (2.7)', () => {
  it('reads rows, members, agents and every scope’s chain in a few queries', async () => {
    const { prisma, queries } = snapshotPrisma([
      storedRow({ id: 'g', scopeLevel: 'global', scopeId: null }),
      storedRow({ id: 'cl', scopeLevel: 'client', scopeId: 'client-1', agentId: 'agent-2' }),
      storedRow({ id: 'cu', scopeLevel: 'customer', scopeId: 'cust-1' }),
      storedRow({
        id: 'r',
        scopeLevel: 'repository',
        scopeId: 'repo-1',
        panelMembers: [
          { agentId: 'm1', position: 1 },
          { agentId: 'agent-2', position: 0 },
        ],
      }),
    ]);

    const snapshot = await assignmentSnapshot(prisma);

    expect(snapshot.rows.map((r) => r.id)).toEqual(['g', 'cl', 'cu', 'r']);
    expect(snapshot.rows.find((r) => r.id === 'r')?.panelMemberIds).toEqual(['agent-2', 'm1']);
    expect([...snapshot.agents.keys()].toSorted((a, b) => a.localeCompare(b))).toEqual([
      'agent-1',
      'agent-2',
      'm1',
    ]);
    expect(snapshot.agents.get('m1')?.family).toBe('openai');
    expect(queries.toSorted((a, b) => a.localeCompare(b))).toEqual([
      'activityAgent',
      'agent',
      'client',
      'customer',
      'repository',
    ]);

    const global = { scopeLevel: 'global', scopeId: null } as const;
    const client = { scopeLevel: 'client', scopeId: 'client-1' } as const;
    const customer = { scopeLevel: 'customer', scopeId: 'cust-1' } as const;
    const repository = { scopeLevel: 'repository', scopeId: 'repo-1' } as const;
    expect(snapshot.chainFor(global)).toEqual([global]);
    expect(snapshot.chainFor(client)).toEqual([client, global]);
    expect(snapshot.chainFor(customer)).toEqual([customer, client, global]);
    expect(snapshot.chainFor(repository)).toEqual([repository, customer, client, global]);
    // A scope whose entity is gone has no chain.
    expect(snapshot.chainFor({ scopeLevel: 'repository', scopeId: 'repo-gone' })).toBeNull();
  });

  it('reads no change-request pins: they are not configuration', async () => {
    const { prisma, queries, rowWheres } = snapshotPrisma([
      storedRow({ id: 'r', scopeLevel: 'repository', scopeId: 'repo-1', agentId: null }),
      storedRow({ id: 'pin', scopeLevel: 'change_request', scopeId: 'cr-1' }),
    ]);
    const snapshot = await assignmentSnapshot(prisma);
    expect(rowWheres).toEqual([{ scopeLevel: { not: 'change_request' } }]);
    expect(snapshot.rows.map((r) => r.id)).toEqual(['r']);
    expect(queries).not.toContain('changeRequest');
    expect(snapshot.chainFor({ scopeLevel: 'change_request', scopeId: 'cr-1' })).toBeNull();
  });

  it('asks for nothing it does not need', async () => {
    const { prisma, queries } = snapshotPrisma([
      storedRow({ id: 'g', scopeLevel: 'global', scopeId: null, agentId: null }),
    ]);
    const snapshot = await assignmentSnapshot(prisma);
    expect(queries).toEqual(['activityAgent']);
    expect(snapshot.agents.size).toBe(0);
  });
});
