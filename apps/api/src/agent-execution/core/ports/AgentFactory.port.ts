// IAgentFactory produces concrete IAgent instances per execution. The factory
// itself is stateful (it owns the key → creator map) so it's a port; the
// agents it returns are short-lived domain contracts.

import type { AgentConfig, IAgent } from '../domain/agent.js';

export type AgentCreator = (config: AgentConfig) => IAgent;

export interface IAgentFactory {
  createAgent(config: AgentConfig): IAgent;
  // `key` is an `agentCreatorKey(...)` value — either a bare agent type for an
  // agent that runs no model, or `<mode>:<harness>` for one that does.
  registerCreator(key: string, creator: AgentCreator): void;
}

export { agentCreatorKey } from '../domain/agent-creator-key.js';

let _impl: IAgentFactory | undefined;

export function registerAgentFactory(impl: IAgentFactory): void {
  _impl = impl;
}

export function getAgentFactory(): IAgentFactory {
  if (!_impl) {
    throw new Error('IAgentFactory not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetAgentFactory(): void {
  _impl = undefined;
}
