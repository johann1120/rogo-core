import { computeAgentName } from '../../../../agent-execution/core/domain/agent-name.js';
import type {
  AgentUsage,
  IAgentService,
} from '../../../../agent-execution/core/ports/AgentService.port.js';
import type {
  AgentProfileFields,
  CreateAgentInput,
  UpdateAgentInput,
} from '../../../../change-requests/core/domain/inputs.js';
import type { Agent, ListOpts, Page } from '../../domain/types.js';

import { fakeUuid, type InMemoryStore, paginate } from './store.js';

// Same rule as the Prisma mapper: the name is derived from the row's own
// attributes on every read, never a stored field. The fixture rows may carry
// whatever `name` they like — it is overwritten here, so a test can never
// depend on a hand-typed name the real service could not produce.
//
// The fake holds no model entries, so the model word is the agent's model id,
// which is what production prints for an agent with no entry.
function withComputedName(agent: Agent): Agent {
  return { ...agent, modelLabel: null, name: computeAgentName({ ...agent, modelLabel: null }) };
}

// The profile fields, only the ones actually present in `fields` — split
// out so `create`/`update` each stay one shallow object spread rather than
// one inline conditional per field.
function profileFieldPatch(fields: AgentProfileFields): Partial<Agent> {
  const patch: Partial<Agent> = {};
  if (fields.harness !== undefined) patch.harness = fields.harness as Agent['harness'];
  if (fields.model !== undefined) patch.model = fields.model;
  if (fields.mode !== undefined) patch.mode = fields.mode as Agent['mode'];
  if (fields.effort !== undefined) patch.effort = fields.effort as Agent['effort'];
  if (fields.fast !== undefined) patch.fast = fields.fast;
  if (fields.maxBudgetUsd !== undefined) patch.maxBudgetUsd = fields.maxBudgetUsd;
  if (fields.taskBudgetTokens !== undefined) patch.taskBudgetTokens = fields.taskBudgetTokens;
  if (fields.permissionMode !== undefined) patch.permissionMode = fields.permissionMode;
  if (fields.authMode !== undefined) patch.authMode = fields.authMode as Agent['authMode'];
  if (fields.modelEntryId !== undefined) patch.modelEntryId = fields.modelEntryId;
  if (fields.fallbackEntryIds !== undefined) patch.fallbackEntryIds = fields.fallbackEntryIds;
  if (fields.subscriptionFallbacks !== undefined) {
    patch.subscriptionFallbacks = fields.subscriptionFallbacks;
  }
  if (fields.contextWindow !== undefined) patch.contextWindow = fields.contextWindow;
  if (fields.family !== undefined) patch.family = fields.family;
  return patch;
}

export class FakeAgentService implements IAgentService {
  constructor(private readonly store: InMemoryStore) {}

  async list(opts?: ListOpts): Promise<Page<Agent>> {
    return paginate(
      [...this.store.agents.values()].map((agent) => withComputedName(agent)),
      opts,
    );
  }

  async findById(id: string): Promise<Agent | null> {
    const found = this.store.agents.get(id);
    return found ? withComputedName(found) : null;
  }

  // Matches the DERIVED name, so "is there already an agent like this" is a
  // question about attributes — the only kind of agent duplicate there is.
  async findByName(name: string): Promise<Agent | null> {
    return (
      [...this.store.agents.values()]
        .map((agent) => withComputedName(agent))
        .find((a) => a.name === name) ?? null
    );
  }

  async create(input: CreateAgentInput): Promise<Agent> {
    const now = new Date();
    const agent: Agent = {
      id: fakeUuid(),
      // Placeholder only — every read path recomputes it from the attributes
      // below. Nothing may depend on this value.
      name: '',
      description: input.description ?? null,
      type: input.type,
      // An agent created through the service declares no lineage unless the
      // write states one (its model entry's, D4): `family` is never inferred
      // from the type, so a row born without one starts as unknown lineage and
      // cannot pass an L3 independence check.
      family: null,
      // 'none'/null is the honest "not wired up yet" state, matching the Null
      // agent's own values, when the caller names no execution profile field.
      harness: 'none',
      model: null,
      mode: null,
      effort: null,
      fast: false,
      maxBudgetUsd: null,
      taskBudgetTokens: null,
      permissionMode: null,
      authMode: null,
      contextWindow: null,
      ...profileFieldPatch(input),
      configuration: input.configuration ?? {},
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };
    this.store.agents.set(agent.id, agent);
    return withComputedName(agent);
  }

  async update(id: string, patch: UpdateAgentInput): Promise<Agent> {
    const existing = this.store.agents.get(id);
    if (!existing) throw new Error(`Agent ${id} not found`);
    const updated: Agent = {
      ...existing,
      ...(patch.description !== undefined && { description: patch.description }),
      ...(patch.type !== undefined && { type: patch.type }),
      ...(patch.configuration !== undefined && { configuration: patch.configuration }),
      ...(patch.isActive !== undefined && { isActive: patch.isActive }),
      ...profileFieldPatch(patch),
      updatedAt: new Date(),
    };
    this.store.agents.set(id, updated);
    return withComputedName(updated);
  }

  async countUsage(id: string): Promise<AgentUsage> {
    const count = <T>(rows: Iterable<T>, agentIdOf: (row: T) => string | null): number =>
      [...rows].filter((row) => agentIdOf(row) === id).length;
    // The rows the agent is on, each once: naming it, or seating it on the
    // row's review panel (_plans/review-panels.md, 2.6) — a consolidator that
    // also sits on its own panel is one row, not two.
    const assignments = [...this.store.activityAgents.values()].filter(
      (aa) => aa.agentId === id || aa.panelMemberIds.includes(id),
    ).length;
    return {
      assignments,
      activityRecords: count(this.store.activityRecords.values(), (ar) => ar.agentId),
      sessions: count(this.store.agentSessions.values(), (s) => s.agentId),
    };
  }

  // Straight delete, matching Prisma: assignments are NOT nulled out. An
  // agent something still points at is refused before it gets here.
  async delete(id: string): Promise<void> {
    if (!this.store.agents.has(id)) throw new Error(`Agent ${id} not found`);
    this.store.agents.delete(id);
  }
}
