// The old pop-out address for a CR step's session (02-base-conversation U4): the pop-out is keyed
// by conversation now, and a step's conversation id is its ticket id, so this only redirects.
// Kept so a window or a link from before still lands.

import { redirect } from 'next/navigation';

interface PageProps {
  readonly params: Promise<{ readonly ticketId: string }>;
}

export default async function SessionPopOutRedirect({ params }: PageProps): Promise<never> {
  const { ticketId } = await params;
  // `conversationPopOutPath` lives in a client module; a server page spells the path itself.
  redirect(`/conversations/${encodeURIComponent(ticketId)}`);
}
