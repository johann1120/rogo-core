'use client';

// The state source for a conversation's follower (`_plans/agent-session`, Phase B;
// `useConversation` wraps it for every chat on the base).
//
// One list of events, one projection. The hook's whole job is to keep that
// list correct across the three ways it grows:
//
//   1. **A fresh mount** loads the trailing window over REST, so a reload — or
//      a second tab, or the read-only CR page long after approval — shows the
//      same conversation as the tab that was there when it happened.
//   2. **The live socket** appends. Every event carries a stable `id` and a
//      monotonic `seq`, so a catch-up that overlaps the live stream dedupes
//      instead of doubling the transcript.
//   3. **The composer** appends an optimistic row so typing is visibly
//      instant; it carries a `clientId` and is dropped the moment the server's
//      own `owner.text` echo arrives under that id.
//
// What it deliberately does NOT do: interpret events. Everything the UI reads
// comes from `projectSession`, which is pure and tested on its own.
//
// It follows through the tab's counted subscriptions (`sessionSubscriptions.ts`, 02 S3): two
// views of one key share the room, and one leaving never deafens the other. It follows while the
// conversation is open, whatever the session does (02 S2): a feature's key from mount, a ticket's
// while its conversation is open (`GET /api/conversations/:id`). It steers only once the join is
// acknowledged, and reads what it missed whenever the room is ready.
//
// It is a follower only (_plans/mvp-rework/03-move-chats-onto-base.md, 3.1): a ticket's actions —
// start, submit, cancel — are `useTicketActions`', and nothing here re-opens a session. A message
// to a parked or stopped session goes as it is: the base conversation re-opens it on the server.

import type { SessionEvent } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { getSocket } from '../../../shared/lib/socketClient';
import { getConversationState, getSessionEvents } from '../../lib/agentSessionClient';

import { restoreComposerDraft } from './composerDraft';
import { projectSession, type SessionProjection } from './projection';
import { type SessionSubscription, subscribeSession } from './sessionSubscriptions';

// How much of the transcript a fresh mount pulls. Matches the socket's join
// tail, so REST-first and socket-first paints agree.
const MOUNT_TAIL = 200;

// How long the session may stay silent before the UI says so. Long enough
// that a slow sweep never trips it; short enough that nobody stares at a
// spinner. Two thresholds: amber, then "not responding".
const SLOW_MS = 10_000;
const STALL_MS = 60_000;

// The statuses under which the silence timer runs (02 S3): the agent is on its turn. `idle`,
// `paused`, `waiting_owner`, a terminal and no status yet stop it — after a reply the session is
// quiet because it is the person's turn, not because it hangs.
const PACED_STATUSES: ReadonlySet<SessionProjection['status']> = new Set([
  'received',
  'reopening',
  'started',
  'thinking',
  'streaming',
  'resumed',
]);

// A feature's hosted session (stage 2, chunk 4f): known by its key
// (`cr-intake:<id>`), its transcript read through the feature's own route, and
// joined on open — the feature opened it, not this browser. What the person
// does in it (answers, messages) goes through the feature's routes, which
// record it; this hook only follows the conversation.
export interface FeatureSessionSource {
  readonly key: string;
  // `since`: only events after that seq (the gap a live stream left, 04-join-any-session).
  readonly loadEvents: (opts: {
    limit: number;
    since?: number;
  }) => Promise<{ events: readonly SessionEvent[] }>;
}

export interface UseSessionArgs {
  readonly apiUrl: string;
  readonly accessToken: string;
  readonly crId: string;
  // null = no ticket yet (the intake surface mounts before the workflow has
  // created one); every effect and callback no-ops until it exists. Ignored
  // for a feature's session.
  readonly ticketId: string | null;
  readonly feature?: FeatureSessionSource;
  readonly acceptedClientId?: string;
}

