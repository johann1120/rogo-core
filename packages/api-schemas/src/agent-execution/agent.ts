import { z } from 'zod';

import { EDITOR_CLIENTS } from '../shared/actor-id.js';
import { wireSchema } from '../shared/wire.js';

// WHO the agent is — and nothing about how it runs (harness-session-modes D2).
//
// The type used to carry mode + harness (`claude_code_headless`,
// `claude_code_interactive`, `dsh_headless`, …), so every new harness needed a
// new value here and the web read "who works this step" off the string. Both
// of those facts live on the execution profile now (`mode`, `harness`), and
// the API is the one place a row's type and its profile are checked to agree:
// `model` with anything but `no-model`, the other three with `no-model` only.
export const agentTypeSchema = z.enum([
  // A model runs it; the profile says which harness, which model, which mode.
  'model',
  // A person resolves the step in the Rogo UI. No model, no profile beyond
  // `no-model`.
  'human',
  // Deterministic platform work (verify, commit, close). No model.
  'system',
  // The no-op agent: canned output, auto-approve. No model.
  'null',
]);
export type AgentType = z.infer<typeof agentTypeSchema>;

// How hard the model thinks — Rogo's shared seven-rung vocabulary, lowest
// first (llm-provider-design D5, R19). Each provider kind spells it its own
// way; `none` is reasoning off, sent rather than left out (R21). One
// declaration, used by the agent row, the profile catalog, the model entry's
// levels and the create/update bodies.
export const effortSchema = z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
export type Effort = z.infer<typeof effortSchema>;
// The rungs in order, so "at least xhigh" is a comparison, not a branch.
export const EFFORT_RUNGS: readonly Effort[] = effortSchema.options;

// WHO RUNS THE AGENT LOOP — the one place the id set is written. The api's
// capability declaration (`core/domain/execution-profile.ts`) re-exports the
// type and asserts at import that every member here has an entry there; the
// agent row, the catalog entry and `GET /api/agents/harnesses` all use it.
// `none` is the no-model harness (`human`, `system`, `null` agents), a real
// value and not a placeholder.
export const harnessIdSchema = z.enum(['claude_code', 'dsh', 'codex', 'grok', 'none']);
export type HarnessId = z.infer<typeof harnessIdSchema>;

// The harnesses a person's own editor runs (rogo-mvp `_plans/mvp-rework/14-skills-for-my-sessions.md`,
// 3.3): the `x-rogo-client` header of `POST /api/agent-tools/mcp`, the `rogo-mcp` bridge's
// `--client`, and the `via:editor:<client>:<sub>` actor all read this one set.
export const editorClientSchema = harnessIdSchema.extract(EDITOR_CLIENTS);

// One link of an agent's subscription chain (subscription-fallback D4): a
// catalog profile on a subscription harness, and the effort it runs at.
export const subscriptionLinkSchema = z.object({
  profile: z.string().min(1).max(120),
  effort: effortSchema,
});
export type SubscriptionLink = z.infer<typeof subscriptionLinkSchema>;
// The most fallback links an agent may carry.
export const MAX_SUBSCRIPTION_FALLBACKS = 2;
export const subscriptionFallbacksSchema = z
  .array(subscriptionLinkSchema)
  .max(MAX_SUBSCRIPTION_FALLBACKS);

