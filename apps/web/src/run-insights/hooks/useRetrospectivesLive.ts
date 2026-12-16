'use client';

// The retrospectives page's live updates (_plans/cr-retro/run-retrospective-service.md, 7.5): it
// joins the CR's room and refetches its page whenever a retrospective ends, a follow-up is
// answered or a finding is decided — delivered at least once, and the refetch is idempotent. A
// poll is the net under a socket that is down, while anything is still moving.

import { useEffect, useEffectEvent } from 'react';

import { getSocket } from '@/shared/lib/socketClient';

export const RETROSPECTIVE_EVENTS = new Set([
  'cr.retrospective.finished',
  'cr.retrospective.answered',
  'cr.finding.decided',
]);
export const RETROSPECTIVES_POLL_MS = 15_000;

export function useRetrospectivesLive(input: {
  readonly crId: string;
  // The api as the browser reaches it (`useBrowserApi().apiUrl`).
  readonly apiUrl: string;
  readonly accessToken: string;
  // Something is queued or running: poll as well.
  readonly moving: boolean;
  readonly onChange: () => void;
}): void {
  const { crId, apiUrl, accessToken, moving } = input;
  const changed = useEffectEvent(() => {
    input.onChange();
  });

  useEffect(() => {
    const socket = getSocket(apiUrl, accessToken);
    const onConnect = (): void => {
      socket.emit('join:cr', { crId });
    };
    const onAny = (eventName: string, payload: unknown): void => {
      if (!RETROSPECTIVE_EVENTS.has(eventName)) return;
      const event = payload as { changeRequestId?: unknown } | null;
      if (event?.changeRequestId !== undefined && event.changeRequestId !== crId) return;
      changed();
    };
    socket.connect();
    socket.on('connect', onConnect);
    socket.onAny(onAny);
    if (socket.connected) onConnect();
    return () => {
      socket.emit('leave:cr', { crId });
      socket.off('connect', onConnect);
      socket.offAny(onAny);
    };
  }, [apiUrl, accessToken, crId]);

  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => {
      changed();
    }, RETROSPECTIVES_POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [moving]);
}
