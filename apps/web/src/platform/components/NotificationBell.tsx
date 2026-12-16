'use client';

// Phase 10 — live notification center. The unread count + inbox update in
// real time via the shared Socket.io connection (`notification.created`
// pushed to the user's room), with a slow poll as a reconnect backstop. The
// dropdown styles by severity, deep-links to the CR, and supports
// click-to-mark-read + mark-all-read (P10-D11). The dropdown is a `Popover`:
// in the top layer, so the header — which scrolls sideways, and so clips —
// cannot cut it off under the page.

import { useCallback, useEffect, useRef, useState } from 'react';
import { changeRequestHref } from '@/change-requests/components/ChangeRequestRef';
import { Button } from '@/shared/components/ui/button';
import { Popover } from '@/shared/components/ui/popover';
import { correlatedFetch } from '@/shared/lib/correlation';
import { getSocket } from '../../shared/lib/socketClient';
import { severityRail } from '../../shared/lib/status';

interface Notification {
  id: string;
  changeRequestId: string | null;
  severity: string;
  title: string;
  message: string | null;
  createdAt: string;
}

// Prepend a pushed notification, de-duping by id (a poll + a push can race).
function mergeNotification(prev: Notification[], n: Notification): Notification[] {
  return [n, ...prev.filter((p) => p.id !== n.id)];
}

// Module-level so the effect and its interval only ever `.then()` a plain
// promise — never call `setCount` from inside something the compiler counts
// as "the effect body" itself. Returns null (rather than throwing) on any
// failure: the bell is non-critical, and callers already treat null as "skip".
async function fetchUnreadCount(apiUrl: string, token: string): Promise<number | null> {
  try {
    const res = await correlatedFetch(`${apiUrl}/api/notifications/unread-count`, {
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'include',
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { data: { count: number } };
    return body.data.count;
  } catch {
    return null;
  }
}

export function NotificationBell({
  apiUrl,
  accessToken,
}: {
  readonly apiUrl: string;
  readonly accessToken: string;
}) {
  const [count, setCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Notification[]>([]);
  const bellRef = useRef<HTMLButtonElement>(null);

  // Live push + slow poll backstop.
  useEffect(() => {
    void fetchUnreadCount(apiUrl, accessToken).then((n) => {
      if (n !== null) setCount(n);
    });
    const socket = getSocket(apiUrl, accessToken);
    socket.connect();
    const onCreated = (payload: unknown): void => {
      const n = payload as Notification;
      setCount((c) => c + 1);
      setItems((prev) => mergeNotification(prev, n));
    };
    socket.on('notification.created', onCreated);
    const t = setInterval(() => {
      void fetchUnreadCount(apiUrl, accessToken).then((n) => {
        if (n !== null) setCount(n);
      });
    }, 30_000);
    return () => {
      socket.off('notification.created', onCreated);
      clearInterval(t);
    };
  }, [apiUrl, accessToken]);

  const toggle = useCallback(async () => {
    const next = !open;
    setOpen(next);
    if (next) {
      try {
        const res = await correlatedFetch(`${apiUrl}/api/notifications?unreadOnly=true&limit=20`, {
          headers: { Authorization: `Bearer ${accessToken}` },
          credentials: 'include',
        });
        if (res.ok) {
          const body = (await res.json()) as { data: Notification[] };
          setItems(body.data);
        }
      } catch {
        // soft-fail
      }
    }
  }, [open, apiUrl, accessToken]);

  const markRead = useCallback(
    async (id: string) => {
      try {
        await correlatedFetch(`${apiUrl}/api/notifications/${id}/read`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}` },
          credentials: 'include',
        });
      } catch {
        // soft-fail
      }
      setItems((prev) => prev.filter((n) => n.id !== id));
      void fetchUnreadCount(apiUrl, accessToken).then((n) => {
        if (n !== null) setCount(n);
      });
    },
    [apiUrl, accessToken],
  );

  const markAllRead = useCallback(async () => {
    try {
      await correlatedFetch(`${apiUrl}/api/notifications/read-all`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
        credentials: 'include',
      });
    } catch {
      // soft-fail
    }
    setItems([]);
    setCount(0);
  }, [apiUrl, accessToken]);

  return (
    <>
      <Button
        ref={bellRef}
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => {
          void toggle();
        }}
        className="relative"
        data-testid="notification-bell"
      >
        🔔
        {count > 0 && (
          <span
            className="absolute -right-1 -top-1 rounded-full bg-destructive px-1 text-[10px] text-destructive-foreground"
            data-testid="notification-count"
          >
            {count}
          </span>
        )}
      </Button>
      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={bellRef}
        align="end"
        width={320}
        className="p-2"
        data-testid="notification-panel"
      >
        <div className="mb-1 flex items-center justify-between px-1">
          <span className="text-xs font-medium text-muted-foreground">Notifications</span>
          {items.length > 0 && (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0 text-xs text-muted-foreground"
              onClick={() => {
                void markAllRead();
              }}
              data-testid="notification-mark-all"
            >
              Mark all read
            </Button>
          )}
        </div>
        {items.length === 0 ? (
          <p className="p-2 text-xs text-muted-foreground">No unread notifications.</p>
        ) : (
          <ul className="space-y-1">
            {items.map((n) => (
              <li
                key={n.id}
                className={`rounded p-2 pl-2 text-xs hover:bg-muted ${severityRail(n.severity)}`}
              >
                <div className="font-medium">{n.title}</div>
                {n.message !== null && <div className="text-muted-foreground">{n.message}</div>}
                <div className="mt-1 flex gap-2">
                  {n.changeRequestId !== null && (
                    <a
                      className="text-info hover:underline"
                      href={changeRequestHref(n.changeRequestId)}
                    >
                      open CR
                    </a>
                  )}
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-auto p-0 text-muted-foreground"
                    onClick={() => {
                      void markRead(n.id);
                    }}
                  >
                    mark read
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Popover>
    </>
  );
}
