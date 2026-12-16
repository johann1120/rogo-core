'use client';

// A conversation's `ref`, read once by its id (_plans/conversation-windows-and-detail-level.md,
// 3.4): what a run's view and a copy's view load the rest of their context from — the change
// request, the record, the step-in — so a host passes the conversation id and nothing else.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { useEffect, useState } from 'react';

import { fetchConversation } from '@/agent-execution/components/conversation/conversationClient';
import { useBrowserApi } from '@/shared/lib/browserApi';

export type ConversationRefRead =
  | { readonly state: 'reading' }
  | { readonly state: 'read'; readonly ref: unknown }
  | { readonly state: 'failed'; readonly error: string };

interface Held {
  readonly conversationId: string;
  readonly read: ConversationRefRead;
}

export function useConversationRef(conversationId: string): ConversationRefRead {
  const api = useBrowserApi();
  const [held, setHeld] = useState<Held | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchConversation(api, conversationId, controller.signal).then(
      (conversation) => {
        setHeld({ conversationId, read: { state: 'read', ref: conversation.ref } });
      },
      (error_: unknown) => {
        if (controller.signal.aborted) return;
        const error = errorMessage(error_, 'The conversation could not be read');
        setHeld({ conversationId, read: { state: 'failed', error } });
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, conversationId]);

  // A read of another conversation (the id just changed) is not this one's.
  return held?.conversationId === conversationId ? held.read : { state: 'reading' };
}
