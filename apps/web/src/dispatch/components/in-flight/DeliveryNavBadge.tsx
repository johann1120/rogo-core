'use client';

// A tab's count (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6d "The page", decision 12): how much waits for you on that tab, in amber, on every
// page — Delivery: change requests that wait for you or are stuck; Work: intakes that wait
// for you and work items ready to close. Each counts only what its tab shows. Read from `GET /api/in-flight/count` for the customer in the header,
// and again (debounced, 300 ms with 1 s at most) whenever the customer's room
// says something moved; again on a reconnect, since events were missed while
// down. Nothing shows when nothing waits, or while it has not been read.

import type { InFlightCount } from '@rogo/api-schemas';
import { useEffect, useState } from 'react';
import {
  fetchInFlightCount,
  holdInFlightRoom,
  IN_FLIGHT_CHANGED,
  releaseInFlightRoom,
} from '@/dispatch/lib/inFlightClient';
import { useTenant } from '@/organization/components/tenant/TenantProvider';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { getSocket } from '@/shared/lib/socketClient';

const DEBOUNCE_MS = 300;
const MAX_WAIT_MS = 1000;

export type NavBadgeTab = 'delivery' | 'work';

function countFor(tab: NavBadgeTab, count: InFlightCount): number {
  return tab === 'delivery' ? count.yours + count.stuck : count.intakes + count.readyToClose;
}

export function DeliveryNavBadge({ tab = 'delivery' }: { readonly tab?: NavBadgeTab } = {}) {
  const tenant = useTenant();
  const api = useBrowserApi();
  const customerId = tenant?.customerId ?? null;
  const [read, setRead] = useState<{ customerId: string; yours: number } | null>(null);

  useEffect(() => {
    if (customerId === null) return;
    const socket = getSocket(api.apiUrl, api.accessToken);
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let burstAt: number | null = null;

    const readNow = (): void => {
      fetchInFlightCount(api, customerId).then(
        (count) => {
          if (live) setRead({ customerId, yours: countFor(tab, count) });
        },
        () => {
          // Kept as it was: the count is a hint; the Dashboard reads its own.
        },
      );
    };
    const soon = (): void => {
      const now = Date.now();
      const first = burstAt ?? now;
      burstAt = first;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(
        () => {
          timer = null;
          burstAt = null;
          readNow();
        },
        Math.max(0, Math.min(DEBOUNCE_MS, first + MAX_WAIT_MS - now)),
      );
    };
    const onConnect = (): void => {
      socket.emit('join:in-flight', { customerId });
      soon();
    };

    holdInFlightRoom(socket, customerId);
    socket.on('connect', onConnect);
    socket.on(IN_FLIGHT_CHANGED, soon);
    if (!socket.connected) socket.connect();
    readNow();

    return () => {
      live = false;
      if (timer !== null) clearTimeout(timer);
      socket.off('connect', onConnect);
      socket.off(IN_FLIGHT_CHANGED, soon);
      releaseInFlightRoom(socket, customerId);
    };
  }, [api, customerId, tab]);

  if (customerId === null) return null;
  const yours = read?.customerId === customerId ? read.yours : 0;
  if (yours === 0) return null;
  const words = `${String(yours)} ${yours === 1 ? 'waits' : 'wait'} for you`;
  return (
    <span
      data-slot={`${tab}-nav-badge`}
      title={words}
      className="inline-grid h-[1.05rem] min-w-[1.05rem] place-items-center rounded-full bg-accent px-1 text-[10px] leading-none font-bold text-accent-foreground tabular-nums"
    >
      <span aria-hidden="true">{yours}</span>
      <span className="sr-only">{`, ${words}`}</span>
    </span>
  );
}
