'use client';

// A conversation by id, in a placement (_plans/conversation-windows-and-detail-level.md, 3.1–3.3):
// its purpose's one registered view (`conversationViews.ts`), or, for a purpose with none, the
// base view — the same `<Conversation>`. The window route renders it in the `window` placement,
// under the registration's title, so a chat's window shows what its dock shows; a dialog (the CR
// assistant's, when the browser blocks its window) renders it in the `dialog` placement.
//
// `registeredViews` is imported here for its registrations, so whatever renders this view has
// every purpose's view registered.

import { cn } from '@/shared/lib/utils';

import { Conversation } from './Conversation';
import { type ConversationPlacement, conversationViewOf } from './conversationViews';
import './registeredViews';
import { useConversation } from './useConversation';

export interface ConversationViewProps {
  readonly conversationId: string;
  readonly purpose: string;
  readonly placement: ConversationPlacement;
  // The window's header (the registration's title); a window only.
  readonly title?: string;
}

export function ConversationView({
  conversationId,
  purpose,
  placement,
  title,
}: ConversationViewProps) {
  const registered = conversationViewOf(purpose);
  const view =
    registered === undefined ? (
      <BaseConversationView conversationId={conversationId} placement={placement} />
    ) : (
      <registered.View conversationId={conversationId} placement={placement} />
    );
  if (placement !== 'window') return view;
  return (
    <div className="flex h-dvh flex-col gap-2 p-2" data-testid="conversation-window">
      {title === undefined ? null : (
        // Not a heading: the view under it may carry its page's own (intake's room).
        <header
          className="truncate px-1 text-sm font-medium"
          data-testid="conversation-window-title"
        >
          {title}
        </header>
      )}
      <div className="flex min-h-0 flex-1 flex-col">{view}</div>
    </div>
  );
}

// A purpose with no view of its own: the base conversation, read by its id.
function BaseConversationView({
  conversationId,
  placement,
}: {
  readonly conversationId: string;
  readonly placement: ConversationPlacement;
}) {
  const conversation = useConversation({ id: conversationId });
  return (
    <Conversation
      conversation={conversation}
      roleName="assistant"
      draftKey={conversationId}
      placement={placement}
      className={cn('rounded-lg border bg-card', placement === 'window' && 'min-h-0 flex-1')}
    />
  );
}
