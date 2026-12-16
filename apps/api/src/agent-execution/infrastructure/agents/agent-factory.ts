// Concrete AgentFactory. Creators are keyed by `agentCreatorKey` — the agent
// type for an agent that runs no model, `<mode>:<harness>` for one that does
// (execution-profiles Phase 4). Adding a harness is one more registerCreator
// call in `wiring.ts`; this file does not change.

import type { AgentConfig, IAgent } from '../../core/domain/agent.js';
import { agentCreatorKey } from '../../core/domain/agent-creator-key.js';
import type { AgentCreator, IAgentFactory } from '../../core/ports/AgentFactory.port.js';

import { NullAgent } from './null-agent.js';

export class AgentFactory implements IAgentFactory {
  private readonly creators = new Map<string, AgentCreator>();

  constructor() {
    this.creators.set('null', (config) => new NullAgent(config));
  }

  createAgent(config: AgentConfig): IAgent {
    const key = agentCreatorKey(config);
    const creator = this.creators.get(key);
    if (!creator) {
      const known = [...this.creators.keys()].join(', ');
      throw new Error(`No agent creator registered for '${key}'. Registered: ${known}`);
    }
    return creator(config);
  }

  registerCreator(key: string, creator: AgentCreator): void {
    this.creators.set(key, creator);
  }
}
