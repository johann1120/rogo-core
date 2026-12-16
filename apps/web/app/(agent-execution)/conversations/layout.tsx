// The conversation window's own shell — deliberately OUTSIDE `(authed)` (02-base-conversation U4,
// as `sessions/[ticketId]` had it). Every window route shares it: `/conversations/<id>` and every
// Ask's opener, `/conversations/assist/<kind>/<subjectId>` (intake-reruns-and-ask-about-intake 4.7;
// the CR assistant's old `/conversations/cr-assist/<crId>` redirects there).
//
// A pop-out is one conversation and nothing else. Inheriting the app chrome put the full nav bar
// above it, which on a short window pushed the composer below the fold: you had to scroll a window
// you opened specifically to type into.
//
// Auth still applies — the page itself mints the token exactly as the CR detail page does, and the
// API rejects an unauthenticated socket regardless.

import type { ReactNode } from 'react';

export default function ConversationWindowLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <div className="h-dvh overflow-hidden bg-background">{children}</div>;
}
