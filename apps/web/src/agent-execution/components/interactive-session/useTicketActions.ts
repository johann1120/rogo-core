'use client';

// A CR step's ticket actions (_plans/mvp-rework/03-move-chats-onto-base.md, 3.1): start, submit and
// cancel, over the ticket's own routes, kept out of the conversation's follower (`useSession`).
// The conversation itself — following it, sending, answering — is `useConversation`'s; nothing
// here re-opens a session: a message to a parked step re-opens it on the server.
//
// - `start` opens the step's session (idempotent: one already open is the normal case — a reload,
//   a second tab).
// - `submit` delivers the verdict; it ends the conversation (the ticket resolves). It throws, so a
//   caller keeps the step open on a refusal; the reason is `error`.
// - `cancel` closes the session and leaves the ticket pending: the conversation stays open, and
//   the next message starts it again, fresh.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { useCallback, useState } from 'react';

import {
  cancelSession,
  type SubmitOutcome,
  startSession,
  submitSession,
} from '../../lib/agentSessionClient';

export interface TicketActionsArgs {
  readonly apiUrl: string;
  readonly accessToken: string;
  readonly crId: string;
  readonly ticketId: string;
}

export interface TicketActions {
  // This view has started (or found) the step's session.
  readonly started: boolean;
  // An action is in flight.
  readonly busy: boolean;
  readonly error: string | null;
  readonly start: () => Promise<void>;
  readonly submit: (outcome: SubmitOutcome, comments?: string) => Promise<void>;
  readonly cancel: () => Promise<void>;
}

export function useTicketActions({
  apiUrl,
  accessToken,
  crId,
  ticketId,
}: TicketActionsArgs): TicketActions {
  const [started, setStarted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = useCallback(async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await startSession(apiUrl, accessToken, crId, ticketId);
      setStarted(true);
    } catch (startError) {
      // Another tab (or the server) already opened it: joining it is what the person wants.
      if (startError instanceof Error && startError.message.includes('SESSION_ALREADY_OPEN')) {
        setStarted(true);
      } else {
        setError(errorMessage(startError, '') || 'start failed');
      }
    } finally {
      setBusy(false);
    }
  }, [apiUrl, accessToken, crId, ticketId]);

  const submit = useCallback(
    async (outcome: SubmitOutcome, comments?: string): Promise<void> => {
      setBusy(true);
      setError(null);
      try {
        await submitSession(apiUrl, accessToken, crId, ticketId, outcome, comments);
      } catch (submitError) {
        setError(errorMessage(submitError, '') || 'submit failed');
        throw submitError;
      } finally {
        setBusy(false);
      }
    },
    [apiUrl, accessToken, crId, ticketId],
  );

  const cancel = useCallback(async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await cancelSession(apiUrl, accessToken, crId, ticketId);
    } catch (cancelError) {
      setError(errorMessage(cancelError, '') || 'cancel failed');
    } finally {
      setBusy(false);
    }
  }, [apiUrl, accessToken, crId, ticketId]);

  return { started, busy, error, start, submit, cancel };
}