export const agentSchema = z.object({
  id: z.uuid(),
  // Computed server-side from the agent's own attributes and returned for
  // display — there is no `name` column, and no request ever sets one.
  name: z.string(),
  description: z.string().nullable(),
  type: z.string(),
  // The model lineage behind this agent (`anthropic`, `deepseek`, …) — an L3
  // independence check compares it; null for a non-model-backed agent. Was
  // already a real column and mapped server-side; just missing from the wire
  // schema (admin-ui-execution-and-defaults Phase 3 — the Agents roster is
  // the first UI to show it).
  family: z.string().nullable(),
  // How the agent runs (admin-ui-execution-and-defaults Phase 10) — used to
  // be a separate execution profile the agent named by id; these are the
  // row's own fields now. `harness` is 'none' (never null) for the three
  // kinds that run no model; every field after it is null for those same
  // three kinds.
  harness: harnessIdSchema,
  model: z.string().nullable(),
  // The model entry the agent runs (llm-provider-design D4): null for Claude,
  // for the agents that run no model, and for a model no entry describes.
  modelEntryId: z.string().nullish(),
  // The entries a run fails over to, in order (D7); empty or absent: none.
  fallbackEntryIds: z.array(z.string()).optional(),
  // The subscription chain, in order (subscription-fallback D4); empty or
  // absent: none.
  subscriptionFallbacks: z.array(subscriptionLinkSchema).optional(),
  // The word the agent's name uses for its model: its entry's label — null
  // for an agent with no entry.
  modelLabel: z.string().nullish(),
  // Why the agent cannot run now — its entry or its provider is disabled
  // (D15) — or null when it can.
  disabledReason: z.string().nullish(),
  mode: z.enum(['auto_session', 'user_session', 'headless']).nullable(),
  // The agent's OWN effort, not the catalog profile's: the create form picks
  // it from what the harness can express and it is part of the computed name
  // (`claude-session-system-sonnet-5-high`). null = send none and let the harness
  // use its own default.
  effort: effortSchema.nullable(),
  fast: z.boolean().optional(),
  // The turn cap the agent's runs are held to at global scope, in its setting's unit (model turns
  // or tool calls): the row owns none, so it is read from `maxTurnsSetting`
  // (_plans/agent-run-caps-as-settings.md, 3.3). A change request or a customer or repository
  // override may hold another value. null for none — a `user_session` agent, one that runs no model.
  maxTurns: z.number().nullable(),
  // The setting key the cap comes from (`harnesses.headless.maxTurns`, `sessions.maxToolCalls`, …);
  // null when the agent has no cap.
  maxTurnsSetting: z.string().nullable(),
  maxBudgetUsd: z.number().nullable(),
  taskBudgetTokens: z.number().nullable(),
  permissionMode: z.enum(['default', 'acceptEdits', 'plan', 'bypassPermissions']).nullable(),
  authMode: z.enum(['subscription', 'api_key', 'none']).nullable(),
  configuration: z.record(z.string(), z.unknown()),
  isActive: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Agent = z.infer<typeof agentSchema>;

// One entry of the code-owned execution profile catalog, as served by
// `GET /api/agents/execution-profiles`. Mirrors `ExecutionProfile` in
// `apps/api/src/agent-execution/core/domain/execution-profile.ts` — the API is the only way the
// web learns what profiles exist, so it never hard-codes an id.
export const executionProfileSchema = z.object({
  id: z.string(),
  description: z.string(),
  mode: z.enum(['auto_session', 'user_session', 'headless']).nullable(),
  harness: harnessIdSchema,
  model: z.string().nullable(),
  effort: effortSchema.nullable(),
  // A fixed-purpose profile's own cap (the intake draft's 1, the golden eval's 20); null = from
  // the setting its mode and harness read (`harnesses.headless.*`, `sessions.*`), or none.
  maxTurns: z.number().nullable(),
  maxBudgetUsd: z.number().nullable(),
  taskBudgetTokens: z.number().nullable(),
  permissionMode: z.enum(['default', 'acceptEdits', 'plan', 'bypassPermissions']).nullable(),
  authMode: z.enum(['subscription', 'api_key', 'none']).nullable(),
});
export type ExecutionProfileDto = z.infer<typeof executionProfileSchema>;

// What one harness can express, as served by `GET /api/agents/harnesses`.
// Mirrors `HarnessCapabilities` in `apps/api/src/core/domain/execution-
// profile.ts` minus `modelApis` (catalog-validation-only, nothing the UI
// offers). The create form reads `efforts` from here rather than from what
// the catalog profiles happen to carry — the catalog is a set of PRESETS, not
// the list of legal efforts, and reading options off it made effort a value
// the other three picks decided.
export const harnessCapabilitiesSchema = z.object({
  id: harnessIdSchema,
  // The harness in words ("Claude Code"), declared beside its capabilities so
  // no screen keeps a map from id to name.
  displayName: z.string(),
  modes: z.array(z.enum(['auto_session', 'user_session', 'headless'])),
  efforts: z.array(effortSchema),
  fast: z.boolean(),
  authModes: z.array(z.enum(['subscription', 'api_key', 'none'])),
  usdMetered: z.boolean(),
  // The wires the harness drives (D6) — empty for one that reaches its model
  // itself. An entry on another wire cannot run on it.
  wires: z.array(wireSchema),
  // Whether the harness is pointed at a provider: an agent on it runs a model
  // entry, picked in the form (llm-provider-design D4). Claude Code owns its
  // model access and is not.
  routed: z.boolean(),
});
export type HarnessCapabilitiesDto = z.infer<typeof harnessCapabilitiesSchema>;

// `GET /api/agents/name-preview` — the name an agent with these attributes
// would compute, and whether another agent already has it. The api is the one
// place names are computed (D12).
export const agentNamePreviewQuerySchema = z.object({
  type: agentTypeSchema,
  profile: z.string().min(1),
  effort: effortSchema.optional(),
  fast: z.stringbool().optional(),
  modelEntryId: z.uuid().optional(),
  // The subscription chain, JSON-encoded (a GET carries no body): a list of
  // `{profile, effort}` (subscription-fallback D4).
  subscriptionFallbacks: z.string().max(2000).optional(),
});

export const agentNamePreviewSchema = z.object({
  name: z.string(),
  taken: z.boolean(),
});
export type AgentNamePreview = z.infer<typeof agentNamePreviewSchema>;

export const createAgentBodySchema = z.object({
  description: z.string().max(2000).nullish(),
  type: agentTypeSchema,
  // The operator's own effort pick, overriding whatever the named profile
  // carries. Omitted = take the profile's; explicit `null` = run with none.
  // Refused by the API when the profile's harness cannot express it.
  effort: effortSchema.nullish(),
  fast: z.boolean().optional(),
  configuration: z.record(z.string(), z.unknown()).optional(),
  isActive: z.boolean().optional(),
});
export type CreateAgentBody = z.infer<typeof createAgentBodySchema>;

export const updateAgentBodySchema = z.object({
  description: z.string().max(2000).nullish(),
  type: agentTypeSchema.optional(),
  effort: effortSchema.nullish(),
  fast: z.boolean().optional(),
  configuration: z.record(z.string(), z.unknown()).optional(),
  isActive: z.boolean().optional(),
});
export type UpdateAgentBody = z.infer<typeof updateAgentBodySchema>;
