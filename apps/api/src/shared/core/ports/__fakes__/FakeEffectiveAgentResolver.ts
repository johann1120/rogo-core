import { pickAtLevel } from '../../../../agent-execution/core/assignments/pick-at-level.js';
import type { IEffectiveAgentResolver } from '../../../../agent-execution/core/ports/EffectiveAgentResolver.port.js';
import type { ResolveAgentInput } from '../../../../change-requests/core/domain/inputs.js';
import type { ActivityAgent, ResolvedAssignment, ScopeLevel } from '../../domain/types.js';

import type { InMemoryStore } from './store.js';

// Most specific wins: change_request > repository > customer > client > global.
// Skips a level if no assignment exists there.
export class FakeEffectiveAgentResolver implements IEffectiveAgentResolver {
  constructor(private readonly store: InMemoryStore) {}

  async resolve(input: ResolveAgentInput): Promise<ResolvedAssignment | null> {
    const repo = this.store.repositories.get(input.repositoryId);
    if (!repo) throw new Error(`Repository ${input.repositoryId} not found`);
    const project = this.store.projects.get(repo.projectId);
    if (!project) throw new Error(`Project ${repo.projectId} not found`);
    const product = this.store.products.get(project.productId);
    if (!product) throw new Error(`Product ${project.productId} not found`);
    const customer = this.store.customers.get(product.customerId);
    if (!customer) throw new Error(`Customer ${product.customerId} not found`);
    const clientId = customer.clientId;
    const customerId = customer.id;

    const checks: { level: ScopeLevel; scopeId: string | null }[] = [
      ...(input.changeRequestId === undefined
        ? []
        : [{ level: 'change_request' as const, scopeId: input.changeRequestId }]),
      { level: 'repository', scopeId: input.repositoryId },
      { level: 'customer', scopeId: customerId },
      { level: 'client', scopeId: clientId },
      { level: 'global', scopeId: null },
    ];

    for (const check of checks) {
      const match = pickAtLevel(
        [...this.store.activityAgents.values()].filter(
          (aa: ActivityAgent) =>
            aa.activityType === input.activityType &&
            aa.scopeLevel === check.level &&
            aa.scopeId === check.scopeId,
        ),
        input.assuranceLevel,
      );
      if (match) {
        return { assignment: match, resolvedFrom: check.level };
      }
    }

    return null;
  }
}
