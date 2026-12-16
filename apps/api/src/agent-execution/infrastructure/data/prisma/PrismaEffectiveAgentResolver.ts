import type { PrismaClient } from '@prisma/client';
import type { ResolveAgentInput } from '../../../../change-requests/core/domain/inputs.js';
import type { ResolvedAssignment, ScopeLevel } from '../../../../shared/core/domain/types.js';
import {
  mapActivityAgent,
  WITH_PANEL_MEMBERS,
} from '../../../../shared/infrastructure/data/prisma/mappers.js';
import { pickAtLevel } from '../../../core/assignments/pick-at-level.js';
import type { IEffectiveAgentResolver } from '../../../core/ports/EffectiveAgentResolver.port.js';

// Walks change_request → repository → customer → client → global in a single
// query, then picks the most-specific match in code. The repository chain is
// resolved once up-front to feed scopeId filters.
export class PrismaEffectiveAgentResolver implements IEffectiveAgentResolver {
  constructor(private readonly prisma: PrismaClient) {}

  async resolve(input: ResolveAgentInput): Promise<ResolvedAssignment | null> {
    const repo = await this.prisma.repository.findUnique({
      where: { id: input.repositoryId },
      select: {
        id: true,
        project: {
          select: {
            product: {
              select: { customer: { select: { id: true, clientId: true } } },
            },
          },
        },
      },
    });
    if (!repo) throw new Error(`Repository ${input.repositoryId} not found`);
    const customerId = repo.project.product.customer.id;
    const clientId = repo.project.product.customer.clientId;

    const orClauses: {
      scopeLevel: ScopeLevel;
      scopeId: string | null;
    }[] = [
      ...(input.changeRequestId === undefined
        ? []
        : [{ scopeLevel: 'change_request' as const, scopeId: input.changeRequestId }]),
      { scopeLevel: 'repository' as const, scopeId: input.repositoryId },
      { scopeLevel: 'customer' as const, scopeId: customerId },
      { scopeLevel: 'client' as const, scopeId: clientId },
      { scopeLevel: 'global' as const, scopeId: null },
    ];

    const rows = await this.prisma.activityAgent.findMany({
      where: {
        activityType: input.activityType,
        OR: orClauses,
      },
      include: WITH_PANEL_MEMBERS,
    });

    // Pick the most-specific match per the precedence order; within a level,
    // `pickAtLevel` settles level-keyed vs every-level rows (Phase 3).
    const mapped = rows.map((r) => mapActivityAgent(r));
    const precedence: ScopeLevel[] = [
      'change_request',
      'repository',
      'customer',
      'client',
      'global',
    ];
    for (const level of precedence) {
      const match = pickAtLevel(
        mapped.filter((r) => r.scopeLevel === level),
        input.assuranceLevel,
      );
      if (match) {
        return { assignment: match, resolvedFrom: level };
      }
    }
    return null;
  }
}
