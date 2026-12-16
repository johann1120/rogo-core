'use client';

// One intake on screen (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4f): its
// record from the api, kept current, and its conversation followed live — on the base conversation
// (_plans/mvp-rework/03-move-chats-onto-base.md, 1.3), in both modes: a headless intake's room
// hears its record change too. Push, not poll: the record is read again when
//
//   - the room brings an event (the analyst's tools write the record, then emit into the session);
//   - the api says the record changed outside a session (`conversation.changed`, a headless run in
//     the worker, a System's act) — a transient event, seq 0, so `lastSeq` alone never sees it;
//   - the room becomes ready again after the socket dropped: what was pushed meanwhile is missed.
//
// And, while a run is live, on a bounded interval (_plans/intake-reruns-and-ask-about-intake.md,
// 2.5): a worker that dies mid-run pushes nothing, so only a read sees the run go unresponsive.
// The poll stops once nothing is live.

import type { BaseMovementView, IntakeDetail } from '@rogo/api-schemas';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  type ConversationApi,
  useConversation,
} from '@/agent-execution/components/conversation/useConversation';
import { fetchBehind, fetchIntake } from '@/change-requests/lib/crIntakeClient';
import { useBrowserApi } from '@/shared/lib/browserApi';

const SETTLED = new Set(['approved', 'closed', 'cancelled', 'failed']);

// How often the record is read again while a run is live.
const LIVE_RUN_POLL_MS = 15_000;

export interface IntakeState {
  readonly detail: IntakeDetail;
  readonly conversation: ConversationApi;
  readonly hosted: boolean;
  readonly settled: boolean;
  // How far each base has moved since it was read; loaded once submitted.
  readonly moved: readonly BaseMovementView[];
  readonly refresh: () => Promise<void>;
}

export function useIntake(customerId: string, initial: IntakeDetail): IntakeState {
  const api = useBrowserApi();
  const [detail, setDetail] = useState(initial);
  const [moved, setMoved] = useState<readonly BaseMovementView[]>([]);
  const id = initial.intake.id;
  const hosted = detail.intake.mode === 'auto_session';
  const settled = SETTLED.has(detail.intake.status);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setDetail(await fetchIntake(api, customerId, id));
    } catch {
      // The next event or the next ready tries again; the screen keeps what it has.
    }
  }, [api, customerId, id]);

  // The conversation is the intake's id; its key is `cr-intake:<id>` in both modes.
  const conversation = useConversation({
    id,
    sessionKey: `cr-intake:${id}`,
    roleName: 'analyst',
  });
  const { session } = conversation;

  // Every event the room brings: read the record again.
  const lastSeq = session.projection.lastSeq;
  const seenSeq = useRef(0);
  useEffect(() => {
    if (lastSeq <= seenSeq.current) return;
    seenSeq.current = lastSeq;
    void refresh();
  }, [lastSeq, refresh]);

  // Every record change the api pushes (seq 0: counted, not sequenced).
  const changes = session.events.filter((event) => event.kind === 'conversation.changed').length;
  const seenChanges = useRef(0);
  useEffect(() => {
    if (changes <= seenChanges.current) return;
    seenChanges.current = changes;
    void refresh();
  }, [changes, refresh]);

  // The room ready again (connected after not): what was pushed while it was not is missed.
  const { connected } = session;
  const wasConnected = useRef(connected);
  useEffect(() => {
    const before = wasConnected.current;
    wasConnected.current = connected;
    if (connected && !before) void refresh();
  }, [connected, refresh]);

  // While a run is live: read again on an interval, until it is not.
  const live = detail.intake.run?.live === true && !settled;
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => {
      void refresh();
    }, LIVE_RUN_POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [live, refresh]);

  const status = detail.intake.status;
  useEffect(() => {
    if (status !== 'submitted') return;
    let cancelled = false;
    void fetchBehind(api, customerId, id)
      .then((rows) => {
        if (!cancelled) setMoved(rows);
      })
      .catch(() => {
        // A base that cannot be read says nothing: approve still cuts from its head.
      });
    return () => {
      cancelled = true;
    };
  }, [api, customerId, id, status]);

  return { detail, conversation, hosted, settled, moved, refresh };
}
