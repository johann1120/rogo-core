'use client';

// Pop-out plumbing (`_plans/agent-session`, Phase C).
//
// The window itself is a real route, so nothing here is about STATE — the
// server log is the truth both windows project, and they cannot drift. What
// is left is the two small things a second window still needs:
//
//   1. **Opening it.** Synchronously in the click handler (Safari blocks a
//      `window.open` that happens after an await), named by the conversation so
//      a second click focuses the existing window instead of duplicating it.
//   2. **Knowing about each other.** A `BroadcastChannel` carries HINTS only —
//      "a pop-out is open", "it just closed", "someone focused it". Losing a
//      hint costs a placeholder, never a message.
//
// Keyed by conversation (02-base-conversation U4): the route is
// `/conversations/<id>`, whatever the purpose — a CR step's conversation id is
// its ticket id. The conversation's channel also carries target chat's form
// bridge (`formBridge.ts`); a listener here ignores what it does not know.
//
// The hooks are called by the base conversation only (`<Conversation
// placement>`, conversation-windows-and-detail-level 3.2): docked and in a
// dialog it is the opener (`usePopOut`), in a window it is the window
// (`usePopOutWindow`), never both — a window that listened as an opener would
// hear its own `popped-out` and dock itself. `openWindow` is the one way a
// window is opened: the base's ⧉ and the CR assistant's button share it.

import { useCallback, useEffect, useState } from 'react';

export function conversationPopOutPath(conversationId: string): string {
  return `/conversations/${encodeURIComponent(conversationId)}`;
}

// Where a window of each kind was last put, so it comes back where you left it
// — the convention DevTools and VS Code set. Per user (localStorage), not per
// ticket: it is a habit about screen layout, not about this conversation. Each
// kind keeps its own (a chat window and the CR monitor are not the same shape).
export type WindowKind = 'session' | 'monitor';
function windowKind(kind: WindowKind): { key: string; size: Placement } {
  return kind === 'monitor'
    ? { key: 'rogo.delivery.monitor.placement', size: { width: 1280, height: 760 } }
    : { key: 'rogo.session.popout.placement', size: { width: 520, height: 760 } };
}

interface Placement {
  width: number;
  height: number;
  left?: number;
  top?: number;
}

function readPlacement(kind: WindowKind): Placement {
  const { key, size: fallback } = windowKind(kind);
  try {
    const raw = globalThis.localStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed = JSON.parse(raw) as Partial<Placement>;
    // A remembered size from a monitor that is no longer attached would open
    // the window off-screen; only sane numbers survive.
    const width =
      typeof parsed.width === 'number' && parsed.width > 240 ? parsed.width : fallback.width;
    const height =
      typeof parsed.height === 'number' && parsed.height > 240 ? parsed.height : fallback.height;
    return {
      width,
      height,
      ...(typeof parsed.left === 'number' && { left: parsed.left }),
      ...(typeof parsed.top === 'number' && { top: parsed.top }),
    };
  } catch {
    return fallback;
  }
}

function writePlacement(kind: WindowKind, child: Window): void {
  try {
    globalThis.localStorage.setItem(
      windowKind(kind).key,
      JSON.stringify({
        width: child.outerWidth,
        height: child.outerHeight,
        left: child.screenX,
        top: child.screenY,
      } satisfies Placement),
    );
  } catch {
    // Site data blocked — the window still opens, just at the default.
  }
}

function featuresFor(placement: Placement): string {
  const parts = ['popup', `width=${String(placement.width)}`, `height=${String(placement.height)}`];
  if (placement.left !== undefined) parts.push(`left=${String(placement.left)}`);
  if (placement.top !== undefined) parts.push(`top=${String(placement.top)}`);
  return parts.join(',');
}

function channelName(conversationId: string): string {
  return `rogo-conversation-${conversationId}`;
}

// A conversation's window is named by it, so a second open focuses it rather than duplicating.
export function conversationWindowName(conversationId: string): string {
  return `rogo-conversation-${conversationId}`;
}

export function crWindowName(changeRequestId: string): string {
  return `rogo-cr-${changeRequestId}`;
}
export function crWindowPath(changeRequestId: string): string {
  return `/windows/change-requests/${encodeURIComponent(changeRequestId)}`;
}

