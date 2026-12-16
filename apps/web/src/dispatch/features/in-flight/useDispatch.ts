'use client';

// The Dispatcher's report, live (_plans/initiatives-and-epics/detailed-design-stage4.md, 7c "The
// report, the API, live"). The report comes from the server page when it could be read; after
// that, as `useInFlight` does for the view:
//
// - the customer's room (`in-flight:<customerId>`, held with the view's hook, so neither lets it
//   go under the other): every `in-flight.changed` marks the report dirty, and a trailing 300 ms
//   debounce with a 1 s max wait turns a burst into one re-read. The Dispatcher's own signal
//   (subject `dispatch`: a judgement, a dismissal, a start or the switch) is one; so is every
//   other, since a change request that moves changes what runs next and what overlaps.
// - one re-read each time the api says the socket is in the room, and every 60 s, for what
//   time makes (a judgement's retry, a sweep's fetch of main).
// - a customer switch reads the new customer's report at once.
//
// A failed read keeps the report it has; with none, the section says the read failed.

import type { DispatchReport } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { fetchDispatchReport } from '@/dispatch/lib/dispatchClient';
import {
  holdInFlightRoom,
  IN_FLIGHT_CHANGED,
  releaseInFlightRoom,
} from '@/dispatch/lib/inFlightClient';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { getSocket } from '@/shared/lib/socketClient';

import { DEBOUNCE_MAX_WAIT_MS, DEBOUNCE_MS, POLL_MS } from './useInFlight';

export interface LiveDispatch {
  /** Null until the first read of this customer's report. */
  readonly report: DispatchReport | null;
  /** Why the last read failed; null when it did not. */
  readonly error: string | null;
  /** Read again now, past the debounce: after a Start or a dismissal, say. */
  readonly reread: () => void;
  /** Take in a report the api answered (the switch answers with one). */
  readonly adopt: (report: DispatchReport) => void;
}

// A failed read keeps the report it has.
function failedWith(message: string): (previous: State) => State {
  return (previous) => ({ ...previous, error: message });
}

function unset(): void {
  // no subscription yet, or it was torn down
}

interface State {
  readonly report: DispatchReport | null;
  readonly error: string | null;
}

export function useDispatch({
  initial,
  customerId,
}: {
  /** The server page's read; null when it could not be read there. */
  readonly initial: DispatchReport | null;
  readonly customerId: string;
}): LiveDispatch {
  const api = useBrowserApi();
  const [state, setState] = useState<State>({ report: initial, error: null });
  const [seenInitial, setSeenInitial] = useState(initial);
  const rereadRef = useRef<() => void>(unset);

  // A server render handed down a newer read: take it in.
  if (initial !== seenInitial) {
    setSeenInitial(initial);
    if (initial !== null) setState({ report: initial, error: null });
  }

  const reportCustomer = useEffectEvent(() => state.report?.customerId ?? null);

  useEffect(() => {
    const socket = getSocket(api.apiUrl, api.accessToken);
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let burstAt: number | null = null;
    let reading = false;
    let again = false;

    const read = (): void => {
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      fetchDispatchReport(api, customerId)
        .then(
          (report) => {
            if (!disposed && report.customerId === customerId) setState({ report, error: null });
          },
          (error: unknown) => {
            if (disposed) return;
            setState(failedWith(errorMessage(error, 'the api did not answer')));
          },
        )
        .finally(() => {
          reading = false;
          if (disposed || !again) return;
          again = false;
          markDirty();
        });
    };

    // A burst of events is one read: 300 ms after the last, never past 1 s from the first.
    const markDirty = (): void => {
      const now = Date.now();
      const first = burstAt ?? now;
      burstAt = first;
      const delay = Math.max(0, Math.min(DEBOUNCE_MS, first + DEBOUNCE_MAX_WAIT_MS - now));
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        burstAt = null;
        read();
      }, delay);
    };

    rereadRef.current = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      burstAt = null;
      read();
    };

    // Once in the room, read again: what changed before the join reached nobody.
    const joined = (): void => {
      if (!disposed) markDirty();
    };
    const onConnect = (): void => {
      socket.emit('join:in-flight', { customerId }, joined);
    };

    holdInFlightRoom(socket, customerId, joined);
    socket.on('connect', onConnect);
    socket.on(IN_FLIGHT_CHANGED, markDirty);
    if (!socket.connected) socket.connect();
    // No report yet, or another customer's: read this one's now.
    if (reportCustomer() !== customerId) read();

    const poll = setInterval(() => {
      rereadRef.current();
    }, POLL_MS);

    return () => {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      clearInterval(poll);
      rereadRef.current = unset;
      socket.off('connect', onConnect);
      socket.off(IN_FLIGHT_CHANGED, markDirty);
      releaseInFlightRoom(socket, customerId);
    };
  }, [api, customerId]);

  const reread = (): void => {
    rereadRef.current();
  };
  const adopt = (report: DispatchReport): void => {
    if (report.customerId === customerId) setState({ report, error: null });
  };

  // Another customer's report (the read of this one is on its way) is none.
  const report = state.report?.customerId === customerId ? state.report : null;
  return { report, error: report === null ? state.error : null, reread, adopt };
}
