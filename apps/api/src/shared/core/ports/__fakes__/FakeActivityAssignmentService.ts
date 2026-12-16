import type {
  IActivityAssignmentService,
  ScopeRef,
} from '../../../../agent-execution/core/ports/ActivityAssignmentService.port.js';
import type { UpsertActivityAssignmentInput } from '../../../../change-requests/core/domain/inputs.js';
import type { ActivityAgent } from '../../domain/types.js';

import { fakeUuid, type InMemoryStore } from './store.js';

export class FakeActivityAssignmentService implements IActivityAssignmentService {
  constructor(private readonly store: InMemoryStore) {}

  // Returns every assignment along the repository's scope chain:
  // global + the client/customer/repository that own the repo.
  async listForRepository(repositoryId: string): Promise<ActivityAgent[]> {
    const repo = this.store.repositories.get(repositoryId);
    if (!repo) throw new Error(`Repository ${repositoryId} not found`);
    const project = this.store.projects.get(repo.projectId);
    if (!project) throw new Error(`Project ${repo.projectId} not found`);
    const product = this.store.products.get(project.productId);
    if (!product) throw new Error(`Product ${project.productId} not found`);
    const customer = this.store.customers.get(product.customerId);
    if (!customer) throw new Error(`Customer ${product.customerId} not found`);
    const clientId = customer.clientId;
    const customerId = customer.id;

    return [...this.store.activityAgents.values()].filter(
      (aa) =>
        aa.scopeLevel === 'global' ||
        (aa.scopeLevel === 'client' && aa.scopeId === clientId) ||
        (aa.scopeLevel === 'customer' && aa.scopeId === customerId) ||
        (aa.scopeLevel === 'repository' && aa.scopeId === repositoryId),
    );
  }

  async listByScopeRefs(refs: readonly ScopeRef[]): Promise<ActivityAgent[]> {
    return [...this.store.activityAgents.values()].filter((aa) =>
      refs.some((ref) => aa.scopeLevel === ref.scopeLevel && aa.scopeId === ref.scopeId),
    );
  }

  async upsert(input: UpsertActivityAssignmentInput): Promise<ActivityAgent> {
    if (input.scopeLevel === 'global' && input.scopeId !== null) {
      throw new Error('global assignments must have scopeId null');
    }
    if (input.scopeLevel !== 'global' && input.scopeId === null) {
      throw new Error(`${input.scopeLevel} assignments require scopeId`);
    }
    if (!this.store.activities.has(input.activityType)) {
      throw new Error(`Activity ${input.activityType} not found`);
    }
    if (input.agentId !== null && !this.store.agents.has(input.agentId)) {
      throw new Error(`Agent ${input.agentId} not found`);
    }
    // A PUT replaces the row, members included (review-panels 2.4): absent or
    // empty clears them. Checked before anything is written, as the Prisma
    // transaction rolls back on a member it cannot seat.
    const panelMemberIds = [...(input.panelMemberIds ?? [])];
    for (const memberId of panelMemberIds) {
      if (!this.store.agents.has(memberId)) throw new Error(`Agent ${memberId} not found`);
    }
    // The table's unique (row, agent).
    if (new Set(panelMemberIds).size !== panelMemberIds.length) {
      throw new Error('An agent can sit on a panel once');
    }

    const assuranceLevel = input.assuranceLevel ?? null;
    const existing = [...this.store.activityAgents.values()].find(
      (aa) =>
        aa.activityType === input.activityType &&
        aa.scopeLevel === input.scopeLevel &&
        aa.scopeId === input.scopeId &&
        aa.assuranceLevel === assuranceLevel,
    );

    const denorm = denormaliseScope(input.scopeLevel, input.scopeId);

    if (existing) {
      const updated: ActivityAgent = {
        ...existing,
        agentId: input.agentId,
        ...(input.source !== undefined && { source: input.source }),
        ...denorm,
        panelMemberIds,
        updatedAt: new Date(),
      };
      this.store.activityAgents.set(existing.id, updated);
      return updated;
    }

    const now = new Date();
    const created: ActivityAgent = {
      id: fakeUuid(),
      activityType: input.activityType,
      agentId: input.agentId,
      scopeLevel: input.scopeLevel,
      scopeId: input.scopeId,
      assuranceLevel,
      source: input.source ?? 'operator',
      ...denorm,
      panelMemberIds,
      createdAt: now,
      updatedAt: now,
    };
    this.store.activityAgents.set(created.id, created);
    return created;
  }

  async delete(id: string): Promise<void> {
    if (!this.store.activityAgents.has(id)) throw new Error(`Assignment ${id} not found`);
    this.store.activityAgents.delete(id);
  }
}

function denormaliseScope(
  scopeLevel: UpsertActivityAssignmentInput['scopeLevel'],
  scopeId: string | null,
): Pick<ActivityAgent, 'clientId' | 'customerId' | 'repositoryId' | 'changeRequestId'> {
  return {
    clientId: scopeLevel === 'client' ? scopeId : null,
    customerId: scopeLevel === 'customer' ? scopeId : null,
    repositoryId: scopeLevel === 'repository' ? scopeId : null,
    changeRequestId: scopeLevel === 'change_request' ? scopeId : null,
  };
}
