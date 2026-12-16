'use client';

// A conversation about one target, from the browser (_plans/target-chat-and-attachments.md, 5.1),
// as a purpose on the base conversation (_plans/mvp-rework/02-base-conversation.md, U3).
//
// - **Opened on the first message.** Nothing is asked of the api until the person says something:
//   then the conversation is opened and the message told. One the api refuses for want of an
//   assistant (`NO_AGENT`) makes `unavailable` true, and nothing more is sent.
// - **The base carries the message.** `base` is `useConversation` over the conversation: the
//   person's words show at once (keyed by `localId`), go through `/api/conversations/:id/messages`
//   with the target in `context`, and the echo replaces them; a message not taken stays, with
//   Retry. A parked session is the base's to re-open; the transcript keeps following.
// - **The target as it is now.** Each message carries the latest `state`, and the `descriptor`
//   when it changed since the last one sent, so the model always reads what the person sees.
// - **Proposals** come from the conversation read, which holds every one of them: when a proposal
//   or a decision lands in the transcript the read is made again, so a proposal older than the
//   transcript's window is still listed.
// - **Another target** (its type, ref or activity changed) is another conversation: the one held
//   is closed and the hook starts over. Unmounting leaves it open, for the host's `close` or the
//   idle sweep.
// - **The pop-out** (`/conversations/<id>`, 02 U4) has no form: while this hook holds a
//   conversation it answers the pop-out's `context-request` with the target as it is now, and
//   applies a proposal accepted there through the host's `apply` (`formBridge.ts`).

import type { TargetChatWire, TargetProposalOutcome, TargetProposalWire } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { SessionApi } from '@/agent-execution/components/agent-session/useSession';
import { postConversationMessage } from '@/agent-execution/components/conversation/conversationClient';
import {
  type ConversationApi,
  type OutgoingMessage,
  useConversation,
} from '@/agent-execution/components/conversation/useConversation';
import { BrowserApiError, useBrowserApi } from '@/shared/lib/browserApi';

import { useFormBridge } from './formBridge';
import {
  closeTargetChat,
  decideTargetProposal,
  fetchTargetChat,
  openTargetChat,
} from './targetChatClient';

export interface TargetChatOptions {
  readonly type: string;
  // What points at the target, in its type's shape.
  readonly ref: unknown;
  // The target as the person sees it now (a form's values).
  readonly state: unknown;
  // A target that takes one: its description (a form's descriptor).
  readonly descriptor?: unknown;
  readonly activity?: string;
  // The customer a file is stored under before the conversation exists (a form ref's own); the
  // conversation's own once it does.
  readonly customerId?: string | null;
  // Applies an accepted proposal's fields through the host's own write path, for a proposal
  // accepted in the pop-out; without it the pop-out's accept records the decision only.
  readonly apply?: (changes: Record<string, unknown>) => void | Promise<void>;
}

export interface TargetChatApi {
  // Names the target this hook talks about: its type, ref and activity.
  readonly targetKey: string;
  readonly conversation: TargetChatWire | null;
  // The base conversation: its thread, live state, send, answer and retry.
  readonly base: ConversationApi;
  // The base's follower, for what reads the transcript (the form binding's proposals).
  readonly session: SessionApi;
  readonly proposals: readonly TargetProposalWire[];
  readonly customerId: string | null;
  // A message is on its way to the api (the first one opens the conversation).
  readonly sending: boolean;
  // No assistant can hold this target's chat: none assigned, or one that cannot run as a session.
  readonly unavailable: boolean;
  // Why, as the api said it (it names the assigned agent and how it runs); null while available.
  readonly unavailableReason: string | null;
  readonly error: string | null;
  // False when nothing was taken: blank, one already on its way, no assistant, or refused.
  readonly send: (text: string, attachmentIds?: readonly string[]) => Promise<boolean>;
  // The proposal as it is after the decision; null when it was not taken.
  readonly decide: (
    proposalId: string,
    field: string,
    outcome: TargetProposalOutcome,
    value?: unknown,
  ) => Promise<TargetProposalWire | null>;
  readonly close: () => Promise<void>;
}

