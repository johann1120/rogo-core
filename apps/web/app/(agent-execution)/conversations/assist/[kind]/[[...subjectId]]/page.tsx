// Every Ask's opener (_plans/intake-reruns-and-ask-about-intake.md, 4.7; the CR assistant's before
// it, conversation-windows-and-detail-level 4.1): an Ask button opens this window straight from the
// click, before anyone knows which conversation it holds — `/conversations/assist/<kind>` for plain
// Ask, `/conversations/assist/<kind>/<subjectId>` for one about a subject. The page opens the
// person's Ask on the start, or finds the one they have open (`POST /api/assist`: the server's —
// the browser remembers nothing), and shows it as `/conversations/<id>` shows it: the registered
// view in the `window` placement. The view names the window by its conversation and puts
// `/conversations/<id>` in the address bar, so a second click, a reload or the dialog's ⧉ all land
// on one window per conversation.
//
// Plain Ask with several customers and none in `?customerId=` gets a picker instead (decision 3).
//
// The token is minted exactly as the conversation window mints it (bypass in dev, a fresh Auth0
// token otherwise).

import type { ConversationViewWire } from '@rogo/api-schemas';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';

import {
  AskCustomerPicker,
  pickableCustomersOf,
} from '@/agent-execution/components/assist/AskCustomerPicker';
import { askBody } from '@/agent-execution/components/assist/askClient';
import { type AskStart, askKindTitle, isAskKind } from '@/agent-execution/components/assist/askRef';
import { ConversationView } from '@/agent-execution/components/conversation/ConversationView';
import { conversationTitle } from '@/agent-execution/components/conversation/conversationViews';
import '@/agent-execution/components/conversation/registeredViews';
import { env } from '@/env';
import { pageAccessToken } from '@/organization/lib/pageAccessToken';
import { LoadError } from '@/shared/components/ui/load-error';
import { BrowserApiProvider } from '@/shared/lib/browserApi';
import { pageRead } from '@/shared/lib/pageRead';
import { serverFetch } from '@/shared/lib/serverFetch';

interface PageProps {
  readonly params: Promise<{ readonly kind: string; readonly subjectId?: readonly string[] }>;
  readonly searchParams: Promise<{ readonly customerId?: string | string[] }>;
}

// The start the address names; null for a kind no Ask starts from, or a path too long.
async function startOf({ params, searchParams }: PageProps): Promise<AskStart | null> {
  const { kind, subjectId } = await params;
  const { customerId } = await searchParams;
  if (!isAskKind(kind) || (subjectId?.length ?? 0) > 1) return null;
  const subject = subjectId?.[0];
  return {
    kind,
    ...(subject !== undefined && { subjectId: subject }),
    ...(typeof customerId === 'string' && { customerId }),
  };
}

// One open per request, shared by the metadata and the page.
const openAsk = cache((body: string) =>
  pageRead(serverFetch<{ data: ConversationViewWire }>('/api/assist', { method: 'POST', body })),
);

export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const start = await startOf(props);
  if (start === null) return { title: 'Ask' };
  const opened = await openAsk(askBody(start));
  return { title: opened.ok ? conversationTitle(opened.data.data) : askKindTitle(start.kind) };
}

export default async function AskOpenerPage(props: PageProps) {
  const start = await startOf(props);
  if (start === null) notFound();
  const opened = await openAsk(askBody(start));
  if (!opened.ok) {
    // Plain Ask with several customers and none picked: the person picks (decision 3).
    const customers = pickableCustomersOf(opened.error);
    if (customers !== null) return <AskCustomerPicker customers={customers} />;
    return <LoadError className="m-6" what="the assistant" error={opened.error} />;
  }
  const conversation = opened.data.data;
  // The dev person's bypass token on a bypass stack (12-authorize-by-permissions, A1).
  const accessToken = await pageAccessToken();

  return (
    <BrowserApiProvider apiUrl={env.apiUrl} accessToken={accessToken}>
      <ConversationView
        conversationId={conversation.id}
        purpose={conversation.purpose}
        placement="window"
        title={conversationTitle(conversation)}
      />
    </BrowserApiProvider>
  );
}
