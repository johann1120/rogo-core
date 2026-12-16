// The action-audit context as an audit fact's `agent` object (_plans/change-request-agent-interface.md
// 2.7): the agent's reason scrubbed and capped as a model's text, the outcome the service saw
// (or the one the caller already set).

import type { AgentAction } from '@rogo/audit-events';

import type {
  ActionAuditContext,
  ActionOutcome,
} from '../../../shared/core/domain/action-audit.js';

import { systemText } from './text.js';

export function agentActionFact(context: ActionAuditContext, outcome: ActionOutcome): AgentAction {
  return {
    tool: context.tool,
    ...(context.access !== undefined && { access: context.access }),
    decision: context.decision,
    reason: systemText(context.reason),
    requestedBy: context.requestedBy,
    approvedBy: context.approvedBy,
    requestId: context.requestId,
    executionId: context.executionId,
    outcome: context.outcome ?? outcome,
    ...(context.via !== undefined && { via: context.via }),
  };
}

// `{ agent }` when there is a context, nothing when there is none — spread into a payload so a
// caller without one writes its line exactly as before.
export function agentField(
  context: ActionAuditContext | undefined,
  outcome: ActionOutcome,
): { agent?: AgentAction } {
  return context === undefined ? {} : { agent: agentActionFact(context, outcome) };
}
