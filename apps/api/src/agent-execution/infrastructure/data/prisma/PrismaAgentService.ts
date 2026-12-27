import type { Prisma, PrismaClient } from '@prisma/client';

import type {
  CreateAgentInput,
  UpdateAgentInput,
} from '../../../../change-requests/core/domain/inputs.js';
import { attemptCountOfAgentIn } from '../../../../change-requests/infrastructure/data/prisma/PrismaCrStoreAttempts.js';
import type { Agent, ListOpts, Page } from '../../../../shared/core/domain/types.js';
import { materialise, resolveLimit } from '../../../../shared/infrastructure/data/prisma/cursor.js';
import { mapAgent } from '../../../../shared/infrastructure/data/prisma/mappers.js';
import type { AgentUsage, IAgentService } from '../../../core/ports/AgentService.port.js';
import { AGENT_ENTRY_SELECT } from './agent-entry-label.js';

// Every agent read joins the model entry its name is computed with.
const WITH_ENTRY = { modelEntry: AGENT_ENTRY_SELECT } as const;

// A patch's fallback chain (D7): replaced, or left as it is.
function chainPatch(
  ids: readonly string[] | undefined,
): Pick<Prisma.AgentUpdateInput, 'fallbackEntryIds'> {
  return ids === undefined ? {} : { fallbackEntryIds: [...ids] };
}

// A write's subscription chain (subscription-fallback D4): replaced, or left
// as it is.
function subscriptionChainPatch(
  links: CreateAgentInput['subscriptionFallbacks'],
): Pick<Prisma.AgentUpdateInput, 'subscriptionFallbacks'> {
  return links === undefined
    ? {}
    : {
        subscriptionFallbacks: links.map((link) => ({
          profile: link.profile,
          effort: link.effort,
        })),
      };
}

// A patch's model entry: pointed at, cleared, or left as it is.
function entryPatch(id: string | null | undefined): Pick<Prisma.AgentUpdateInput, 'modelEntry'> {
  if (id === undefined) return {};
  return { modelEntry: id === null ? { disconnect: true } : { connect: { id } } };
}

export class PrismaAgentService implements IAgentService {
  constructor(private readonly prisma: PrismaClient) {}

  async list(opts: ListOpts = {}): Promise<Page<Agent>> {
    const limit = resolveLimit(opts);
    const rows = await this.prisma.agent.findMany({
      include: WITH_ENTRY,
      take: limit + 1,
      orderBy: { id: 'asc' },
      ...(opts.cursor !== undefined && { skip: 1, cursor: { id: opts.cursor } }),
    });
    return materialise(rows, limit, 'id', (row) => mapAgent(row));
  }

  async findById(id: string): Promise<Agent | null> {
    const row = await this.prisma.agent.findUnique({ where: { id }, include: WITH_ENTRY });
    return row ? mapAgent(row) : null;
  }

  // A name is computed from attributes, not a column, so there is nothing to
  // look up by — every row is mapped and matched on its derived name.
  async findByName(name: string): Promise<Agent | null> {
    const rows = await this.prisma.agent.findMany({ include: WITH_ENTRY });
    return rows.map((row) => mapAgent(row)).find((agent) => agent.name === name) ?? null;
  }

  async create(input: CreateAgentInput): Promise<Agent> {
    const data: Prisma.AgentCreateInput = {
      description: input.description ?? null,
      type: input.type,
      configuration: (input.configuration ?? {}) as Prisma.InputJsonValue,
      ...(input.isActive !== undefined && { isActive: input.isActive }),
      ...(input.harness !== undefined && { harness: input.harness }),
      ...(input.model !== undefined && { model: input.model }),
      ...(input.mode !== undefined && { mode: input.mode }),
      ...(input.effort !== undefined && { effort: input.effort }),
      ...(input.fast !== undefined && { fast: input.fast }),
      ...(input.maxBudgetUsd !== undefined && { maxBudgetUsd: input.maxBudgetUsd }),
      ...(input.taskBudgetTokens !== undefined && { taskBudgetTokens: input.taskBudgetTokens }),
      ...(input.permissionMode !== undefined && { permissionMode: input.permissionMode }),
      ...(input.authMode !== undefined && { authMode: input.authMode }),
      ...(input.contextWindow !== undefined && { contextWindow: input.contextWindow }),
      ...(input.family !== undefined && { family: input.family }),
      ...(typeof input.modelEntryId === 'string' && {
        modelEntry: { connect: { id: input.modelEntryId } },
      }),
      ...(input.fallbackEntryIds !== undefined && {
        fallbackEntryIds: [...input.fallbackEntryIds],
      }),
      ...subscriptionChainPatch(input.subscriptionFallbacks),
    };
    const row = await this.prisma.agent.create({ data, include: WITH_ENTRY });
    return mapAgent(row);
  }

  async update(id: string, patch: UpdateAgentInput): Promise<Agent> {
    const data: Prisma.AgentUpdateInput = {
      ...(patch.description !== undefined && { description: patch.description }),
      ...(patch.type !== undefined && { type: patch.type }),
      ...(patch.configuration !== undefined && {
        configuration: patch.configuration as Prisma.InputJsonValue,
      }),
      ...(patch.isActive !== undefined && { isActive: patch.isActive }),
      ...(patch.harness !== undefined && { harness: patch.harness }),
      ...(patch.model !== undefined && { model: patch.model }),
      ...(patch.mode !== undefined && { mode: patch.mode }),
      ...(patch.effort !== undefined && { effort: patch.effort }),
      ...(patch.fast !== undefined && { fast: patch.fast }),
      ...(patch.maxBudgetUsd !== undefined && { maxBudgetUsd: patch.maxBudgetUsd }),
      ...(patch.taskBudgetTokens !== undefined && { taskBudgetTokens: patch.taskBudgetTokens }),
      ...(patch.permissionMode !== undefined && { permissionMode: patch.permissionMode }),
      ...(patch.authMode !== undefined && { authMode: patch.authMode }),
      ...(patch.contextWindow !== undefined && { contextWindow: patch.contextWindow }),
      ...(patch.family !== undefined && { family: patch.family }),
      ...entryPatch(patch.modelEntryId),
      ...chainPatch(patch.fallbackEntryIds),
      ...subscriptionChainPatch(patch.subscriptionFallbacks),
    };
    const row = await this.prisma.agent.update({ where: { id }, data, include: WITH_ENTRY });
    return mapAgent(row);
  }

  async countUsage(id: string): Promise<AgentUsage> {
    const [assignments, activityRecords, sessions] = await Promise.all([
      // The rows the agent is on, each once: naming it, or seating it on the
      // row's review panel (_plans/review-panels.md, 2.6) — a consolidator
      // that also sits on its own panel is one row, not two.
      this.prisma.activityAgent.count({
        where: { OR: [{ agentId: id }, { panelMembers: { some: { agentId: id } } }] },
      }),
      // Through the CR store's adapter (one-cr-store 10.1).
      attemptCountOfAgentIn(this.prisma, id),
      this.prisma.agentSession.count({ where: { agentId: id } }),
    ]);
    return { assignments, activityRecords, sessions };
  }

  // Straight delete. Nothing is nulled out on the way: an agent an activity
  // still points at is refused by the caller (`countUsage`), and a caller
  // that skipped the check gets the FK error rather than a silently
  // unassigned activity.
  async delete(id: string): Promise<void> {
    await this.prisma.agent.delete({ where: { id } });
  }
}
