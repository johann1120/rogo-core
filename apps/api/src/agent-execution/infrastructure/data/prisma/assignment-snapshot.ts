// Every configured assignment row and what the L3 family rule reads about it
// (_plans/review-panels.md, 2.7): the rows with their panel members, the agents
// they name, and each row's scope chain — read in a handful of queries, however
// many rows there are, for the `assignments.independence` readiness check.
//
// Configured rows only: global, client, customer, repository. A change
// request's pins are not read — their violation is that run's warning (3.3).

import type { PrismaClient } from '@prisma/client';
import type { ActivityAgent } from '../../../../shared/core/domain/types.js';
import {
  mapActivityAgent,
  mapAgent,
  WITH_PANEL_MEMBERS,
} from '../../../../shared/infrastructure/data/prisma/mappers.js';
import type { AssignmentSnapshot } from '../../../core/assignments/family-rule-check.js';
import type { ScopeRef } from '../../../core/ports/ActivityAssignmentService.port.js';
import { AGENT_ENTRY_SELECT } from './agent-entry-label.js';

const GLOBAL: ScopeRef = { scopeLevel: 'global', scopeId: null };

interface CustomerRef {
  id: string;
  clientId: string;
}

// The scopes the chains are built from, by id.
interface Scopes {
  clients: ReadonlySet<string>;
  customers: ReadonlyMap<string, CustomerRef>;
  // A repository's chain, itself first.
  repositories: ReadonlyMap<string, readonly ScopeRef[]>;
}

function scopeIdsAt(rows: readonly ActivityAgent[], level: ActivityAgent['scopeLevel']): string[] {
  return [
    ...new Set(
      rows.flatMap((r) => (r.scopeLevel === level && r.scopeId !== null ? [r.scopeId] : [])),
    ),
  ];
}

function customerChain(customer: CustomerRef): ScopeRef[] {
  return [
    { scopeLevel: 'customer', scopeId: customer.id },
    { scopeLevel: 'client', scopeId: customer.clientId },
    GLOBAL,
  ];
}

// The chain from a configured scope, most specific first and ending in global
// — the one `chainForScope` walks over the ports — or null when its entity is
// gone, and for a change request, which the snapshot does not read.
function chainFrom(scopes: Scopes, scope: ScopeRef): readonly ScopeRef[] | null {
  if (scope.scopeLevel === 'global') return [GLOBAL];
  const id = scope.scopeId;
  if (id === null) return null;
  switch (scope.scopeLevel) {
    case 'client': {
      return scopes.clients.has(id) ? [scope, GLOBAL] : null;
    }
    case 'customer': {
      const customer = scopes.customers.get(id);
      return customer === undefined ? null : customerChain(customer);
    }
    case 'repository': {
      return scopes.repositories.get(id) ?? null;
    }
    case 'change_request': {
      return null;
    }
  }
}

async function repositoryChains(
  prisma: PrismaClient,
  ids: readonly string[],
): Promise<Map<string, readonly ScopeRef[]>> {
  if (ids.length === 0) return new Map();
  const repos = await prisma.repository.findMany({
    where: { id: { in: [...ids] } },
    select: {
      id: true,
      project: {
        select: { product: { select: { customer: { select: { id: true, clientId: true } } } } },
      },
    },
  });
  return new Map(
    repos.map((repo) => {
      const own: ScopeRef = { scopeLevel: 'repository', scopeId: repo.id };
      return [repo.id, [own, ...customerChain(repo.project.product.customer)]];
    }),
  );
}

export async function assignmentSnapshot(prisma: PrismaClient): Promise<AssignmentSnapshot> {
  const stored = await prisma.activityAgent.findMany({
    where: { scopeLevel: { not: 'change_request' } },
    include: WITH_PANEL_MEMBERS,
  });
  const rows = stored.map((row) => mapActivityAgent(row));

  const repoIds = scopeIdsAt(rows, 'repository');
  const customerIds = scopeIdsAt(rows, 'customer');
  const clientIds = scopeIdsAt(rows, 'client');
  const agentIds = [
    ...new Set(
      rows.flatMap((r) => [...(r.agentId === null ? [] : [r.agentId]), ...r.panelMemberIds]),
    ),
  ];
  const [repositories, customers, clients, agents] = await Promise.all([
    repositoryChains(prisma, repoIds),
    customerIds.length === 0
      ? []
      : prisma.customer.findMany({
          where: { id: { in: customerIds } },
          select: { id: true, clientId: true },
        }),
    clientIds.length === 0
      ? []
      : prisma.client.findMany({ where: { id: { in: clientIds } }, select: { id: true } }),
    agentIds.length === 0
      ? []
      : prisma.agent.findMany({
          where: { id: { in: agentIds } },
          include: { modelEntry: AGENT_ENTRY_SELECT },
        }),
  ]);

  const scopes: Scopes = {
    clients: new Set(clients.map((c) => c.id)),
    customers: new Map(customers.map((c) => [c.id, c])),
    repositories,
  };
  return {
    rows,
    agents: new Map(agents.map((row) => [row.id, mapAgent(row)])),
    chainFor: (scope) => chainFrom(scopes, scope),
  };
}
