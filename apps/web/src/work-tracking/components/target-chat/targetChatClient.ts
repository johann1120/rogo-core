// The target chat api, from the browser (_plans/target-chat-and-attachments.md, 5.1): open a
// conversation about a target, read it with its proposals, decide a proposed field, close it. A
// message and the transcript go through the base conversation's routes (`conversationClient.ts`,
// 02-base-conversation U3). Every answer is parsed: what the hook holds is the wire as the schema
// says it is.

import {
  type TargetChatDecisionBody,
  type TargetChatOpenBody,
  type TargetChatWire,
  type TargetProposalWire,
  targetChatWireSchema,
  targetProposalWireSchema,
} from '@rogo/api-schemas';

import { type BrowserApi, browserFetch } from '@/shared/lib/browserApi';

interface Envelope<T> {
  readonly data: T;
}

const q = encodeURIComponent;

export async function openTargetChat(
  api: BrowserApi,
  body: TargetChatOpenBody,
): Promise<TargetChatWire> {
  const envelope = await browserFetch<Envelope<unknown>>(api, '/api/target-chats', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return targetChatWireSchema.parse(envelope.data);
}

export async function fetchTargetChat(
  api: BrowserApi,
  id: string,
  signal?: AbortSignal,
): Promise<TargetChatWire> {
  const envelope = await browserFetch<Envelope<unknown>>(
    api,
    `/api/target-chats/${q(id)}`,
    signal === undefined ? {} : { signal },
  );
  return targetChatWireSchema.parse(envelope.data);
}

export async function decideTargetProposal(
  api: BrowserApi,
  id: string,
  proposalId: string,
  body: TargetChatDecisionBody,
): Promise<TargetProposalWire> {
  const envelope = await browserFetch<Envelope<unknown>>(
    api,
    `/api/target-chats/${q(id)}/proposals/${q(proposalId)}/decisions`,
    { method: 'POST', body: JSON.stringify(body) },
  );
  return targetProposalWireSchema.parse(envelope.data);
}

// True when this call closed it; false when it was closed already.
export async function closeTargetChat(api: BrowserApi, id: string): Promise<boolean> {
  const envelope = await browserFetch<Envelope<{ closed: boolean }>>(
    api,
    `/api/target-chats/${q(id)}`,
    { method: 'DELETE' },
  );
  return envelope.data.closed;
}
