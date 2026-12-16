// An act's card and its outcome, on the conversation's side (_plans/mvp-rework/11-rogo-toolsets.md,
// "Act tools: the card", A2–A3). The approval service decides a request; this says what that means
// to a conversation:
//
//   - `settled(request)`: the approval service's terminal-status observer. A request a person
//     through a conversation filed (`requestedBy` `via:<conversationId>:<sub>`) gets one
//     `approval.decided` in that conversation's transcript, whoever decided it and wherever (the
//     card, the approval page, expiry, recovery).
//   - `told(requestId)`: the act tool answered the model this request's outcome itself (the person
//     decided while the tool waited), so the next turn does not tell it again.
//   - `outcomeLines(conversationId, since)`: the outcomes of this conversation's requests decided
//     after `since` and not yet told — one line each, put before the next turn's text (and a
//     re-open's first message) by the base. The model reads a late decision from the store, so a
//     lost event still reaches it and no extra turn starts.
//
// Implemented in core (`core/conversations/approval-cards.ts`), registered from the composition
// root; the base finds it here.

import type { ApprovalRequest } from '../../../platform/core/agent-approvals/ApprovalRequests.port.js';

export interface ConversationApprovalCards {
  settled(request: ApprovalRequest): Promise<void>;
  told(requestId: string): void;
  outcomeLines(conversationId: string, since: Date | null): Promise<string[]>;
}

let _impl: ConversationApprovalCards | undefined;

export function registerConversationApprovalCards(impl: ConversationApprovalCards): void {
  _impl = impl;
}

// The registered one, or none (a spec, the worker): nothing is told, nothing added to a turn.
export function findConversationApprovalCards(): ConversationApprovalCards | undefined {
  return _impl;
}

export function resetConversationApprovalCards(): void {
  _impl = undefined;
}
