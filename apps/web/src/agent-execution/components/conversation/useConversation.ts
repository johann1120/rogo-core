'use client';

// One hook for every chat on the base conversation (_plans/mvp-rework/02-base-conversation.md, U2):
// the follower (`useSession`, which follows the conversation's room and its transcript) plus what a
// person does in it — send, answer, retry — through the conversation's one route set, and the one
// live state (`liveStateOf`).
//
// - **Your message lands at once.** `send` puts the words in the thread before anything is asked of
//   the api, keyed by a `localId`; the server's echo carries it back as `clientId` and replaces the
//   row. The row is the hook's own until then, so it survives the conversation's first id (a target
//   chat opens its conversation on the first message).
// - **Never lost.** A message the api did not take stays in the thread, marked "Not sent", and
//   `retry(localId)` sends it again under the same `localId` (the base answers a repeat `duplicate`).
//   A purpose that delivers its own way (target chat opens the conversation first) passes
//   `deliver`; answering false means nothing was sent and the row goes.
// - **Answers** go to `/answers` with the batch's id; no answers skips the batch. A message typed
//   while a batch is open is the server's to hold, not the hook's.
// - **The key.** A purpose that knows its session key passes it (no extra request); otherwise the
//   conversation is read once for it. Ticket actions (`start`, `submit`, `cancel`) stay on
//   `useSession` until 03.

import type {
  ConversationAccessWire,
  ConversationViewWire,
  OwnerAnswerItemWire,
  SessionEvent,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  projectSession,
  type SessionProjection,
} from '@/agent-execution/components/agent-session/projection';
import { type SessionApi, useSession } from '@/agent-execution/components/agent-session/useSession';
import { useBrowserApi } from '@/shared/lib/browserApi';

import {
  conversationSessionSource,
  fetchConversation,
  fetchConversationAccess,
  postConversationAnswers,
  postConversationMessage,
} from './conversationClient';
import { type LiveState, liveStateOf } from './live-state';

// What a purpose's own delivery is handed: the message as the base route takes it.
export interface OutgoingMessage {
  readonly text: string;
  readonly localId: string;
  readonly attachmentIds?: readonly string[];
  readonly priority?: 'now' | 'next';
  readonly context?: unknown;
}

// True once the api has taken it; false when nothing was sent (the row goes). A throw is "Not sent".
export type Deliver = (message: OutgoingMessage) => Promise<boolean>;

export interface SendOptions {
  // The message's own id, kept across a reload or a second window (a step-in's outbox): the base
  // answers a repeat `duplicate`, so it is never a second message. A fresh one otherwise.
  readonly localId?: string;
  readonly attachmentIds?: readonly string[];
  readonly priority?: 'now' | 'next';
  readonly context?: unknown;
  readonly deliver?: Deliver;
}

export interface UseConversationArgs {
  // null = no conversation yet; sending needs a `deliver` that makes one.
  readonly id: string | null;
  // The session key when the purpose knows it; read from the conversation otherwise.
  readonly sessionKey?: string | null;
  // What the agent is called: "Starting the assistant again".
  readonly roleName?: string;
}

export interface ConversationApi {
  readonly customerId?: string | null;
  readonly id: string | null;
  readonly sessionKey: string | null;
  // Open or closed, as the conversation was read; null when it was not read (the purpose gave
  // its key) or not yet (03: a peek is writable only while its step's conversation is open).
  readonly state: 'open' | 'closed' | null;
  // What this person may do here (12, A4), read once per conversation and again when its state
  // changes; null until read (or when it could not be). `write: false` = the composer is read-only.
  readonly access?: ConversationAccessWire | null;
  // The follower: the transcript, the socket, the silence timer.
  readonly session: SessionApi;
  // The follower's projection with the person's messages on their way.
  readonly projection: SessionProjection;
  readonly liveState: LiveState;
  // Messages the api did not take, by `localId`, with why.
  readonly failed: ReadonlyMap<string, string>;
  readonly error: string | null;
  readonly send: (text: string, opts?: SendOptions) => Promise<boolean>;
  readonly answer: (
    batchRefId: string,
    answers: readonly OwnerAnswerItemWire[],
    skipReason?: string,
  ) => Promise<boolean>;
  readonly retry: (localId: string) => Promise<boolean>;
}

