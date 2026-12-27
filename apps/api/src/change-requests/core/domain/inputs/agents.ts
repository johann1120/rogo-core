// Agent, assignment and resolution inputs — `cr-page`.

import type { SubscriptionLink } from '@rogo/api-schemas';
import type {
  AssignmentLevel,
  AssignmentSource,
  ScopeLevel,
} from '../../../../shared/core/domain/types/agents.js';

// How the agent runs (admin-ui-execution-and-defaults Phase 10) — the
// route resolves an incoming profile id into these before calling create/
// update; the service layer stores them as the agent row's own columns.
export interface AgentProfileFields {
  harness?: string;
  model?: string | null;
  mode?: string | null;
  effort?: string | null;
  fast?: boolean;
  maxBudgetUsd?: number | null;
  taskBudgetTokens?: number | null;
  permissionMode?: string | null;
  authMode?: string | null;
  contextWindow?: number | null;
  // The model entry the agent's model names (llm-provider-design D4), set on
  // a write from the entry whose `<provider>/<served name>` is `model`.
  modelEntryId?: string | null;
  // The fallback chain, in order (D7); checked by the write.
  fallbackEntryIds?: readonly string[];
  // The subscription chain's fallback links (subscription-fallback D4);
  // checked by the write.
  subscriptionFallbacks?: readonly SubscriptionLink[];
  // The model lineage — the model entry's family, which the route applies on
  // top of a resolved profile (D4). The seed sets it directly through Prisma.
  family?: string | null;
}

// No `name` on either input: an agent's name is COMPUTED from its own
// attributes (`core/domain/agent-name.ts`) and never typed, so there is
// nothing here to type it with.
export interface CreateAgentInput extends AgentProfileFields {
  description?: string | null;
  type: string;
  configuration?: Record<string, unknown>;
  isActive?: boolean;
}
export interface UpdateAgentInput extends AgentProfileFields {
  description?: string | null;
  type?: string;
  configuration?: Record<string, unknown>;
  isActive?: boolean;
}

export interface CreatePresetInput {
  name: string;
  model: string;
  family?: string | null;
  contextWindow?: number | null;
  description?: string | null;
}
export interface UpdatePresetInput {
  name?: string;
  model?: string;
  family?: string | null;
  contextWindow?: number | null;
  description?: string | null;
}

export interface UpsertActivityAssignmentInput {
  activityType: string;
  agentId: string | null; // null = explicit skip
  scopeLevel: ScopeLevel;
  scopeId: string | null;
  // Which assurance level the row is for (five-signal-design-triage Phase 3).
  // Absent or null = every level. Part of the row's identity, not a mutable
  // field: a level-3 row and an every-level row for the same activity at the
  // same scope are two rows.
  assuranceLevel?: AssignmentLevel | null | undefined;
  // Who wrote this row (admin-ui-execution-and-defaults Phase 0/7). Absent =
  // 'operator' — every caller except the Phase 7 on-approval hook.
  source?: AssignmentSource | undefined;
  // The row's review-panel members, in order (_plans/review-panels.md, 2.4).
  // An upsert REPLACES the row: absent or empty means one agent and clears any
  // members it had; with members `agentId` is the consolidator. The caller
  // checks the panel (`panelRefusal`) before writing; the service only stores.
  panelMemberIds?: readonly string[] | undefined;
}

export interface ResolveAgentInput {
  activityType: string;
  repositoryId: string;
  changeRequestId?: string;
  // The assurance level the CR's triage resolved, when known. At each scope
  // level a row keyed on this level beats the every-level row; a row keyed on
  // another level is skipped. Absent = only every-level rows apply.
  assuranceLevel?: AssignmentLevel | undefined;
}
