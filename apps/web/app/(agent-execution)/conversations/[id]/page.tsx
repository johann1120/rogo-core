// The window for one conversation (_plans/mvp-rework/02-base-conversation.md, U4;
// _plans/conversation-windows-and-detail-level.md, 3.3): keyed by the conversation's id, whatever
// its purpose. A real route, not a portal — it survives the opener reloading, works as a second tab
// and needs no shared React tree; the server's transcript is what both windows show, so they
// cannot drift.
//
// It renders the purpose's one registered view (`ConversationView` in the `window` placement), the
// same view its dock renders, so a window never shows less than the dock; a purpose with none is
// the base view. The view loads its own context from the conversation's ref. The `<title>` and the
// window's header are the registration's `title`; the conversation is read once for both
// (React `cache`).
//
// The token is minted exactly as the CR detail page mints it (bypass in dev, a fresh Auth0 token
// otherwise).

import type { ConversationViewWire } from '@rogo/api-schemas';
import type { Metadata } from 'next';
import { cache } from 'react';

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
  readonly params: Promise<{ readonly id: string }>;
}

// One read per request, shared by the metadata and the page.
const readConversation = cache((id: string) =>
  pageRead(
    serverFetch<{ data: ConversationViewWire }>(`/api/conversations/${encodeURIComponent(id)}`),
  ),
);

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { id } = await params;
  const read = await readConversation(id);
  return { title: read.ok ? conversationTitle(read.data.data) : 'Conversation' };
}

export default async function ConversationWindowPage({ params }: PageProps) {
  const { id } = await params;
  const read = await readConversation(id);
  if (!read.ok) return <LoadError className="m-6" what="this conversation" error={read.error} />;
  const conversation = read.data.data;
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
