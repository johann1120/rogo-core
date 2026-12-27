import type { Mode } from '../../../agent-execution/core/domain/execution-profile.js';
import type { Agent } from '../../../shared/core/domain/types.js';

export interface AgentIdentity {
  id: string;
  name: string;
  type: string;
  family: string | null;
  mode: Mode | null;
}

export function agentIdentityOf(agent: Agent): AgentIdentity {
  return {
    id: agent.id,
    name: agent.name,
    type: agent.type,
    family: agent.family,
    mode: agent.mode,
  };
}

export function isCannedNull(agent: Pick<AgentIdentity, 'type'>): boolean {
  return agent.type === 'null';
}
