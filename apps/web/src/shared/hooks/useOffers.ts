'use client';

// A subject's offers on a page (_plans/next-actions.md 4.5): read through the one route, again
// whenever `key` moves (the subject's version as the page knows it — a park's id and the
// projection's seq), and after an act. Null while the first read is out; an empty list when it
// waits on nothing or the read failed (the page then shows no offers, never stale ones).

import type { ActionOffer, ActResult, CommandOffer, SubjectRef } from '@rogo/api-schemas';
import { useCallback, useEffect, useState } from 'react';

import type { BrowserApi } from '../lib/browserApi';
import { actOn, fetchOffers } from '../lib/nextActionsClient';

export interface Offers {
  readonly offers: readonly ActionOffer[] | null;
  readonly act: (offer: CommandOffer, args?: Record<string, unknown>) => Promise<ActResult>;
  readonly reload: () => void;
}

export function useOffers(api: BrowserApi, ref: SubjectRef | null, key: string): Offers {
  const [offers, setOffers] = useState<readonly ActionOffer[] | null>(null);
  const [reads, setReads] = useState(0);
  const type = ref?.type ?? null;
  const id = ref?.id ?? null;
  const none = type === null || id === null;
  // Losing its subject drops what was read, so the next subject shows none until it is read;
  // set while rendering (React re-renders at once), never from an effect.
  const [wasNone, setWasNone] = useState(none);
  if (none !== wasNone) {
    setWasNone(none);
    if (none) setOffers([]);
  }
  // `key` and `reads` are what makes it read again: the subject moved, or an act was sent.
  // biome-ignore lint/correctness/useExhaustiveDependencies: key and reads are re-read triggers
  useEffect(() => {
    if (type === null || id === null) return;
    let live = true;
    fetchOffers(api, { type, id }).then(
      (view) => {
        if (live) setOffers(view.offers);
      },
      () => {
        if (live) setOffers([]);
      },
    );
    return () => {
      live = false;
    };
  }, [api, type, id, key, reads]);
  const act = useCallback(
    async (offer: CommandOffer, args?: Record<string, unknown>) => {
      const result = await actOn(api, offer, args);
      if (result.status === 'refused') setOffers(result.offers);
      return result;
    },
    [api],
  );
  const reload = useCallback(() => {
    setReads((n) => n + 1);
  }, []);
  return { offers: none ? [] : offers, act, reload };
}
