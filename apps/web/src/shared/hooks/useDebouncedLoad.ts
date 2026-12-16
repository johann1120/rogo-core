'use client';

// A read that follows what the person is typing or picking: started `delayMs` after `key`
// last changed, the one before it abandoned. `key` names what is read — a search, a set of
// picks — and null reads nothing.
//
// Until the read for the current key has settled the result is `loading`, so a screen never
// shows an answer to a question it is no longer asking. That is derived from the key, not set
// from the effect: the settled result remembers which key it answered.

import { useEffect, useEffectEvent, useState } from 'react';

export type Loaded<T> =
  | { readonly state: 'loading' }
  | { readonly state: 'done'; readonly value: T }
  | { readonly state: 'failed'; readonly error: unknown };

interface Settled<T> {
  readonly key: string;
  readonly result: Loaded<T>;
}

export function useDebouncedLoad<T>(
  key: string | null,
  load: (key: string, signal: AbortSignal) => Promise<T>,
  delayMs: number,
): Loaded<T> | null {
  const [settled, setSettled] = useState<Settled<T> | null>(null);
  const run = useEffectEvent((forKey: string, signal: AbortSignal) => load(forKey, signal));

  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      run(key, controller.signal).then(
        (value) => {
          if (!controller.signal.aborted) setSettled({ key, result: { state: 'done', value } });
        },
        (error: unknown) => {
          if (!controller.signal.aborted) setSettled({ key, result: { state: 'failed', error } });
        },
      );
    }, delayMs);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, delayMs]);

  if (key === null) return null;
  return settled?.key === key ? settled.result : { state: 'loading' };
}
