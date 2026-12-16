'use client';

// The hook every model aid runs on (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 3b): it asks when the form says so and keeps the latest answer.
//
// - **When:** `run(draft)` asks now — the form calls it from an event (the
//   title losing focus with three or more words). `trigger` asks after a
//   pause: each change to it (the description as typed) restarts a timer of
//   `pauseMs`, and when it runs out the aid asks with the draft of that moment.
//   The value it starts with asks nothing. `enabled: false` asks nothing at
//   all (an existing work item whose title and description are unchanged).
// - **One at a time:** a new question aborts the one in flight, and an answer
//   to a question since replaced is dropped, so the last question asked is
//   the one answered. Leaving the form aborts it too.
// - **Nothing on failure:** a failed or aborted question leaves no
//   suggestions; the form never waits for the model and never hears of it.
// - **Dismiss** hides the aid for this draft: nothing is shown and nothing is
//   asked again until the form mounts afresh (the pane is keyed by the work
//   item it holds).
//
// `state` is `ready` whenever there are suggestions to show (a newer question
// may be in flight; they stay until its answer replaces them), `thinking`
// while the first answer is awaited, `idle` otherwise.

import { useEffect, useEffectEvent, useRef, useState } from 'react';

export type AidState = 'idle' | 'thinking' | 'ready';

/** Asks the model about a draft; aborts with the signal. May reject: that is "no suggestions". */
export type AidFetcher<D, T> = (draft: D, signal: AbortSignal) => Promise<readonly T[]>;

export interface AidOptions {
  /** Whether the aid may ask at all. Default true. */
  readonly enabled?: boolean;
  /** Asks after a pause in its changes: the description as typed. Compared with `Object.is`. */
  readonly trigger?: unknown;
  /** The pause, in ms. Default 1.5 s. */
  readonly pauseMs?: number;
}

export interface Aid<D, T> {
  readonly state: AidState;
  readonly suggestions: readonly T[];
  /** Ask now about this draft, replacing any question in flight. */
  readonly run: (draft: D) => void;
  /** Hide the aid for this draft, and stop asking. */
  readonly dismiss: () => void;
}

const NONE: readonly never[] = [];

export function useAid<D, T>(
  fetcher: AidFetcher<D, T>,
  draft: D,
  { enabled = true, trigger, pauseMs = 1500 }: AidOptions = {},
): Aid<D, T> {
  const [answer, setAnswer] = useState<readonly T[]>(NONE);
  const [asking, setAsking] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  // The question in flight, to abort and to tell its answer from a stale one.
  const inFlight = useRef<AbortController | null>(null);

  const settle = (question: AbortController, suggestions: readonly T[]) => {
    if (inFlight.current !== question) return;
    inFlight.current = null;
    setAnswer(suggestions);
    setAsking(false);
  };

  const run = (next: D) => {
    if (!enabled || dismissed) return;
    inFlight.current?.abort();
    const question = new AbortController();
    inFlight.current = question;
    setAsking(true);
    void (async () => {
      let suggestions: readonly T[] = NONE;
      try {
        suggestions = await fetcher(next, question.signal);
      } catch {
        // Failed or aborted: no suggestions.
      }
      settle(question, suggestions);
    })();
  };

  const dismiss = () => {
    inFlight.current?.abort();
    inFlight.current = null;
    setDismissed(true);
    setAsking(false);
  };

  // The pause: each change of `trigger` restarts the timer. When it fires, the
  // aid asks about the draft — and checks `enabled` — as they are then, not as
  // they were when the timer started.
  const askAfterPause = useEffectEvent(() => {
    run(draft);
  });
  const lastTrigger = useRef(trigger);
  useEffect(() => {
    if (Object.is(lastTrigger.current, trigger)) return;
    lastTrigger.current = trigger;
    const timer = setTimeout(() => {
      askAfterPause();
    }, pauseMs);
    return () => {
      clearTimeout(timer);
    };
  }, [trigger, pauseMs]);

  // Leaving the form aborts the question in flight.
  useEffect(
    () => () => {
      inFlight.current?.abort();
    },
    [],
  );

  let state: AidState = 'idle';
  if (!dismissed && answer.length > 0) state = 'ready';
  else if (!dismissed && asking) state = 'thinking';

  return { state, suggestions: dismissed ? NONE : answer, run, dismiss };
}
