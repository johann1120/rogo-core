// Agents, activities and the rows that assign one to the other —
// `domain-kernel`.

import type { SubscriptionLink } from '@rogo/api-schemas';
import type {
  Effort,
  HarnessId,
  Mode,
  ProfileAuthMode,
} from '../../../../agent-execution/core/domain/execution-profile.js';

export interface Agent {
  id: string;
  name: string;
  description: string | null;
  type: string;
  // The model lineage behind this agent (`anthropic`, `openai`, …), which is
  // what an L3 review compares. Null means unknown lineage — the honest state
  // for an agent that is not model-backed — and unknown never counts as
  // independent.
  family: string | null;
  // How the agent runs (admin-ui-execution-and-defaults Phase 10 — was a
  // separate code-owned "execution profile" looked up by an id in
  // `configuration.profile`; now these are the agent's own fields). `harness`
  // is 'none' (never null — 'none' IS the no-harness value) for `human`/
  // `system`/`null` types, which run no model; every field after it is null
  // for those same three kinds.
  harness: HarnessId;
  model: string | null;
  // The model entry the agent runs (_plans/llm-provider-design/design.md, D4)
  // — null for Claude, for the agents that run no model, and for a model no
  // entry describes. Absent on a fixture row means null.
  modelEntryId?: string | null;
  // The entries a run fails over to, in order (D7). Absent means none.
  fallbackEntryIds?: readonly string[];
  // The subscription chain's fallback links, in order (subscription-fallback
  // D4). Absent means none.
  subscriptionFallbacks?: readonly SubscriptionLink[];
  // The model word of the computed `name`, and the word the UI shows for the
  // model: the model entry's label. Not a column: looked up beside
  // the row on every read, so relabelling an entry renames every agent
  // running it. Null — or absent, which a fixture row is free to be — means
  // the word falls back to the id itself.
  modelLabel?: string | null;
  // Why the agent cannot run now — its model entry or the entry's provider is
  // disabled (D15) — or null. Absent on a fixture row means null.
  disabledReason?: string | null;
  mode: Mode | null;
  effort: Effort | null;
  fast?: boolean;
  maxBudgetUsd: number | null;
  taskBudgetTokens: number | null;
  permissionMode: string | null;
  authMode: ProfileAuthMode | null;
  // The window the SERVING endpoint runs, in tokens — what the harness
  // compacts against. Null when the harness sizes its own context (Claude
  // Code) or no model runs.
  contextWindow: number | null;
  // Agent-specific extras only now (e.g. the Null agent's `nullScenario`).
  configuration: Record<string, unknown>;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface Activity {
  activityType: string;
  displayName: string;
  description: string | null;
  mode: string;
  role: string;
  outputShape: string;
  contextRequirements: Record<string, unknown>;
  // Registered StructuredContract id, or null for a legacy prose activity.
  structuredContract: string | null;
  promptTemplatePath: string | null;
  sortOrder: number;
  isActive: boolean;
  createdAt: Date;
}

export type ScopeLevel = 'global' | 'client' | 'customer' | 'repository' | 'change_request';

// The assurance level the triage resolved (`design_triage` hoists it to the
// top level of its output as `assuranceLevel`). An assignment may be keyed on
// it (five-signal-design-triage Phase 3): a row keyed `3` applies only when the
// CR escalated to level 3; a row keyed `null` applies regardless. The one step
// whose MODE depends on it is the architect — an escalated design is worked by
// a person in their own editor, everything else runs headless.
//
// It used to be keyed on the triage's `depth` word, which was one number
// answering four unrelated questions. The level answers exactly this one.
export type AssignmentLevel = 1 | 2 | 3;

export function isAssignmentLevel(value: unknown): value is AssignmentLevel {
  return value === 1 || value === 2 || value === 3;
}

// Who wrote an assignment row (admin-ui-execution-and-defaults Phase 0/7):
// an operator's own edit, or the solution architect's implementation-profile
// pick, written on approval. Default 'operator' — the architect is the only
// writer of 'architect', through the Phase 7 on-approval hook.
export type AssignmentSource = 'operator' | 'architect';

export function isAssignmentSource(value: unknown): value is AssignmentSource {
  return value === 'operator' || value === 'architect';
}

export interface ActivityAgent {
  id: string;
  activityType: string;
  agentId: string | null;
  scopeLevel: ScopeLevel;
  scopeId: string | null;
  // Which assurance level this row is for; null = every level. At one scope
  // level a level-matching row beats the every-level row; then the usual
  // most-specific-scope-wins.
  assuranceLevel: AssignmentLevel | null;
  source: AssignmentSource;
  clientId: string | null;
  customerId: string | null;
  repositoryId: string | null;
  changeRequestId: string | null;
  // A review panel's members, in order (_plans/review-panels.md, 2.2). Empty:
  // the row is one agent, `agentId`. Two or more: the row is a panel and
  // `agentId` is its consolidator — who delivers the step's output either way.
  panelMemberIds: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface ResolvedAssignment {
  assignment: ActivityAgent;
  resolvedFrom: ScopeLevel;
}
