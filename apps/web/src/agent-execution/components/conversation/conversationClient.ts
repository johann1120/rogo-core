// The base conversation's routes, from the browser (_plans/mvp-rework/02-base-conversation.md, U2):
// one route set for every purpose, `/api/conversations/:id/…`. Read the conversation, send a
// message (its `localId` is the echo key the transcript returns as `clientId`), answer a question
// batch (no answers = skip), read the transcript, close. Every answer is parsed: what a hook holds
// is the wire as the schema says it is.

import {
  type AnswerOutcome,
  type ApprovalDecisionResult,
  type ApprovalRequestWire,
  answerOutcomeSchema,
  approvalDecisionResultSchema,
  approvalRequestWireSchema,
  type ConversationAccessWire,
  type ConversationAnswerBody,
  type ConversationMessageBody,
  type ConversationViewWire,
  conversationAccessSchema,
  conversationViewSchema,
  type DeliverOutcome,
  deliverOutcomeSchema,
  type SessionEvent,
} from '@rogo/api-schemas';

import type { FeatureSessionSource } from '@/agent-execution/components/agent-session/useSession';
import { type BrowserApi, browserFetch } from '@/shared/lib/browserApi';

interface Envelope<T> {
  readonly data: T;
}

const q = encodeURIComponent;

export async function fetchConversation(
  api: BrowserApi,
  id: string,
  signal?: AbortSignal,
): Promise<ConversationViewWire> {
  const envelope = await browserFetch<Envelope<unknown>>(
    api,
    `/api/conversations/${q(id)}`,
    signal === undefined ? {} : { signal },
  );
  return conversationViewSchema.parse(envelope.data);
}

// What this person may do here (12, A4): read, write, step in; the composer is read-only without
// `write`.
export async function fetchConversationAccess(
  api: BrowserApi,
  id: string,
  signal?: AbortSignal,
): Promise<ConversationAccessWire> {
  const envelope = await browserFetch<Envelope<unknown>>(
    api,
    `/api/conversations/${q(id)}/access`,
    signal === undefined ? {} : { signal },
  );
  return conversationAccessSchema.parse(envelope.data);
}

// 202 once the base has echoed it: `sent`, `held`, `reopening`, `duplicate`, …
export async function postConversationMessage(
  api: BrowserApi,
  id: string,
  body: ConversationMessageBody,
): Promise<DeliverOutcome> {
  const envelope = await browserFetch<Envelope<{ outcome: unknown }>>(
    api,
    `/api/conversations/${q(id)}/messages`,
    { method: 'POST', body: JSON.stringify(body) },
  );
  return deliverOutcomeSchema.parse(envelope.data.outcome);
}

export async function postConversationAnswers(
  api: BrowserApi,
  id: string,
  body: ConversationAnswerBody,
): Promise<AnswerOutcome> {
  const envelope = await browserFetch<Envelope<{ outcome: unknown }>>(
    api,
    `/api/conversations/${q(id)}/answers`,
    { method: 'POST', body: JSON.stringify(body) },
  );
  return answerOutcomeSchema.parse(envelope.data.outcome);
}

// The request behind an act's card, as it stands (11, "Act tools: the card"): read when the card
// mounts, so an expiry shows without an event.
export async function fetchApprovalRequest(
  api: BrowserApi,
  requestId: string,
  signal?: AbortSignal,
): Promise<ApprovalRequestWire> {
  const envelope = await browserFetch<Envelope<unknown>>(
    api,
    `/api/agent-approvals/${q(requestId)}`,
    signal === undefined ? {} : { signal },
  );
  return approvalRequestWireSchema.parse(envelope.data);
}

// A click on a card: the conversation's own route, which checks the request is this
// conversation's and that the clicker may make the call (12, B5), then decides it.
export async function postCardDecision(
  api: BrowserApi,
  conversationId: string,
  requestId: string,
  decision: 'approve' | 'reject',
): Promise<ApprovalDecisionResult> {
  const envelope = await browserFetch<Envelope<unknown>>(
    api,
    `/api/conversations/${q(conversationId)}/approvals/${q(requestId)}/${decision}`,
    { method: 'POST', body: JSON.stringify({}) },
  );
  return approvalDecisionResultSchema.parse(envelope.data);
}

async function fetchConversationEvents(
  api: BrowserApi,
  id: string,
  opts: { readonly limit: number; readonly since?: number | undefined },
): Promise<{ events: readonly SessionEvent[] }> {
  const query = new URLSearchParams({ limit: String(opts.limit) });
  if (opts.since !== undefined && opts.since > 0) query.set('since', String(opts.since));
  const envelope = await browserFetch<Envelope<{ events: SessionEvent[] }>>(
    api,
    `/api/conversations/${q(id)}/events?${query.toString()}`,
  );
  return { events: envelope.data.events };
}

// The conversation's session as `useSession` follows it: its room by the session key, its
// transcript through the conversation's own route.
export function conversationSessionSource(
  api: BrowserApi,
  conversation: { readonly id: string; readonly sessionKey: string },
): FeatureSessionSource {
  return {
    key: conversation.sessionKey,
    loadEvents: (opts) => fetchConversationEvents(api, conversation.id, opts),
  };
}

export async function undoConversationAct(
  api: BrowserApi,
  id: string,
  source: { refId: string; seq: number },
): Promise<void> {
  await browserFetch(api, `/api/conversations/${q(id)}/acts/undo`, {
    method: 'POST',
    body: JSON.stringify(source),
  });
}
export async function fetchCaptureDestinations(
  api: BrowserApi,
  id: string,
): Promise<readonly import('@rogo/api-schemas').ConversationCaptureDestination[]> {
  const response = await browserFetch<
    Envelope<readonly import('@rogo/api-schemas').ConversationCaptureDestination[]>
  >(api, `/api/conversations/${q(id)}/capture-destinations`);
  return response.data;
}
export async function captureConversationMessage(
  api: BrowserApi,
  id: string,
  source: { refId: string; seq: number; destinationId: string },
): Promise<void> {
  await browserFetch(api, `/api/conversations/${q(id)}/capture`, {
    method: 'POST',
    body: JSON.stringify(source),
  });
}
