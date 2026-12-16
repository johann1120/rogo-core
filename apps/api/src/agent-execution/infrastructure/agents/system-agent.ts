// Deterministic sibling of NullAgent (P8-D1). System activities — verify,
// commit, close-phase, close-cr — run through the same IAgent factory seam,
// so BaseAgent's session/retry/event machinery is reused unchanged. Dispatch
// is by an injected handler registry keyed on activity type (P8-D13): no
// per-activity switch lives in this class, so a new system activity is a new
// registration in wiring, not an edit here (OCP). Role/output_shape can't
// disambiguate the handlers (phase_closer and cr_closer share role 'closer'),
// so the registry key is the activity type — used as a lookup key at the
// composition root, never as a branch inside the agent.

import type { AgentConfig, AgentContext, AgentResult } from '../../core/domain/agent.js';

import { BaseAgent } from './base-agent.js';

// The deterministic behaviour for one system activity. Returns an AgentResult;
// it NEVER throws for expected failure (a verification reject is
// outputData.decision: 'rejected', read by the gate — P8-D4).
export type SystemHandler = (context: AgentContext) => Promise<AgentResult>;

export class SystemAgent extends BaseAgent {
  constructor(
    config: AgentConfig,
    private readonly handlers: ReadonlyMap<string, SystemHandler>,
  ) {
    super(config);
  }

  protected doExecute(context: AgentContext): Promise<AgentResult> {
    const handler = this.handlers.get(context.activityType);
    if (!handler) {
      const known = [...this.handlers.keys()].join(', ');
      throw new Error(
        `No system handler registered for activity '${context.activityType}'. Registered: ${known}`,
      );
    }
    return handler(context);
  }
}