// Opens (or focuses) a window at its kind's remembered placement, and remembers where it ends up.
// MUST be called straight from a click (Safari blocks a `window.open` after an await). Null: blocked.
export function openWindow(
  path: string,
  name: string,
  kind: WindowKind = 'session',
): Window | null {
  const child = globalThis.open(path, name, featuresFor(readPlacement(kind)));
  if (child === null) return null;
  child.focus();
  // `pagehide` on the child is the last moment its geometry is still readable from here.
  child.addEventListener('pagehide', () => {
    writePlacement(kind, child);
  });
  return child;
}

type Hint = { kind: 'popped-out' } | { kind: 'docked' } | { kind: 'focus' };

// `BroadcastChannel` is unavailable in older Safari. Hints are optional by
// construction, so a missing channel degrades to "no hints".
export function openConversationChannel(conversationId: string): BroadcastChannel | null {
  try {
    return new BroadcastChannel(channelName(conversationId));
  } catch {
    return null;
  }
}

export interface PopOut {
  // True while another window is showing this session.
  readonly poppedOut: boolean;
  // Open (or focus) the pop-out. MUST be called straight from a click.
  readonly open: () => void;
  // Bring it back: ask the pop-out to close, and re-dock here.
  readonly bringBack: () => void;
  // Set when `window.open` was blocked — the host stays docked and says so.
  readonly blocked: boolean;
}

// The OPENER's side.
export function usePopOut(conversationId: string | null): PopOut {
  const [poppedOut, setPoppedOut] = useState(false);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    if (conversationId === null) return;
    const channel = openConversationChannel(conversationId);
    if (channel === null) return;
    channel.addEventListener('message', (event: MessageEvent<Hint>) => {
      // The form bridge's messages share the channel: only hints matter here.
      if (event.data.kind === 'popped-out') setPoppedOut(true);
      if (event.data.kind === 'docked') setPoppedOut(false);
    });
    return () => {
      channel.close();
    };
  }, [conversationId]);

  const open = useCallback((): void => {
    if (conversationId === null) return;
    // Named by the conversation: a second click focuses rather than duplicating.
    const child = openWindow(
      conversationPopOutPath(conversationId),
      conversationWindowName(conversationId),
    );
    if (child === null) {
      // Blocked by the browser. Stay docked and say so — silently doing
      // nothing is how a pop-out button earns its reputation.
      setBlocked(true);
      return;
    }
    setBlocked(false);
    setPoppedOut(true);
  }, [conversationId]);

  const bringBack = useCallback((): void => {
    if (conversationId === null) return;
    const channel = openConversationChannel(conversationId);
    channel?.postMessage({ kind: 'docked' } satisfies Hint);
    channel?.close();
    setPoppedOut(false);
  }, [conversationId]);

  return { poppedOut, open, bringBack, blocked };
}

// The POP-OUT's side: announce itself, and close when the opener asks for it
// back or when this window goes away. Null: not a window (nothing to announce).
export function usePopOutWindow(conversationId: string | null): void {
  useEffect(() => {
    if (conversationId === null) return;
    const channel = openConversationChannel(conversationId);
    if (channel === null) return;
    channel.postMessage({ kind: 'popped-out' } satisfies Hint);

    const onMessage = (event: MessageEvent<Hint>): void => {
      // The opener pressed "Bring back" — this window's job is done.
      if (event.data.kind === 'docked') globalThis.close();
    };
    // `pagehide`, not `unload`: it fires on bfcache eviction too, and it is
    // the one the opener needs so the dock stops showing a placeholder.
    const onPageHide = (): void => {
      channel.postMessage({ kind: 'docked' } satisfies Hint);
    };
    channel.addEventListener('message', onMessage);
    globalThis.addEventListener('pagehide', onPageHide);

    return () => {
      channel.removeEventListener('message', onMessage);
      globalThis.removeEventListener('pagehide', onPageHide);
      channel.postMessage({ kind: 'docked' } satisfies Hint);
      channel.close();
    };
  }, [conversationId]);
}
