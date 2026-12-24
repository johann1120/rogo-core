'use client';

import { checkpointAtLeast } from '@/change-requests/lib/projectedState';

// The CR's live wiring, on its own: hydrate a server-fetched `CrSnapshot`,
// subscribe to `cr:{id}`, fold every `cr.*` event through the pure reducer as
// an instant overlay, and — the part that keeps the page honest — refetch the
// snapshot, coalesced, whenever anything says the CR moved. The refetch is
// the truth; the fold is what the eye sees first.
//
// `state`, `connected`, `degraded`, `lastFoldedAt` and
// `refetchNow` are the whole read surface — the dispatch, the revision
// watermark and the ring buffer are touched only in here.
//
// The invariants, each one an incident or a review finding:
//
// 1. One general path. Every `cr.*` event (the rich ones and the bare
//    `cr.changed`) marks the snapshot dirty; a trailing 300 ms debounce with a
//    1 s max wait turns a burst into one `fetchCrSnapshot`. No per-event
//    reducer maintenance decides what the page shows — a write the reducer
//    never heard of still lands within a second.
// 2. `revision` is the watermark, not the clock. Every persisting seam bumps
//    `changeRequest.revision`; a refetch that comes back BELOW the highest
//    revision this hook has seen was read before the write landed, so it is
//    dropped and asked for again (at most three times, then accepted).
// 3. `adoptServerSnapshot` re-applies events folded while a refetch was in
//    flight — a bare replace throws them away.
// 4. Join asks "did anything move?" (`GET /:id`, one row) before it asks for
//    the whole snapshot; so does the 20 s poll (5 s while degraded), which is
//    the net under a socket that is down or a room that was empty at the
//    moment of a broadcast. A bump-less write is invisible to both — the
//    adapters bump, that is the guarantee.
// 5. The server component re-renders only when the SURFACE changes
//    (pipeline ↔ design review): `router.refresh()` swaps whole components
//    and is the expensive path. Everything else is a client-side
//    refetch the mounted surface absorbs.
// 6. A 401 anywhere (socket `unauthorized`, snapshot, revision read) means
//    the page-minted token expired; the only thing that mints a new one is a
//    server render, so it is one throttled `router.refresh()` (≥ 60 s apart),
//    never a retry loop. Hidden in dev by AUTH_BYPASS; real in prod.
//
// The `/events?since` replay is gone from here — `event_log` is written by
// the archiver a beat after the fan-out and the endpoint stays for triage and
// the K3 replay guard, but the page no longer depends on it.

import { CR_TERMINAL_STATUSES } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useEffectEvent, useReducer, useRef, useState } from 'react';
import { ApiError, fetchCrRevision, fetchCrSnapshot } from '@/change-requests/lib/crClient';
import { adoptServerSnapshot, foldCrEvent } from '@/change-requests/lib/crReducer';
import type { CrSnapshot, WorkflowEventOnWire } from '@/change-requests/lib/snapshotTypes';
import { surfaceFor } from '@/change-requests/lib/surfaceFor';
import { reportClientEvent } from '@/platform/lib/clientTelemetry';
import { joinRefused, onRoomRefused, type RoomJoinAck, roomRejoin } from '@/shared/lib/roomRefusal';
import { getSocket } from '@/shared/lib/socketClient';

import { useRevisionPoll } from '../../shared/hooks/useRevisionPoll';

type Action =
  | { kind: 'event'; event: WorkflowEventOnWire }
  | { kind: 'replace'; snapshot: CrSnapshot };

// The fold itself is `foldCrEvent` (pure, replayable, shared with the replay
// specs); this wrapper only adds the snapshot `replace` action.
function reducer(state: CrSnapshot, action: Action): CrSnapshot {
  if (action.kind === 'replace')
    return checkpointAtLeast(action.snapshot.projection, state.projection)
      ? action.snapshot
      : state;
  if (action.event.occurredAt <= state.changeRequest.updatedAt) return state;
  return foldCrEvent(state, action.event);
}

export const DEBOUNCE_MS = 300;
export const DEBOUNCE_MAX_WAIT_MS = 1000;
export const MAX_STALE_DROPS = 3;
export const REFRESH_THROTTLE_MS = 60_000;
export const POLL_MS = 20_000;
export const POLL_DEGRADED_MS = 5000;

// What the refs point at while no subscription is live (before the effect
// runs, and after it is torn down).
function unsubscribed(): void {
  // nothing is listening — the next effect run installs the real one
}

// The last `cr.*` event folded off the socket, stamped when the fold ran —
// `foldedAt − occurredAt` is publish-to-fold, the number the plan checklist's
// 2 s budget is measured against (`_plans/plan-checklist-component.md`,
// Phase 4). Read only by the pages' `__ROGO_DEBUG` projection; nothing
// renders it. Ids and stamps only — never the payload.
export interface LastFoldedAt {
  readonly eventType: string;
  readonly activityRecordId: string | null;
  readonly occurredAt: string;
  readonly foldedAt: string;
}

