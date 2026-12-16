// Pure conversion: Agent row → AgentConfig. Lives in core/ so both the real
// executor and the in-memory fake can use it.
//
// admin-ui-execution-and-defaults Phase 10 — an agent no longer NAMES a
// profile by id; the harness/model/mode/effort/caps/authMode fields it used
// to look up through `configuration.profile` are its own columns now. This
// is an identity mapping (the row's own fields, `configuration.parameters`
// pulled out) — no lookup, no override to apply, because an override is now
// a different `agentId`, never a same-agent profile swap.

import type { Agent } from '../../../shared/core/domain/types.js';
import type { AgentConfig } from './agent.js';
import { agentConfigurationSchema } from './agent-config-schema.js';
import type { ExecutionProfile, ProfilePermissionMode } from './execution-profile.js';
import { executionProfile } from './profile-catalog.js';

export function mapAgentToConfig(agent: Agent): AgentConfig {
  const parsed = agentConfigurationSchema.parse(agent.configuration);
  return {
    id: agent.id,
    name: agent.name,
    type: agent.type,
    mode: agent.mode,
    harness: agent.harness,
    model: agent.model,
    // Absent on a fixture row means null (`Agent.modelEntryId`).
    modelEntryId: agent.modelEntryId ?? null,
    fallbackEntryIds: agent.fallbackEntryIds ?? [],
    subscriptionFallbacks: agent.subscriptionFallbacks ?? [],
    effort: agent.effort,
    // An agent row carries no turn cap (_plans/agent-run-caps-as-settings.md, 3.2): a row is never
    // fixed-purpose, so its run takes the harness's setting (`effectiveMaxTurns`). The two fixed
    // caps — the intake draft's 1 and the golden eval's 20 — are reached only through
    // `agentConfigFromProfile`, which names a catalog profile directly.
    maxTurns: null,
    maxBudgetUsd: agent.maxBudgetUsd,
    taskBudgetTokens: agent.taskBudgetTokens,
    permissionMode: agent.permissionMode,
    authMode: agent.authMode,
    contextWindow: agent.contextWindow,
    parameters: parsed.parameters,
  };
}

// Kept as a thin alias — every caller that used to resolve an assignment's
// override by re-deriving a config now just resolves the (possibly
// different) Agent row and maps it the same way. No `profileOverride`
// parameter: there is nothing left to override independently of the agent.
export function agentConfigForAssignment(agent: Agent): AgentConfig {
  return mapAgentToConfig(agent);
}

// Who the agent IS, as opposed to how it runs. The only half a profile does
// not supply.
export interface AgentIdentityFields {
  id: string;
  name: string;
  type: string;
  parameters?: Record<string, unknown>;
}

// For the rare caller that reaches a runner with NO Agent row in scope at
// all (the golden-eval harness, the intake artifact draft) — names a
// catalog profile id directly rather than fabricating harness/model/mode by
// hand. The catalog (`core/domain/profile-catalog.ts`) stays as internal,
// code-owned reference data for exactly this and for the create-agent form;
// it is no longer something an assignment can override independently of the
// agent it is naming (execution-profiles' old per-row `profileId` override).
export function agentConfigFromProfile(
  profileId: string,
  identity: AgentIdentityFields,
): AgentConfig {
  const profile = executionProfile(profileId);
  return {
    id: identity.id,
    name: identity.name,
    type: identity.type,
    mode: profile.mode,
    harness: profile.harness,
    model: profile.model,
    // A catalog profile names a model, not an entry, and there is no row to
    // read one from. The run still records its provider; its entry is null.
    modelEntryId: null,
    fallbackEntryIds: [],
    subscriptionFallbacks: [],
    effort: profile.effort,
    maxTurns: profile.maxTurns,
    maxBudgetUsd: profile.maxBudgetUsd,
    taskBudgetTokens: profile.taskBudgetTokens,
    permissionMode: profile.permissionMode,
    authMode: profile.authMode,
    contextWindow: profile.contextWindow,
    parameters: identity.parameters ?? {},
  };
}

// Some ports (`IUserSessionLauncher.launch`, the deep-link builder) still
// take the full `ExecutionProfile` shape, not just an `AgentConfig` — this
// builds one from an already-resolved config plus the two identity fields
// only the catalog used to carry (`id`, `description`). `modelApi` is
// catalog-validation-only (nothing downstream reads it at runtime), so it is
// always null here rather than re-derived.
export function agentConfigToExecutionProfile(
  config: AgentConfig,
  identity: { id: string; description: string },
): ExecutionProfile {
  return {
    id: identity.id,
    description: identity.description,
    mode: config.mode,
    harness: config.harness,
    model: config.model,
    effort: config.effort,
    maxTurns: config.maxTurns,
    maxBudgetUsd: config.maxBudgetUsd,
    taskBudgetTokens: config.taskBudgetTokens,
    permissionMode: config.permissionMode as ProfilePermissionMode | null,
    authMode: config.authMode,
    contextWindow: config.contextWindow,
  };
}
