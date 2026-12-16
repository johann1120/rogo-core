// The web's conversation-view registry (_plans/conversation-windows-and-detail-level.md, 3.1): the
// counterpart, for views, of the purpose-event registry (`purposeEvents.ts`). Each purpose
// registers the ONE view that renders its chat — docked on a page, in a dialog, or in its own
// window — so a chat's window shows what its dock shows.
//
// - `View` renders the purpose's chat from `{ conversationId, placement }` alone: it loads its own
//   context from the conversation's ref, and passes `placement` to the base `<Conversation>`,
//   which owns the pop-out by it (⧉ docked and in a dialog, the window's announcement in one).
// - `title(conversation)` names it: the window's `<title>` and header.
// - `tools` is how the purpose treats tool calls (`<Conversation tools>`): its view passes the same.
//
// Registered at module load by the purpose's own web code (`registeredViews.ts` loads each), as
// `purposeEvents.ts` is. Not a client module: the window's server page reads `title` and renders
// `View` (a client component) through it. An unregistered purpose renders the base view
// (`ConversationView`).

import type { ConversationViewWire } from '@rogo/api-schemas';
import type { ComponentType } from 'react';

// Where a chat is shown: on its page, in a dialog over it, or in its own window.
export type ConversationPlacement = 'dock' | 'dialog' | 'window';

// How a chat treats tool calls: follows the person's detail level, or shows none.
export type ConversationTools = 'level' | 'hidden';

export interface ConversationViewProps {
  readonly conversationId: string;
  readonly placement: ConversationPlacement;
}

export interface ConversationViewRegistration {
  readonly View: ComponentType<ConversationViewProps>;
  readonly title: (conversation: ConversationViewWire) => string;
  readonly tools: ConversationTools;
}

const registry = new Map<string, ConversationViewRegistration>();

// Registers a purpose's one view; returns the call that takes it away again. A second
// registration of the same purpose replaces the first.
export function registerConversationView(
  purpose: string,
  registration: ConversationViewRegistration,
): () => void {
  registry.set(purpose, registration);
  return () => {
    if (registry.get(purpose) === registration) registry.delete(purpose);
  };
}

// The view registered for a purpose, if any.
export function conversationViewOf(purpose: string): ConversationViewRegistration | undefined {
  return registry.get(purpose);
}

// What a chat with no view of its own is called.
export const BASE_TITLE = 'Conversation';

// The title a conversation's window carries: its purpose's, else the base's.
export function conversationTitle(conversation: ConversationViewWire): string {
  return conversationViewOf(conversation.purpose)?.title(conversation) ?? BASE_TITLE;
}
