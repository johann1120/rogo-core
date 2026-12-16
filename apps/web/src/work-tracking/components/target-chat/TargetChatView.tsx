'use client';

// The `target_chat` purpose's registered view (_plans/conversation-windows-and-detail-level.md, 3.4;
// `targetChatView.registration.ts`): the same `<TargetChat>` the docked panel shows, rendered from
// the conversation's id alone, in the placement it is given — its window at `/conversations/<id>`
// (_plans/mvp-rework/02-base-conversation.md, U4) above all. Over the same conversation, so the dock
// and the window show one thread. It loads what the docked panel's host holds: the conversation
// read with its proposals (`/api/target-chats/<id>`, read again whenever a proposal or a decision
// lands) and the base conversation (`useConversation`). What it does not have — the form — it asks
// of the window that does (`formBridge.ts`): before each message, the form's unsaved state and
// descriptor; an accepted proposal goes back to the form to apply. With no form to answer, the
// thread stays and the composer gives way to "Open the form to keep talking". The pop-out is the
// base's, by `placement` (3.2): the view announces no window of its own.

import type { TargetChatWire, TargetProposalOutcome, TargetProposalWire } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useCallback, useEffect, useState } from 'react';

import type { ConversationViewProps } from '@/agent-execution/components/conversation/conversationViews';
import { useConversation } from '@/agent-execution/components/conversation/useConversation';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { cn } from '@/shared/lib/utils';

import { requestFormContext, sendFormApply } from './formBridge';
import { TargetChat } from './TargetChat';
import { decideTargetProposal, fetchTargetChat } from './targetChatClient';
import type { TargetChatApi } from './useTargetChat';

const FORM_CLOSED = 'Open the form to keep talking.';

// The conversation's read, again whenever a proposal or a decision lands in the transcript.
function proposalSignature(chat: ReturnType<typeof useConversation>): string {
  return chat.projection.items
    .flatMap((item) =>
      item.kind === 'proposal' ? [`${item.proposalId}:${String(item.decisions.length)}`] : [],
    )
    .join(',');
}

// The chat by its conversation's id: what `useTargetChat` holds for a docked panel, with the form
// asked over the bridge — `formOpen` says whether a form answered the last time it was asked.
export function useTargetChatById(id: string): TargetChatApi & { readonly formOpen: boolean } {
  const api = useBrowserApi();
  const [conversation, setConversation] = useState<TargetChatWire | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(true);
  const [sending, setSending] = useState(false);
  const base = useConversation({ id, sessionKey: conversation?.sessionKey ?? null });

  const signature = proposalSignature(base);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `signature` is the trigger — a proposal or a decision landing is what reads it again
  useEffect(() => {
    const controller = new AbortController();
    fetchTargetChat(api, id, controller.signal).then(
      (chat) => {
        setConversation(chat);
      },
      (readError: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(readError, '') || 'Not found.');
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, id, signature]);

  // Is the form there? Asked on open and whenever this window comes back into focus.
  useEffect(() => {
    let live = true;
    const probe = (): void => {
      void requestFormContext(id).then((context) => {
        if (live) setFormOpen(context !== null);
      });
    };
    probe();
    globalThis.addEventListener('focus', probe);
    return () => {
      live = false;
      globalThis.removeEventListener('focus', probe);
    };
  }, [id]);

  const send = useCallback(
    async (text: string, attachmentIds: readonly string[] = []): Promise<boolean> => {
      if (text.trim() === '' || sending) return false;
      setSending(true);
      setError(null);
      try {
        const context = await requestFormContext(id);
        if (context === null) {
          setFormOpen(false);
          return false;
        }
        setFormOpen(true);
        return await base.send(text, { attachmentIds, context });
      } finally {
        setSending(false);
      }
    },
    [id, sending, base],
  );

  const decide = useCallback(
    async (
      proposalId: string,
      field: string,
      outcome: TargetProposalOutcome,
      value?: unknown,
    ): Promise<TargetProposalWire | null> => {
      setError(null);
      try {
        if (outcome === 'accepted') await sendFormApply(id, proposalId, { [field]: value });
        const proposal = await decideTargetProposal(api, id, proposalId, {
          field,
          outcome,
          ...(value !== undefined && { value }),
        });
        return proposal;
      } catch (decideError) {
        setError(errorMessage(decideError, '') || 'The decision was not recorded.');
        return null;
      }
    },
    [api, id],
  );

  return {
    targetKey: id,
    conversation,
    base,
    session: base.session,
    proposals: conversation?.proposals ?? [],
    customerId: conversation?.customerId ?? null,
    sending,
    unavailable: false,
    unavailableReason: null,
    error,
    send,
    decide,
    close: () => Promise.resolve(),
    formOpen,
  };
}

export function TargetChatView({ conversationId, placement }: ConversationViewProps) {
  const chat = useTargetChatById(conversationId);
  return (
    <TargetChat
      chat={chat}
      placement={placement}
      // A window frames it; there it fills the frame.
      className={cn('rounded-lg border bg-card', placement === 'window' && 'min-h-0 flex-1')}
      composer={
        chat.formOpen ? undefined : (
          <p className="border-t p-3 text-muted-foreground text-sm" data-testid="form-closed">
            {FORM_CLOSED}
          </p>
        )
      }
    />
  );
}