export interface SessionApi {
  readonly projection: SessionProjection;
  // The events the projection folds, optimistic rows included (02 U2: the base conversation adds
  // its own rows on their way to them).
  readonly events: readonly SessionEvent[];
  // It follows the conversation's room (a feature's key from mount, a ticket's while it is open).
  readonly started: boolean;
  readonly connected: boolean;
  // The socket dropped while the session is still live — sends are held.
  readonly reconnecting: boolean;
  // The session is over and nothing has opened it since (a later status clears the projection's
  // terminal).
  readonly stopped: boolean;
  readonly error: string | null;
  // Derived from silence, not reported by the server: 'slow' after 10s,
  // 'stalled' after 60s of nothing while the agent is supposed to be working.
  readonly pace: 'idle' | 'working' | 'slow' | 'stalled';
  // False when the session refused it (ended, or no ticket) — the composer
  // keeps the draft rather than swallowing what someone typed.
  readonly send: (text: string, priority?: 'now' | 'next') => boolean;
  // Shows the person's words at once under their echo key; the server's `owner.text` with that
  // `clientId` replaces the row (02's follower interface).
  readonly appendOptimistic: (localId: string, text: string) => void;
  readonly answerQuestion: (
    questionBatchId: string,
    questionId: string,
    answer: { optionId?: string; text?: string },
  ) => void;
  // A whole batch in one message: one `owner.answer` row in the thread.
  readonly answerQuestions: (
    questionBatchId: string,
    answers: readonly { questionId: string; optionId?: string; text?: string }[],
  ) => void;
  readonly answerPermission: (refId: string, decision: 'allow' | 'deny') => void;
  readonly interrupt: () => void;
}

// Merge new events into the list, deduped by id, replacing any optimistic row
// whose echo has arrived. Exported and pure so the rule is tested directly —
// it is the part that goes wrong, and "the message appeared twice" is not a
// bug anyone should have to reproduce in a browser to find.
//
// A catch-up that overlaps the live stream is NORMAL (the socket joins, the
// REST tail lands late) and every event is byte-identical on both paths, so
// `id` is the whole dedup rule. Returns the SAME array when nothing changed,
// so a redundant catch-up costs no render.
export function appendEvents(
  current: readonly SessionEvent[],
  incoming: readonly SessionEvent[],
): readonly SessionEvent[] {
  const seen = new Set(current.map((event) => event.id));
  const echoedClientIds = new Set(
    incoming.flatMap((event) =>
      event.kind === 'owner.text' && event.clientId !== undefined ? [event.clientId] : [],
    ),
  );
  const kept = current.filter(
    (event) =>
      !(
        event.kind === 'owner.text' &&
        event.seq === 0 &&
        event.clientId !== undefined &&
        echoedClientIds.has(event.clientId)
      ),
  );
  // `seen` grows as it goes: a batch can carry one event twice (a missed-events read that already
  // holds the live event it was asked for, appended after it).
  const fresh = incoming.filter((event) => {
    if (seen.has(event.id)) return false;
    seen.add(event.id);
    return true;
  });
  return fresh.length === 0 && kept.length === current.length ? current : [...kept, ...fresh];
}

function withoutRow(events: readonly SessionEvent[], id: string): readonly SessionEvent[] {
  return events.filter((event) => event.id !== id);
}