function refused(error: unknown, ...codes: string[]): boolean {
  return error instanceof BrowserApiError && codes.includes(error.code);
}

// What tells a proposal or a decision landed: one entry per proposal and its decision count, and
// one per decision on a proposal the window does not hold.
function proposalSignature(session: SessionApi): string {
  return session.projection.items
    .flatMap((item) => {
      if (item.kind === 'proposal') return [`${item.proposalId}:${String(item.decisions.length)}`];
      if (item.kind === 'system' && item.proposalId !== undefined) return [item.id];
      return [];
    })
    .join(',');
}

function withProposal(chat: TargetChatWire, proposal: TargetProposalWire): TargetChatWire {
  const known = chat.proposals.some((p) => p.id === proposal.id);
  return {
    ...chat,
    proposals: known
      ? chat.proposals.map((p) => (p.id === proposal.id ? proposal : p))
      : [...chat.proposals, proposal],
  };
}

export function useTargetChat({
  type,
  ref,
  state,
  descriptor,
  activity,
  customerId,
  apply,
}: TargetChatOptions): TargetChatApi {
  const api = useBrowserApi();
  const targetKey = JSON.stringify([type, ref, activity ?? null]);

  const [heldKey, setHeldKey] = useState(targetKey);
  const [conversation, setConversation] = useState<TargetChatWire | null>(null);
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null);
  const unavailable = unavailableReason !== null;
  const [error, setError] = useState<string | null>(null);
  // Another target: everything held was about the last one.
  if (heldKey !== targetKey) {
    setHeldKey(targetKey);
    setConversation(null);
    setUnavailableReason(null);
    setError(null);
  }

  // What async work checks before it writes back: the target it began for, the conversation
  // opened for it, the descriptor last sent to it, and whether a message is on its way.
  const held = useRef<{ key: string; id: string | null; descriptor: string | undefined }>({
    key: targetKey,
    id: null,
    descriptor: undefined,
  });
  const sendingRef = useRef(false);
  const [sending, setSending] = useState(false);
  const latest = useRef({ state, descriptor, type, ref, activity, conversation });
  useLayoutEffect(() => {
    latest.current = { state, descriptor, type, ref, activity, conversation };
  });

  // The conversation held for the last target is closed; nobody else has its id.
  useLayoutEffect(() => {
    const before = held.current;
    if (before.key === targetKey) return;
    if (before.id !== null) {
      closeTargetChat(api, before.id).catch(() => {
        // The idle sweep closes it.
      });
    }
    held.current = { key: targetKey, id: null, descriptor: undefined };
    sendingRef.current = false;
    setSending(false);
  }, [api, targetKey]);

  const conversationId = conversation?.id ?? null;
  const base = useConversation({
    id: conversationId,
    sessionKey: conversation?.sessionKey ?? null,
  });
  const { session } = base;

  // The pop-out asks this window for the target as it is, and hands back what it accepted.
  useFormBridge(conversationId, {
    context: () => {
      const now = latest.current;
      return {
        state: now.state,
        ...(now.descriptor !== undefined && { descriptor: now.descriptor }),
      };
    },
    apply: (changes) => {
      return apply?.(changes);
    },
  });

  // A proposal or a decision landed: read the conversation again for the proposals as stored.
  const signature = proposalSignature(session);
  useEffect(() => {
    if (conversationId === null || signature === '') return;
    const controller = new AbortController();
    fetchTargetChat(api, conversationId, controller.signal).then(
      (chat) => {
        if (held.current.id === chat.id) setConversation(chat);
      },
      () => {
        // The next proposal reads it again; the list keeps what it has.
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, conversationId, signature]);

  // Opens a conversation for the target `forKey` names; null when the target changed meanwhile.
  const openFor = useCallback(
    async (forKey: string): Promise<TargetChatWire | null> => {
      const now = latest.current;
      const opened = await openTargetChat(api, {
        type: now.type,
        ref: now.ref,
        state: now.state,
        ...(now.descriptor !== undefined && { descriptor: now.descriptor }),
        ...(now.activity !== undefined && { activity: now.activity }),
      });
      if (held.current.key !== forKey) {
        closeTargetChat(api, opened.id).catch(() => {
          // The idle sweep closes it.
        });
        return null;
      }
      held.current = {
        key: forKey,
        id: opened.id,
        descriptor: now.descriptor === undefined ? undefined : JSON.stringify(now.descriptor),
      };
      setConversation(opened);
      return opened;
    },
    [api],
  );

  // Tells one conversation, through the base's route: the words, the files, and the target as it
  // is now in `context` (the descriptor only when it changed since the last one sent).
  const tell = useCallback(
    async (id: string, message: OutgoingMessage): Promise<void> => {
      const now = latest.current;
      const described = now.descriptor === undefined ? undefined : JSON.stringify(now.descriptor);
      const changed = described !== undefined && described !== held.current.descriptor;
      await postConversationMessage(api, id, {
        text: message.text,
        localId: message.localId,
        context: { state: now.state, ...(changed && { descriptor: now.descriptor }) },
        ...(message.attachmentIds !== undefined && { attachmentIds: [...message.attachmentIds] }),
      });
      if (changed && held.current.id === id) held.current.descriptor = described;
    },
    [api],
  );

  // The conversation held, or one opened for it, told. One closed under it (the idle sweep) is
  // replaced by a new one, told once more. False when nothing was sent: the target changed, or
  // no assistant is assigned.
  const deliverFor = useCallback(
    (forKey: string) =>
      async (message: OutgoingMessage): Promise<boolean> => {
        try {
          const chat = latest.current.conversation ?? (await openFor(forKey));
          if (chat === null) return false;
          try {
            await tell(chat.id, message);
          } catch (error_) {
            if (!refused(error_, 'CLOSED', 'NOT_FOUND')) throw error_;
            const reopened = await openFor(forKey);
            if (reopened === null) return false;
            await tell(reopened.id, message);
          }
          return true;
        } catch (error_) {
          if (held.current.key !== forKey) return false;
          if (refused(error_, 'NO_AGENT')) {
            setUnavailableReason(errorMessage(error_, '') || 'No assistant is assigned.');
            return false;
          }
          setError(errorMessage(error_, '') || 'The message was not sent.');
          throw error_;
        }
      },
    [openFor, tell],
  );

  const send = useCallback(
    async (text: string, attachmentIds: readonly string[] = []): Promise<boolean> => {
      const trimmed = text.trim();
      if (trimmed === '' || sendingRef.current || unavailable) return false;
      const forKey = targetKey;
      sendingRef.current = true;
      setSending(true);
      setError(null);
      try {
        const taken = await base.send(trimmed, {
          attachmentIds,
          deliver: deliverFor(forKey),
        });
        return taken && held.current.key === forKey;
      } finally {
        if (held.current.key === forKey) {
          sendingRef.current = false;
          setSending(false);
        }
      }
    },
    [targetKey, unavailable, base, deliverFor],
  );

  const decide = useCallback(
    async (
      proposalId: string,
      field: string,
      outcome: TargetProposalOutcome,
      value?: unknown,
    ): Promise<TargetProposalWire | null> => {
      if (conversation === null) return null;
      const id = conversation.id;
      setError(null);
      try {
        const proposal = await decideTargetProposal(api, id, proposalId, {
          field,
          outcome,
          ...(value !== undefined && { value }),
        });
        if (held.current.id === id) {
          setConversation((chat) => (chat?.id === id ? withProposal(chat, proposal) : chat));
        }
        return proposal;
      } catch (error_) {
        if (held.current.id === id)
          setError(errorMessage(error_, '') || 'The decision was not recorded.');
        return null;
      }
    },
    [api, conversation],
  );

  const close = useCallback(async (): Promise<void> => {
    if (conversation === null) return;
    held.current = { ...held.current, id: null, descriptor: undefined };
    setConversation(null);
    try {
      await closeTargetChat(api, conversation.id);
    } catch {
      // The idle sweep closes it.
    }
  }, [api, conversation]);

  return {
    targetKey,
    conversation,
    base,
    session,
    proposals: conversation?.proposals ?? [],
    customerId: conversation?.customerId ?? customerId ?? null,
    sending,
    unavailable,
    unavailableReason,
    error,
    send,
    decide,
    close,
  };
}