interface Outgoing {
  readonly localId: string;
  readonly text: string;
  readonly ts: string;
  readonly run: () => Promise<boolean>;
  readonly failed: string | null;
}

function rowOf(entry: Outgoing, key: string): SessionEvent {
  return {
    kind: 'owner.text',
    actor: 'owner',
    id: entry.localId,
    seq: 0,
    ticketId: key,
    turnId: 'pending',
    ts: entry.ts,
    text: entry.text,
    clientId: entry.localId,
  };
}

// The session key: given, or read from the conversation once per id, with its state.
function useSessionKey(
  id: string | null,
  given: string | null | undefined,
): { key: string | null; state: 'open' | 'closed' | null; customerId: string | null } {
  const api = useBrowserApi();
  const [read, setRead] = useState<{ id: string; view: ConversationViewWire } | null>(null);
  const known = given !== undefined;
  useEffect(() => {
    if (known || id === null) return;
    const controller = new AbortController();
    fetchConversation(api, id, controller.signal).then(
      (view) => {
        setRead({ id, view });
      },
      () => {
        // No key, no follow: the thread stays as it is.
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, id, known]);
  if (known) return { key: given, state: null, customerId: null };
  return read !== null && read.id === id
    ? { key: read.view.sessionKey, state: read.view.state, customerId: read.view.customerId }
    : { key: null, state: null, customerId: null };
}

// What the person may do in the conversation (12, A4): read once per id, and again when its state
// is read anew (a close takes the write away). A failed read leaves it null: the composer stays.
type ConversationState = 'open' | 'closed' | null;

function useAccess(id: string | null, state: ConversationState): ConversationAccessWire | null {
  const api = useBrowserApi();
  const [read, setRead] = useState<{ id: string; access: ConversationAccessWire } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `state` is the trigger — a conversation read anew (closed) is asked again
  useEffect(() => {
    if (id === null) return;
    const controller = new AbortController();
    fetchConversationAccess(api, id, controller.signal).then(
      (access) => {
        setRead({ id, access });
      },
      () => {
        // Not read: nothing is taken away.
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, id, state]);
  return read !== null && read.id === id ? read.access : null;
}

export function useConversation({
  id,
  sessionKey: givenKey,
  roleName,
}: UseConversationArgs): ConversationApi {
  const api = useBrowserApi();
  const { key: sessionKey, state, customerId } = useSessionKey(id, givenKey);
  const access = useAccess(id, state);
  const feature = useMemo(
    () =>
      id === null || sessionKey === null
        ? undefined
        : conversationSessionSource(api, { id, sessionKey }),
    [api, id, sessionKey],
  );
  const [accepted, setAccepted] = useState<{ id: string; clientId: string } | null>(null);
  const session = useSession({
    ...(accepted !== null && accepted.id === id && { acceptedClientId: accepted.clientId }),
    apiUrl: api.apiUrl,
    accessToken: api.accessToken,
    crId: '',
    ticketId: null,
    ...(feature !== undefined && { feature }),
  });

  const [outgoing, setOutgoing] = useState<readonly Outgoing[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Another conversation (not the first id of this one): what was on its way belonged to the last.
  const [heldId, setHeldId] = useState(id);
  if (heldId !== id) {
    setHeldId(id);
    if (heldId !== null) {
      setOutgoing([]);
      setAccepted(null);
      setError(null);
    }
  }

  const idRef = useRef(id);
  useEffect(() => {
    idRef.current = id;
  });

  // The rows the transcript has echoed are its own now (an entry stays in `outgoing`, unshown).
  const { events } = session;
  const echoed = useMemo(
    () =>
      new Set(
        events.flatMap((event) =>
          event.kind === 'owner.text' && event.clientId !== undefined && event.seq > 0
            ? [event.clientId]
            : [],
        ),
      ),
    [events],
  );
  const shown = useMemo(
    () => outgoing.filter((entry) => !echoed.has(entry.localId)),
    [outgoing, echoed],
  );

  const key = sessionKey ?? '';
  const projection = useMemo(
    () =>
      shown.length === 0
        ? session.projection
        : projectSession([...events, ...shown.map((entry) => rowOf(entry, key))]),
    [session.projection, events, shown, key],
  );

  const failed = useMemo(
    () =>
      new Map(
        shown.flatMap((entry) =>
          entry.failed === null ? [] : [[entry.localId, entry.failed] as const],
        ),
      ),
    [shown],
  );

  // Runs one message's delivery and records what became of it.
  const run = useCallback(async (entry: Outgoing): Promise<boolean> => {
    try {
      const taken = await entry.run();
      if (!taken) setOutgoing((list) => list.filter((e) => e.localId !== entry.localId));
      return taken;
    } catch (deliverError) {
      const reason = errorMessage(deliverError, '') || 'the api did not take it';
      setOutgoing((list) =>
        list.map((e) => (e.localId === entry.localId ? { ...e, failed: reason } : e)),
      );
      return false;
    }
  }, []);

  const send = useCallback(
    async (text: string, opts: SendOptions = {}): Promise<boolean> => {
      const trimmed = text.trim();
      if (trimmed === '') return false;
      const localId = opts.localId ?? `l-${crypto.randomUUID()}`;
      const message: OutgoingMessage = {
        text: trimmed,
        localId,
        ...(opts.attachmentIds !== undefined &&
          opts.attachmentIds.length > 0 && { attachmentIds: opts.attachmentIds }),
        ...(opts.priority !== undefined && { priority: opts.priority }),
        ...(opts.context !== undefined && { context: opts.context }),
      };
      const deliver: Deliver =
        opts.deliver ??
        (async (m) => {
          const to = idRef.current;
          if (to === null) throw new Error('there is no conversation yet');
          await postConversationMessage(api, to, {
            text: m.text,
            localId: m.localId,
            ...(m.attachmentIds !== undefined && { attachmentIds: [...m.attachmentIds] }),
            ...(m.priority !== undefined && { priority: m.priority }),
            ...(m.context !== undefined && { context: m.context }),
          });
          if (idRef.current === to) setAccepted({ id: to, clientId: m.localId });
          return true;
        });
      const entry: Outgoing = {
        localId,
        text: trimmed,
        ts: new Date().toISOString(),
        run: () => deliver(message),
        failed: null,
      };
      setError(null);
      // A given id sent again replaces its row (a "Not sent" one included), never doubles it.
      setOutgoing((list) => [...list.filter((e) => e.localId !== localId), entry]);
      return run(entry);
    },
    [api, run],
  );

  const retry = useCallback(
    async (localId: string): Promise<boolean> => {
      const entry = outgoing.find((e) => e.localId === localId);
      if (entry === undefined) return false;
      setOutgoing((list) => list.map((e) => (e.localId === localId ? { ...e, failed: null } : e)));
      return run(entry);
    },
    [outgoing, run],
  );

  const answer = useCallback(
    async (
      batchRefId: string,
      answers: readonly OwnerAnswerItemWire[],
      skipReason?: string,
    ): Promise<boolean> => {
      const to = idRef.current;
      if (to === null) return false;
      setError(null);
      try {
        await postConversationAnswers(api, to, {
          batchRefId,
          answers: [...answers],
          ...(skipReason !== undefined && { skipReason }),
        });
        return true;
      } catch (answerError) {
        setError(`Answers not sent: ${errorMessage(answerError, '') || 'the api did not take it'}`);
        return false;
      }
    },
    [api],
  );

  const liveState = liveStateOf(
    projection,
    session.pace,
    !session.reconnecting,
    roleName === undefined ? {} : { roleName },
  );

  return {
    id,
    customerId,
    sessionKey,
    state,
    access,
    session,
    projection,
    liveState,
    failed,
    error: error ?? session.error,
    send,
    answer,
    retry,
  };
}
