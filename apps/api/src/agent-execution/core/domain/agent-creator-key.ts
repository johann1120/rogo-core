// Which creator builds the agent for a resolved config (execution-profiles
// Phase 4).
//
// `Agent.type` says WHO the agent is — `model | human | system | null`
// (harness-session-modes D2). For the three that run no model, the type IS the
// behaviour: the Null agent, the deterministic `system` agent, a person. They
// have no mode and no harness, so they are keyed on the type.
//
// For a `model`, the type says nothing about how it runs — that is the
// profile's `(mode, harness)`, and that pair is the key. A new harness is one
// more registration per mode it supports, never a new type string.

import type { AgentConfig } from './agent.js';

export function agentCreatorKey(config: Pick<AgentConfig, 'type' | 'mode' | 'harness'>): string {
  if (config.harness === 'none') return config.type;
  if (config.mode === null) {
    throw new Error(
      `Agent config for harness '${config.harness}' has no mode — a model-running agent must name one.`,
    );
  }
  return `${config.mode}:${config.harness}`;
}
