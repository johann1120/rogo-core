'use client';

// The safety net under the socket: every `intervalMs`, while the CR can
// still move and the tab is visible, read the CR row's `revision` and tell
// the caller when it is past the one it holds. One row, no joins — cheap
// enough to run at 20 s, or 5 s while the socket is known to be degraded.
//
// It is a net for a socket that is down or a room that was empty at the
// moment of a broadcast — NOT for a server write that forgot to bump: a
// persisted change with no bump leaves `revision` where it was, and this
// sees nothing. The adapters bump; that is the guarantee this rides on.

import { type RefObject, useEffect } from 'react';

import { ApiError, fetchCrRevision } from '@/change-requests/lib/crClient';

export interface RevisionPollOptions {
  readonly apiUrl: string;
  readonly accessToken: string;
  readonly crId: string;
  readonly active: boolean;
  readonly intervalMs: number;
  // The highest revision the caller has seen; compared, never written here.
  readonly highest: RefObject<number>;
  // Both must be referentially stable, or the interval re-arms every render.
  readonly onHigher: (revision: number) => void;
  readonly onUnauthorized: () => void;
}

export function useRevisionPoll({
  apiUrl,
  accessToken,
  crId,
  active,
  intervalMs,
  highest,
  onHigher,
  onUnauthorized,
}: RevisionPollOptions): void {
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    const tick = (): void => {
      if (document.visibilityState !== 'visible') return;
      fetchCrRevision(apiUrl, accessToken, crId)
        .then((revision) => {
          if (disposed) return;
          if (revision > highest.current) onHigher(revision);
        })
        .catch((error: unknown) => {
          if (disposed) return;
          if (error instanceof ApiError && error.status === 401) onUnauthorized();
          // Anything else: the socket is still the primary path, and the
          // next tick tries again. Nothing to report per tick.
        });
    };
    const id = setInterval(tick, intervalMs);
    return () => {
      disposed = true;
      clearInterval(id);
    };
  }, [apiUrl, accessToken, crId, active, intervalMs, highest, onHigher, onUnauthorized]);
}
