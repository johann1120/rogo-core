// An Ask, from the browser (_plans/intake-reruns-and-ask-about-intake.md, 4.7): its open
// (`POST /api/assist` with the start); everything after is the base conversation's routes, and
// closing it is `POST /api/conversations/:id/close`.

import { type ConversationViewWire, conversationViewSchema } from '@rogo/api-schemas';

import { type BrowserApi, browserFetch } from '@/shared/lib/browserApi';

import type { AskStart } from './askRef';

// The start as the route takes it: only the fields it has.
export function askBody(start: AskStart): string {
  return JSON.stringify({
    kind: start.kind,
    ...(start.subjectId !== undefined && { subjectId: start.subjectId }),
    ...(start.customerId !== undefined && { customerId: start.customerId }),
    ...(start.firstAsk !== undefined && { firstAsk: start.firstAsk }),
  });
}

export async function openAsk(api: BrowserApi, start: AskStart): Promise<ConversationViewWire> {
  const envelope = await browserFetch<{ data: unknown }>(api, '/api/assist', {
    method: 'POST',
    body: askBody(start),
  });
  return conversationViewSchema.parse(envelope.data);
}

export async function closeConversation(api: BrowserApi, id: string): Promise<void> {
  await browserFetch<unknown>(api, `/api/conversations/${encodeURIComponent(id)}/close`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}
