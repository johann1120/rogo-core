// The ONE announce agent (architecture-review Phase 13, harness-session-modes
// Phase 2).
//
// There were three classes — `HumanAgent`, `ClaudeCodeInteractiveAgent`,
// `ClaudeWebInteractiveAgent` — and each was the same two lines: call
// `runHumanLoop(context, kind)`. Then one class took the kind as a constructor
// argument and the wiring named it once per registration — four registrations
// all saying `'interactive'`, because the type could not tell the two session
// modes apart. The profile can, and it is already on the config: a `human`
// runs no model, so its ticket is `human`; a model in a session mode opens a
// ticket of THAT mode. Nothing is passed in, so nothing can disagree with the
// profile.
//
// It does not block the activity: the loop opens the ticket, announces it,
// and returns `waiting`; the long wait lives in the workflow (P9-D8).

import { runHumanLoop } from '../../../change-requests/infrastructure/agents/execution/human-loop.js';
import type { AgentConfig, AgentContext, AgentResult } from '../../core/domain/agent.js';
import type { TicketKind } from '../../core/domain/interactive-ticket.js';
import { BaseAgent } from './base-agent.js';

export class HumanLoopAgent extends BaseAgent {
  private readonly kind: TicketKind;

  constructor(config: AgentConfig) {
    super(config);
    this.kind = ticketKindFor(config);
  }

  protected doExecute(context: AgentContext): Promise<AgentResult> {
    return runHumanLoop(context, this.kind);
  }
}

// The ticket a config announces. Fails loud on the one combination that has
// no meaning — a headless profile behind an announce agent — rather than
// opening a ticket nobody is expected to answer.
export function ticketKindFor(config: Pick<AgentConfig, 'name' | 'harness' | 'mode'>): TicketKind {
  if (config.harness === 'none') return 'human';
  if (config.mode === 'auto_session' || config.mode === 'user_session') return config.mode;
  throw new Error(
    `Agent "${config.name}" announces a ticket but its profile runs mode '${String(config.mode)}' — only auto_session and user_session park for a person.`,
  );
}
