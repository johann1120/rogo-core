'use client';

// An Ask's window and the button's side of it (_plans/intake-reruns-and-ask-about-intake.md, 4.7;
// the CR assistant's before it, conversation-windows-and-detail-level 4.4): every Ask opens in its
// own window by default, one window per conversation, whichever way it was opened. The button does
// not know the person's Ask before the server finds it, so its first click opens the start's
// opener route (`/conversations/assist/<kind>/<subjectId>`), which names its window by the
// conversation once it has one. An open Ask window says which conversation it holds on the start's
// channel — hints only, as the pop-out's: a lost one costs a second window, never a message — so the
// next click opens that conversation's own window name, which focuses it. Nothing is stored.

import { useCallback, useEffect, useState } from 'react';

import {
  conversationPopOutPath,
  conversationWindowName,
  openWindow,
} from '@/agent-execution/components/agent-session/popout';

import { type AskStart, askOpenerPath, askStartName } from './askRef';

type Hint =
  | { readonly kind: 'assistant'; readonly conversationId: string }
  | { readonly kind: 'gone'; readonly conversationId: string }
  | { readonly kind: 'who' };

type StartKey = Pick<AskStart, 'kind' | 'subjectId' | 'customerId'>;

function channelOf(name: string): BroadcastChannel | null {
  try {
    return new BroadcastChannel(name);
  } catch {
    // No BroadcastChannel (older Safari): no hints, so every click opens the opener route.
    return null;
  }
}

// The button's side: the conversation an open Ask window on the start holds, if one said so; and
// the open, straight from the click. Null from `open`: the browser blocked the window.
export function useAskWindow(start: StartKey): { readonly open: () => Window | null } {
  const { kind, subjectId, customerId } = start;
  const key: StartKey = {
    kind,
    ...(subjectId !== undefined && { subjectId }),
    ...(customerId !== undefined && { customerId }),
  };
  const name = askStartName(key);
  const opener = askOpenerPath(key);
  const [known, setKnown] = useState<string | null>(null);
  useEffect(() => {
    const channel = channelOf(name);
    if (channel === null) return;
    channel.addEventListener('message', (event: MessageEvent<Hint>) => {
      if (event.data.kind === 'assistant') setKnown(event.data.conversationId);
      if (event.data.kind === 'gone') {
        const gone = event.data.conversationId;
        setKnown((current) => (current === gone ? null : current));
      }
    });
    // A window opened before this page loaded answers.
    channel.postMessage({ kind: 'who' } satisfies Hint);
    return () => {
      channel.close();
    };
  }, [name]);

  const open = useCallback(
    (): Window | null =>
      known === null
        ? openWindow(opener, name)
        : openWindow(conversationPopOutPath(known), conversationWindowName(known)),
    [opener, name, known],
  );
  return { open };
}

// The window's side: named by its conversation, at its own address, and saying so on the start's
// channel until it goes. Null start: not an Ask's window (nothing to say).
export function useAskWindowHints(start: StartKey | null, conversationId: string | null): void {
  const name =
    start === null
      ? null
      : askStartName({
          kind: start.kind,
          ...(start.subjectId !== undefined && { subjectId: start.subjectId }),
          ...(start.customerId !== undefined && { customerId: start.customerId }),
        });
  useEffect(() => {
    if (name === null || conversationId === null) return;
    globalThis.window.name = conversationWindowName(conversationId);
    const path = conversationPopOutPath(conversationId);
    if (globalThis.location.pathname !== path) globalThis.history.replaceState(null, '', path);
    const channel = channelOf(name);
    if (channel === null) return;
    const say = (): void => {
      channel.postMessage({ kind: 'assistant', conversationId } satisfies Hint);
    };
    const onMessage = (event: MessageEvent<Hint>): void => {
      if (event.data.kind === 'who') say();
    };
    const onPageHide = (): void => {
      channel.postMessage({ kind: 'gone', conversationId } satisfies Hint);
    };
    channel.addEventListener('message', onMessage);
    globalThis.addEventListener('pagehide', onPageHide);
    say();
    return () => {
      channel.removeEventListener('message', onMessage);
      globalThis.removeEventListener('pagehide', onPageHide);
      onPageHide();
      channel.close();
    };
  }, [name, conversationId]);
}