export function useSession({
  apiUrl,
  accessToken,
  crId,
  ticketId: ticketArg,
  acceptedClientId,
  feature,
}: UseSessionArgs): SessionApi {
  // A feature's session is known by its key; the room and the log are keyed
  // the same way (chunk 4b).
  const ticketId = feature?.key ?? ticketArg;
  const loadFeatureEvents = feature?.loadEvents;
  const [events, setEvents] = useState<readonly SessionEvent[]>([]);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const projection = useMemo(() => projectSession(events), [events]);

  // A feature's session followed under a new key (a target chat opened on its first message, or
  // another conversation in the same place) starts over: that key's transcript alone, followed.
  // Adjusted during render, as a prop change is; only a feature's key does this.
  const [followedKey, setFollowedKey] = useState(feature?.key);
  if (feature?.key !== followedKey) {
    setFollowedKey(feature?.key);
    setEvents([]);
  }

  // A later status clears the projection's terminal, so a re-opened session is live again.
  const terminal = projection.ended || projection.errorReason !== null;

  // The cursor a (re)join sends — read at call time, inside the subscription's
  // callbacks, never at the moment the effect last ran.
  const getLastSeq = useEffectEvent(() => projection.lastSeq);

  const append = useCallback((incoming: readonly SessionEvent[]): void => {
    if (incoming.length === 0) return;
    setEvents((current) => appendEvents(current, incoming));
  }, []);

  // ── First paint: the persisted transcript ────────────────────────────────
  // Not gated on `started`. The log is a durable server artifact — it does not
  // belong to this browser's session, and a CR parked on "waiting for you"
  // must show what was said without anyone pressing start.
  useEffect(() => {
    if (ticketId === null) return;
    let cancelled = false;
    const load =
      loadFeatureEvents === undefined
        ? getSessionEvents(apiUrl, accessToken, crId, ticketId, { limit: MOUNT_TAIL })
        : loadFeatureEvents({ limit: MOUNT_TAIL });
    void load
      .then((page) => {
        if (!cancelled) append(page.events);
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setError(errorMessage(loadError, 'transcript load failed'));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [apiUrl, accessToken, crId, ticketId, append, loadFeatureEvents]);

  // ── Is a ticket's conversation open? ────────────────────────────────────
  // Only a ticket's key asks (`cr_step` answers from the ticket): a view that never started the
  // session — the peek, a pop-out — follows it live while the ticket is pending. A feature's key
  // follows from mount and asks nothing (02 S3: no extra request for target chat, intake, retro).
  const ticketKey = feature === undefined ? ticketArg : null;
  const [openTicket, setOpenTicket] = useState<string | null>(null);
  useEffect(() => {
    if (ticketKey === null) return;
    let cancelled = false;
    getConversationState(apiUrl, accessToken, ticketKey).then(
      (state) => {
        if (!cancelled) setOpenTicket(state === 'open' ? ticketKey : null);
      },
      () => {
        // Unknown: follow only once this view starts it, as before.
        if (!cancelled) setOpenTicket(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [apiUrl, accessToken, ticketKey]);
  const conversationOpen =
    feature !== undefined || (ticketKey !== null && openTicket === ticketKey);

  // Follow while the conversation is open, whatever its session does (02 S2).
  const following = ticketId !== null && conversationOpen;

  // ── Live stream ──────────────────────────────────────────────────────────
  const subscriptionRef = useRef<SessionSubscription | null>(null);

  // What the stream did not bring, read over REST and merged (deduped by id): the events after
  // `since` (none yet: the tail). Asked whenever the room is ready (the first join, each
  // reconnect), and when a live event skips past the next seq (04-join-any-session: a relay may
  // drop a message; the row is stored) — then that event is `live`, appended after what the read
  // brought so the thread stays in order, or alone when the read fails.
  const readMissed = useEffectEvent((since: number, live?: SessionEvent): void => {
    if (ticketId === null) return;
    const opts = { ...(since > 0 && { since }), limit: MOUNT_TAIL };
    const load =
      loadFeatureEvents === undefined
        ? getSessionEvents(apiUrl, accessToken, crId, ticketId, opts)
        : loadFeatureEvents(opts);
    const tail = live === undefined ? [] : [live];
    load.then(
      (page) => {
        append([...page.events, ...tail]);
      },
      () => {
        // The next ready, or the next gap, catches the rest up.
        append(tail);
      },
    );
  });

  useEffect(() => {
    // `following` already says the key is known.
    if (!following) return;
    const subscription = subscribeSession(getSocket(apiUrl, accessToken), ticketId, {
      onEvent: (event) => {
        const lastSeq = getLastSeq();
        if (lastSeq > 0 && event.seq > lastSeq + 1) {
          readMissed(lastSeq, event);
          return;
        }
        append([event]);
      },
      onReady: () => {
        readMissed(getLastSeq());
      },
      onConnection: setConnected,
      lastSeq: () => getLastSeq(),
    });
    subscriptionRef.current = subscription;
    return () => {
      if (subscriptionRef.current === subscription) subscriptionRef.current = null;
      subscription.release();
      setConnected(false);
    };
  }, [following, apiUrl, accessToken, ticketId, append]);

  // ── Pace ─────────────────────────────────────────────────────────────────
  // A session can stop producing events without ever reaching a terminal
  // state: the socket dies quietly, the server-side session is gone. Silence
  // is the only signal available, and it is counted only while the agent is on
  // its turn — never while it waits on the human, and never after its `idle`.
  //
  // `silence` holds the timer's verdict tagged with what it was for, so a pace
  // set for a past `events` array never lingers once new events land. `pace`
  // itself is derived, not stored — the effect only arms timers.
  const [silence, setSilence] = useState<{
    for: readonly SessionEvent[];
    level: 'slow' | 'stalled';
  } | null>(null);
  const awaitingHuman = projection.waitingOn.length > 0;
  const toolRunning = projection.items.some(
    (item) => item.kind === 'tool' && item.state === 'running',
  );
  const onItsTurn = PACED_STATUSES.has(projection.status) || toolRunning;
  const working = following && !terminal && !awaitingHuman && onItsTurn;
  const [recoveryError, setRecoveryError] = useState<{ key: string; message: string } | null>(null);
  const awaitingEcho =
    acceptedClientId !== undefined &&
    !events.some((event) => event.kind === 'owner.text' && event.clientId === acceptedClientId);
  const last = events.at(-1);
  const awaitingStatus = last?.kind === 'owner.text' && last.seq > 0;
  useEffect(() => {
    if (!following || !loadFeatureEvents || acceptedClientId === undefined) return;
    if (!(awaitingEcho || awaitingStatus || working)) return;
    let cancelled = false;
    const since = projection.lastSeq;
    const recover = async () => {
      try {
        const page = await loadFeatureEvents({ limit: MOUNT_TAIL, ...(since > 0 && { since }) });
        if (cancelled) return;
        setRecoveryError(null);
        if (page.events.some((event) => event.seq > since)) {
          append(page.events);
          subscriptionRef.current?.rejoin();
        }
      } catch (error_) {
        if (!cancelled)
          setRecoveryError({
            key: ticketId,
            message: errorMessage(error_, 'transcript load failed'),
          });
      }
      if (!cancelled) timer = setTimeout(() => void recover(), SLOW_MS);
    };
    let timer = setTimeout(() => void recover(), awaitingEcho || awaitingStatus ? 1500 : SLOW_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    following,
    ticketId,
    loadFeatureEvents,
    acceptedClientId,
    awaitingEcho,
    awaitingStatus,
    working,
    projection.lastSeq,
    append,
  ]);
  let pace: SessionApi['pace'] = 'idle';
  if (working) {
    pace = silence?.for === events ? silence.level : 'working';
  }
  useEffect(() => {
    if (!working) return;
    const slow = setTimeout(() => {
      setSilence({ for: events, level: 'slow' });
    }, SLOW_MS);
    const stalled = setTimeout(() => {
      setSilence({ for: events, level: 'stalled' });
    }, STALL_MS);
    return () => {
      clearTimeout(slow);
      clearTimeout(stalled);
    };
  }, [events, working]);

  // ── Actions ──────────────────────────────────────────────────────────────

  // `send` reads the cursor through this ref rather than its deps — recreating it on every state
  // tick would recreate the composer's `onSend` prop just as often. `useEffectEvent` cannot help
  // here (it may only be called from an Effect or another Effect Event), so the ref is kept
  // current after every commit.
  const sendStateRef = useRef({ lastSeq: projection.lastSeq });
  useEffect(() => {
    sendStateRef.current = { lastSeq: projection.lastSeq };
  });

  // Every steering message goes through the key's subscription, once the join is acknowledged.
  // Not following yet (a re-open whose follow has not mounted): the room is held for this one.
  const steer = useCallback(
    async (message: Record<string, unknown>): Promise<void> => {
      if (ticketId === null) return;
      const held = subscriptionRef.current;
      if (held !== null) {
        await held.steer(message);
        return;
      }
      const once = subscribeSession(getSocket(apiUrl, accessToken), ticketId, {
        onEvent: (event) => {
          append([event]);
        },
        lastSeq: () => sendStateRef.current.lastSeq,
      });
      await once.steer(message).then(
        () => {
          once.release();
        },
        (steerError: unknown) => {
          once.release();
          throw steerError;
        },
      );
    },
    [apiUrl, accessToken, ticketId, append],
  );

  const failed = useCallback((action: string, steerError: unknown): void => {
    const reason = errorMessage(steerError, 'the session did not take it');
    setError(`${action}: ${reason}`);
  }, []);

  // A message the session did not take: its row goes, its words go back into the composer.
  const unsent = useCallback(
    (key: string, clientId: string, text: string, steerError: unknown): void => {
      setEvents((current) => withoutRow(current, clientId));
      restoreComposerDraft(key, text);
      failed('Not sent', steerError);
    },
    [failed],
  );

  const appendOptimistic = useCallback(
    (localId: string, text: string): void => {
      if (ticketId === null) return;
      // seq 0 marks it as not-yet-in-the-log; the server's echo under the same clientId replaces it.
      append([
        {
          kind: 'owner.text',
          actor: 'owner',
          id: localId,
          seq: 0,
          ticketId,
          turnId: 'pending',
          ts: new Date().toISOString(),
          text,
          clientId: localId,
        },
      ]);
    },
    [ticketId, append],
  );

  const send = useCallback(
    (text: string, priority?: 'now' | 'next'): boolean => {
      const trimmed = text.trim();
      if (trimmed === '' || ticketId === null) return false;
      // The session is ALWAYS reachable: a message to one that stopped (ended, errored,
      // idle-reclaimed) goes through the base conversation, which re-opens it on the server.
      // Correlates the optimistic row with the server's echo. Uniqueness is
      // all it needs, and `randomUUID` gives that without a PRNG.
      const clientId = `c-${crypto.randomUUID()}`;
      // Optimistic row FIRST — the point of the whole plan is that typing
      // visibly does something.
      appendOptimistic(clientId, trimmed);
      const sent = steer({
        kind: 'user_message',
        text: trimmed,
        clientId,
        ...(priority !== undefined && { priority }),
      });
      // Not sent (the join was refused, or never came back): the row goes, the words go back
      // into the composer, and the reason is shown.
      sent.catch((steerError: unknown) => {
        unsent(ticketId, clientId, trimmed, steerError);
      });
      return true;
    },
    [ticketId, appendOptimistic, steer, unsent],
  );

  const answerQuestion = useCallback(
    (
      questionBatchId: string,
      questionId: string,
      answer: { optionId?: string; text?: string },
    ): void => {
      if (ticketId === null) return;
      // No optimistic row: the server writes `owner.answer` and echoes it, and
      // it is the server that knows whether the batch is now complete.
      steer({
        kind: 'owner_answer',
        toolUseId: questionBatchId,
        answers: [{ questionId, ...answer }],
      }).catch((steerError: unknown) => {
        failed('Answer not sent', steerError);
      });
    },
    [ticketId, steer, failed],
  );

  const answerQuestions = useCallback(
    (
      questionBatchId: string,
      answers: readonly { questionId: string; optionId?: string; text?: string }[],
    ): void => {
      if (ticketId === null || answers.length === 0) return;
      steer({ kind: 'owner_answer', toolUseId: questionBatchId, answers }).catch(
        (steerError: unknown) => {
          failed('Answers not sent', steerError);
        },
      );
    },
    [ticketId, steer, failed],
  );

  const answerPermission = useCallback(
    (refId: string, decision: 'allow' | 'deny'): void => {
      if (ticketId === null) return;
      steer({ kind: 'permission', toolUseId: refId, decision }).catch((steerError: unknown) => {
        failed('Not sent', steerError);
      });
    },
    [ticketId, steer, failed],
  );

  const interrupt = useCallback((): void => {
    if (ticketId === null) return;
    steer({ kind: 'interrupt' }).catch((steerError: unknown) => {
      failed('Not interrupted', steerError);
    });
  }, [ticketId, steer, failed]);

  return {
    projection,
    events,
    started: following,
    connected,
    reconnecting: following && !connected && !terminal,
    stopped: terminal,
    error:
      error ??
      (recoveryError !== null &&
      recoveryError.key === ticketId &&
      (awaitingEcho || awaitingStatus || working)
        ? recoveryError.message
        : null),
    pace,
    send,
    appendOptimistic,
    answerQuestion,
    answerQuestions,
    answerPermission,
    interrupt,
  };
}