export interface LiveCrSnapshot {
  readonly state: CrSnapshot;
  readonly connected: boolean;
  // The socket failed to (re)connect since it was last up. The poll tightens
  // to 5 s; the page may say so.
  readonly degraded: boolean;
  // Latest `cr.blocked` reason, for the blocker banner.
  readonly lastFoldedAt: LastFoldedAt | null;
  // Skip the debounce: the caller just did something (resolved a ticket,
  // redid a step) and wants the truth now.
  readonly refetchNow: () => void;
}

export function useLiveCrSnapshot(
  snapshot: CrSnapshot,
  apiUrl: string,
  accessToken: string,
): LiveCrSnapshot {
  const router = useRouter();
  const crId = snapshot.changeRequest.id;
  const [state, dispatch] = useReducer(reducer, snapshot);
  const [connected, setConnected] = useState(false);
  const [degraded, setDegraded] = useState(false);
  const [lastFoldedAt, setLastFoldedAt] = useState<LastFoldedAt | null>(null);

  // Events folded since the last replace, newest last. A replace throws away
  // everything the socket delivered while the refetch was in flight, so these
  // are re-applied on top of it — see `adoptServerSnapshot`.
  const foldedSinceReplace = useRef<WorkflowEventOnWire[]>([]);
  // Invariant 2 — seeded from the server snapshot, raised by every
  // `cr.changed`, revision read and adopted refetch. Survives a resubscribe.
  const highestRevision = useRef<number>(snapshot.changeRequest.revision);
  // Invariant 6 — across resubscribes too, or a refresh that hands down a
  // new token would reset the throttle and loop.
  const lastRefreshAt = useRef<number | null>(null);
  // The subscription's own closures, reachable from outside it (the poll's
  // callback, the caller's `refetchNow`). Reassigned on every resubscribe.
  const markDirtyRef = useRef<() => void>(unsubscribed);
  const refetchNowRef = useRef<() => void>(unsubscribed);

  const getSurface = useEffectEvent(() => surfaceFor(state));

  // The server component re-fetches on `router.refresh()` and hands the
  // snapshot down as a new object (invariant 5's path). Adopt it the same
  // way a client refetch is adopted.
  useEffect(() => {
    if (snapshot.changeRequest.revision > highestRevision.current) {
      highestRevision.current = snapshot.changeRequest.revision;
    }
    const { state: adopted, kept } = adoptServerSnapshot(snapshot, foldedSinceReplace.current);
    foldedSinceReplace.current = kept;
    dispatch({ kind: 'replace', snapshot: adopted });
  }, [snapshot]);

  const refreshForToken = useCallback(
    (why: string): void => {
      const now = Date.now();
      if (lastRefreshAt.current !== null && now - lastRefreshAt.current < REFRESH_THROTTLE_MS) {
        return;
      }
      lastRefreshAt.current = now;
      reportClientEvent(
        apiUrl,
        accessToken,
        'client.token.refresh_requested',
        { crId, why },
        { level: 'warn' },
      );
      router.refresh();
    },
    [accessToken, apiUrl, crId, router],
  );

  useEffect(() => {
    const socket = getSocket(apiUrl, accessToken);
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let burstStartedAt: number | null = null;
    let inFlight = false;
    let pendingAgain = false;
    let staleDrops = 0;
    let disposed = false;

    const noteRevision = (revision: number): void => {
      if (revision > highestRevision.current) highestRevision.current = revision;
    };

    const adopt = (fresh: CrSnapshot): void => {
      const before = getSurface();
      const { state: adopted, kept } = adoptServerSnapshot(fresh, foldedSinceReplace.current);
      foldedSinceReplace.current = kept;
      dispatch({ kind: 'replace', snapshot: adopted });
      // Invariant 5 — the one case that needs the server to pick a component.
      if (surfaceFor(adopted) !== before) router.refresh();
    };

    const settle = (): void => {
      inFlight = false;
      if (disposed || !pendingAgain) return;
      pendingAgain = false;
      markDirty();
    };

    const refetch = (): void => {
      if (inFlight) {
        pendingAgain = true;
        return;
      }
      inFlight = true;
      fetchCrSnapshot(apiUrl, accessToken, crId)
        .then((fresh) => {
          if (disposed) return;
          const revision = fresh.changeRequest.revision;
          if (revision < highestRevision.current && staleDrops < MAX_STALE_DROPS) {
            // Invariant 2 — read before the write landed. Ask again.
            staleDrops += 1;
            pendingAgain = true;
            return;
          }
          staleDrops = 0;
          noteRevision(revision);
          adopt(fresh);
        })
        .catch((error: unknown) => {
          if (disposed) return;
          if (error instanceof ApiError && error.status === 401) {
            refreshForToken('snapshot_401');
            return;
          }
          reportClientEvent(
            apiUrl,
            accessToken,
            'client.snapshot_refetch_failed',
            { crId, message: errorMessage(error) },
            { level: 'error' },
          );
        })
        .then(settle, settle);
    };

    // Invariant 1 — trailing debounce with a max wait: events closer than
    // 300 ms apart keep deferring, but never past 1 s from the first one.
    const markDirty = (): void => {
      if (inFlight) {
        pendingAgain = true;
        return;
      }
      const now = Date.now();
      burstStartedAt ??= now;
      const untilMaxWait = burstStartedAt + DEBOUNCE_MAX_WAIT_MS - now;
      const delay = Math.max(0, Math.min(DEBOUNCE_MS, untilMaxWait));
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        burstStartedAt = null;
        refetch();
      }, delay);
    };

    const refetchNow = (): void => {
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      burstStartedAt = null;
      refetch();
    };

    markDirtyRef.current = markDirty;
    refetchNowRef.current = refetchNow;

    // Invariant 4 — check first, fetch second. The room join is acked once the
    // socket is really in the room, so from here on nothing is missed; what
    // happened before is a revision compare away.
    let up = false;
    const join = (): void => {
      if (!disposed && up) socket.emit('join:cr', { crId }, onJoined);
    };
    const rejoin = roomRejoin(join);
    const onJoined = (ack?: RoomJoinAck): void => {
      if (disposed) return;
      if (joinRefused(ack)) {
        setDegraded(true);
        rejoin.refused();
        return;
      }
      rejoin.joined();
      setDegraded(false);
      fetchCrRevision(apiUrl, accessToken, crId)
        .then((revision) => {
          if (disposed) return;
          if (revision > highestRevision.current) {
            noteRevision(revision);
            markDirty();
          }
        })
        .catch((error: unknown) => {
          if (disposed) return;
          if (error instanceof ApiError && error.status === 401) {
            refreshForToken('revision_401');
            return;
          }
          // The cheap read failed; the full one is the safe default.
          markDirty();
        });
    };
    const onConnect = (): void => {
      up = true;
      setConnected(true);
      setDegraded(false);
      join();
    };
    // The server took this socket out of the room: the faster poll carries the page while the
    // room is joined again; the join's ack reads what was missed.
    const stopRefused = onRoomRefused(socket, `cr:${crId}`, () => {
      setDegraded(true);
      rejoin.joined();
      join();
    });
    const onDisconnect = (): void => {
      up = false;
      rejoin.stop();
      setConnected(false);
    };
    // Invariant 6 — socket.io does not retry a middleware rejection; the
    // refresh hands down a new token, the effect re-runs, and `connect()`
    // goes again with it (the client's `auth` is a callback, see
    // socketClient.ts).
    const onConnectError = (error: Error): void => {
      setDegraded(true);
      reportClientEvent(
        apiUrl,
        accessToken,
        'client.socket.connect_error',
        { crId, message: error.message },
        { level: 'warn' },
      );
      if (error.message === 'unauthorized') refreshForToken('socket_unauthorized');
    };
    const onAny = (eventName: string, payload: unknown): void => {
      if (!eventName.startsWith('cr.')) return;
      const ev = payload as WorkflowEventOnWire;
      const event = { ...ev, type: eventName };
      dispatch({ kind: 'event', event });
      // Batched with the dispatch above — one render, not two.
      const activityRecordId = ev.data['activityRecordId'];
      setLastFoldedAt({
        eventType: eventName,
        activityRecordId: typeof activityRecordId === 'string' ? activityRecordId : null,
        occurredAt: typeof ev.occurredAt === 'string' ? ev.occurredAt : '',
        foldedAt: new Date().toISOString(),
      });
      // Kept so a replace landing mid-flight can re-apply it. Bounded: a
      // refetch window is seconds, and the list is pruned on every replace.
      foldedSinceReplace.current = [...foldedSinceReplace.current.slice(-199), event];
      if (eventName === 'cr.changed') {
        const revision = ev.data['revision'];
        if (typeof revision === 'number') noteRevision(revision);
      }
      markDirty();
    };
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') markDirty();
    };

    socket.connect();
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    socket.onAny(onAny);
    document.addEventListener('visibilitychange', onVisibility);
    if (socket.connected) onConnect();

    return () => {
      disposed = true;
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      markDirtyRef.current = unsubscribed;
      refetchNowRef.current = unsubscribed;
      document.removeEventListener('visibilitychange', onVisibility);
      rejoin.stop();
      stopRefused();
      socket.emit('leave:cr', { crId });
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
      socket.offAny(onAny);
    };
  }, [accessToken, apiUrl, crId, refreshForToken, router]);

  const onPollHigher = useCallback((revision: number): void => {
    highestRevision.current = revision;
    markDirtyRef.current();
  }, []);
  const onPollUnauthorized = useCallback((): void => {
    refreshForToken('poll_401');
  }, [refreshForToken]);
  useRevisionPoll({
    apiUrl,
    accessToken,
    crId,
    active: !CR_TERMINAL_STATUSES.has(state.changeRequest.status),
    intervalMs: degraded ? POLL_DEGRADED_MS : POLL_MS,
    highest: highestRevision,
    onHigher: onPollHigher,
    onUnauthorized: onPollUnauthorized,
  });

  const refetchNow = useCallback((): void => {
    refetchNowRef.current();
  }, []);

  return { state, connected, degraded, lastFoldedAt, refetchNow };
}
