'use client';

// THE data hook for the design-review surface. Every fetch and every mutation
// in this feature happens here (conventions.md: "data fetching and mutation in
// hooks, rendering in components"); the components below take typed props and
// `on*` callbacks and never touch the network.
//
// No socket and no context: this surface has no agent session and no
// transcript, and the tree is one level deep (surface → section card), so
// per-section dispositions fan out as props.

import type { DesignReviewVerdict } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useCallback, useEffect, useEffectEvent, useReducer, useState } from 'react';

import {
  fetchDesignReviewState,
  postDesignReviewVerdict,
} from '@/change-requests/lib/designReviewClient';

import {
  type DispositionVerb,
  foldReview,
  initialReviewState,
  type ReviewUiState,
} from './reviewReducer';

// The CR snapshot poll cadence (AssessmentSurface). Polling is how a revision
// published mid-review reaches the reviewer: the hydrate swaps the redline and
// the reducer drops dispositions given against text that no longer exists.
const POLL_MS = 2500;

export interface UseDesignReviewArgs {
  readonly apiUrl: string;
  readonly accessToken: string;
  readonly crId: string;
  // null until the workflow has opened the design_review_l1 ticket; every
  // effect and callback no-ops until it exists.
  readonly ticketId: string | null;
}

export interface DesignReviewApi {
  readonly state: ReviewUiState;
  readonly loading: boolean;
  readonly busy: boolean;
  readonly setDisposition: (sectionId: string, verb: DispositionVerb, note: string) => void;
  readonly clearDisposition: (sectionId: string) => void;
  readonly answerQuestion: (questionId: string, text: string) => void;
  readonly submitVerdict: (verdict: DesignReviewVerdict) => Promise<void>;
  readonly refresh: () => void;
}

export function useDesignReview({
  apiUrl,
  accessToken,
  crId,
  ticketId,
}: UseDesignReviewArgs): DesignReviewApi {
  const [state, dispatch] = useReducer(foldReview, undefined, initialReviewState);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  // Read inside the interval without re-arming it on every state change.
  const getDone = useEffectEvent(() => state.verdictPosted);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadToken is the manual-refresh trigger — bumping it is what re-runs this effect
  useEffect(() => {
    if (ticketId === null) return;
    const controller = new AbortController();
    let cancelled = false;

    const load = (): void => {
      fetchDesignReviewState(apiUrl, accessToken, crId, ticketId, controller.signal)
        .then((review) => {
          if (cancelled) return;
          dispatch({ kind: 'hydrate', review });
        })
        .catch((error: unknown) => {
          if (cancelled || controller.signal.aborted) return;
          dispatch({
            kind: 'failed',
            message: errorMessage(error, 'could not load the design review'),
          });
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    };

    load();
    const timer = setInterval(() => {
      // Once the verdict is in, the ticket is resolved and the payload is
      // frozen — polling it would be a request per 2.5s for a receipt.
      if (!getDone()) load();
    }, POLL_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
      controller.abort();
    };
  }, [apiUrl, accessToken, crId, ticketId, reloadToken]);

  const setDisposition = useCallback(
    (sectionId: string, verb: DispositionVerb, note: string): void => {
      dispatch({ kind: 'dispositionSet', sectionId, disposition: { verb, note } });
    },
    [],
  );

  const clearDisposition = useCallback((sectionId: string): void => {
    dispatch({ kind: 'dispositionCleared', sectionId });
  }, []);

  const answerQuestion = useCallback((questionId: string, text: string): void => {
    dispatch({ kind: 'answerSet', questionId, text });
  }, []);

  const refresh = useCallback((): void => {
    setReloadToken((token) => token + 1);
  }, []);

  const submitVerdict = useCallback(
    async (verdict: DesignReviewVerdict): Promise<void> => {
      if (ticketId === null) return;
      setBusy(true);
      try {
        await postDesignReviewVerdict(apiUrl, accessToken, crId, ticketId, verdict);
        dispatch({ kind: 'verdictAccepted' });
      } catch (error: unknown) {
        // A 409 means the reviewer was looking at a revision that has moved
        // on. Say so, then re-read: the next hydrate replaces the redline.
        dispatch({
          kind: 'failed',
          message: errorMessage(error, 'could not submit the verdict'),
        });
        setReloadToken((token) => token + 1);
      } finally {
        setBusy(false);
      }
    },
    [apiUrl, accessToken, crId, ticketId],
  );

  return {
    state,
    loading,
    busy,
    setDisposition,
    clearDisposition,
    answerQuestion,
    submitVerdict,
    refresh,
  };
}
