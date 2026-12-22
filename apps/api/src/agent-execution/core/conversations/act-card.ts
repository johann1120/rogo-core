// An act through a conversation (_plans/mvp-rework/11-rogo-toolsets.md, "Act tools: the card", A2):
// the act tool's handler, once 12's guard has passed the call. One rule in a conversation — every
// act is a request and a card, whatever the policy says over HTTP (its word is shown on the card).
//
//   1. `act.request` files it: the shared preflight first (a call the HTTP interface would refuse
//      files nothing and shows nothing), then the approval request with `requestedBy`
//      `via:<conversationId>:<sub>` and the stored `via` (the conversation and the model). A repeat
//      of an identical call while it is pending is the same request, so the same card.
//   2. `approval.requested` into the session's stream: the card.
//   3. The wait, shown as waiting (`waitingOn` kind `approval`): `awaitDecision`, up to the first of
//      10 minutes, the request's expiry and the host's MCP client ceiling less a margin (dsh: 60 s).
//   4. The outcome to the model — done, not done (stale, failed), rejected, expired — and the
//      outcome marked told, so the next turn does not repeat it. Past the cap: `needs_approval`,
//      `pending: true`; the card stays live, and a later decision reaches the model in its next
//      turn's text (`ConversationApprovalCards.outcomeLines`).
//
// The handler never emits `approval.decided`: the approval service's terminal-status observer does,
// once, for every way a request is decided.

import { getApprovalService } from '../../../platform/core/agent-approvals/ApprovalService.js';
import type {
  CatalogActRequested,
  CatalogTool,
  ToolsetId,
} from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { PersonViaConversation } from '../../../shared/core/domain/actor.js';
import { findConversationApprovalCards } from '../ports/ConversationApprovalCards.port.js';
import type { SessionToolContext } from '../ports/session-tools.js';
import { outcomeWords } from './approval-cards.js';

// The longest a card's wait holds the model's tool call.
export const CARD_WAIT_MAX_MS = 10 * 60_000;
// What is left of the host's MCP client ceiling for the answer to travel back.
const CEILING_MARGIN_MS = 10_000;

export interface ActCardCall {
  readonly toolset: ToolsetId;
  readonly tool: CatalogTool;
  readonly caller: PersonViaConversation;
  // Checked and pinned by the guard (the customer filled in).
  readonly args: Record<string, unknown>;
  // The host's per-call context; absent (a direct call, a spec): filed, nothing waited on.
  readonly session?: SessionToolContext | undefined;
  // The wait's own cap; `CARD_WAIT_MAX_MS` by default.
  readonly waitMs?: number | undefined;
}

// How long this call waits for the person: the cap, the request's expiry, the host's ceiling.
export function cardWaitMs(
  requested: Pick<CatalogActRequested, 'expiresAt'>,
  session: Pick<SessionToolContext, 'callCeilingMs'> | undefined,
  cap: number = CARD_WAIT_MAX_MS,
  now: Date = new Date(),
): number {
  const untilExpiry = requested.expiresAt.getTime() - now.getTime();
  const ceiling =
    session?.callCeilingMs === undefined
      ? Number.POSITIVE_INFINITY
      : session.callCeilingMs - CEILING_MARGIN_MS;
  return Math.max(0, Math.min(cap, untilExpiry, ceiling));
}

function argsWithoutReason(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'reason'));
}

export async function actThroughCard(call: ActCardCall, viewer: Viewer): Promise<unknown> {
  const { tool, session } = call;
  const act = tool.act;
  if (act === undefined) throw new Error(`${tool.name} has no act handle`);
  // What the card shows is what was filed: the act may have reshaped the call (`filedArgs`).
  const { filedArgs, ...requested } = await act.request(call.caller, call.args, viewer);
  if (session === undefined) return requested;

  const reason = call.args['reason'];
  session.emitEvent({
    kind: 'approval.requested',
    actor: 'agent',
    refId: requested.requestId,
    requestId: requested.requestId,
    toolset: call.toolset,
    tool: tool.name,
    toolSays: requested.summary.slice(0, 4000),
    args: argsWithoutReason(filedArgs ?? call.args),
    reason: typeof reason === 'string' ? reason.slice(0, 4000) : '',
    policy: requested.policy.slice(0, 2000),
    ...(requested.preview !== undefined && { preview: requested.preview }),
  });
  const release = session.beginWaiting?.({ kind: 'approval', refId: requested.requestId });
  try {
    const decided = await getApprovalService().awaitDecision(requested.requestId, {
      maxMs: cardWaitMs(requested, session, call.waitMs),
    });
    if (decided === null || decided.status === 'pending' || decided.status === 'claimed') {
      return {
        status: 'needs_approval',
        pending: true,
        requestId: requested.requestId,
        summary: requested.summary,
        says:
          decided?.status === 'claimed'
            ? 'The person approved it and it is running; its outcome reaches you in a later turn.'
            : 'The person has not decided yet. The card stays open; its outcome reaches you in a later turn.',
      };
    }
    findConversationApprovalCards()?.told(decided.id);
    return {
      status: decided.status,
      requestId: decided.id,
      summary: requested.summary,
      says: `The person's decision: ${outcomeWords(decided)}.`,
      ...(decided.result !== null && { result: decided.result }),
    };
  } finally {
    release?.();
  }
}
