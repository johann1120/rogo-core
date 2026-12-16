// Fake AgentFactory used by the default test suite. For `type:'null'` it
// returns an inline agent that mirrors BaseAgent's session bracketing
// (startSession → execute → endSession) so executor tests see a real
// agent_sessions row. It does NOT import BaseAgent or NullAgent — the
// __fakes__ folder must stay free of infrastructure imports.

import type {
  AgentConfig,
  AgentResult,
  IAgent,
} from '../../../../agent-execution/core/domain/agent.js';
import { agentCreatorKey } from '../../../../agent-execution/core/domain/agent-creator-key.js';
import type {
  AgentCreator,
  IAgentFactory,
} from '../../../../agent-execution/core/ports/AgentFactory.port.js';
import { getSessionTracker } from '../../../../agent-execution/core/ports/SessionTracker.port.js';

export class FakeAgentFactory implements IAgentFactory {
  private readonly creators = new Map<string, AgentCreator>();

  constructor() {
    this.creators.set('null', (config) => this.createNullAgent(config));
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

  private createNullAgent(config: AgentConfig): IAgent {
    return {
      async execute(ctx): Promise<AgentResult> {
        const tracker = getSessionTracker();
        const start = Date.now();
        const session = await tracker.startSession({
          activityRecordId: ctx.activityRecordId,
          agentId: config.id,
        });
        const tokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
        await tracker.endSession(session.id, {
          status: 'success',
          durationMs: Date.now() - start,
          tokenUsage,
          estimatedCost: 0,
          model: null,
          // As BaseAgent files them: no route ran, and the agent's entry.
          provider: null,
          modelEntryId: config.modelEntryId,
          errorMessage: null,
        });
        return {
          status: 'success',
          outputData: {
            shape: 'auto_approved',
            summary: 'Null agent — review level inactive',
            reason: 'Null agent — review level inactive',
          },
          artifacts: [],
          session: {
            sessionId: session.id,
            attempt: 1,
            tokenUsage,
            estimatedCost: 0,
            model: null,
          },
        };
      },
    };
  }
}
