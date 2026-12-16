// The worker's watch on one step slot (_plans/mvp-rework/04-join-any-session.md, "The watch"),
// over the CR store that keeps the requests (`CrStoreRunInterventions`). A poll, not a pub/sub
// message: a request written while the worker was busy or restarting is still seen, and the first
// poll runs at once, so a re-run of a slot whose step-in is pending stops at its first boundary.
// A failed poll is reported and the next one tries again; the run goes on.

import {
  noteText,
  type RunInterventionWatch,
  type RunNote,
  type StepInRequest,
} from '../ports/RunInterventions.port.js';

export interface InterventionSource {
  read(): Promise<StepInRequest | null>;
  // Every note on the slot, oldest first, each taken once.
  takeNotes(): Promise<RunNote[]>;
}

export interface InterventionWatchOptions {
  readonly everyMs: number;
  readonly onError: (error: unknown) => void;
}

// The watch, plus `poll()` for the adapter that knows a request just landed.
export interface PolledInterventionWatch extends RunInterventionWatch {
  poll(): Promise<void>;
}

export function watchIntervention(
  source: InterventionSource,
  options: InterventionWatchOptions,
): PolledInterventionWatch {
  const state: {
    stepIn: StepInRequest | null;
    stopped: boolean;
    polling: Promise<void> | null;
  } = { stepIn: null, stopped: false, polling: null };
  const notes: string[] = [];
  const stepInListeners: (() => void)[] = [];
  const noteListeners: (() => void)[] = [];

  const tell = (listeners: readonly (() => void)[]): void => {
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        options.onError(error);
      }
    }
  };

  const pollOnce = async (): Promise<void> => {
    try {
      const request = await source.read();
      if (!state.stopped && state.stepIn === null && request !== null) {
        state.stepIn = request;
        tell(stepInListeners);
      }
      const taken = await source.takeNotes();
      if (taken.length > 0 && !state.stopped) {
        notes.push(...taken.map((note) => noteText(note)));
        tell(noteListeners);
      }
    } catch (error) {
      options.onError(error);
    }
  };

  const poll = (): Promise<void> => {
    if (state.stopped) return Promise.resolve();
    // One poll at a time: a slow read is not overtaken by the next tick.
    state.polling ??= pollOnce().finally(() => {
      state.polling = null;
    });
    return state.polling;
  };

  const timer = setInterval(() => {
    void poll();
  }, options.everyMs);
  timer.unref();
  void poll();

  return {
    shouldStop: () => state.stepIn !== null,
    onStepIn: (listener) => {
      stepInListeners.push(listener);
      // Registered after the person stepped in: told at once.
      if (state.stepIn !== null) tell([listener]);
    },
    takeNote: () => notes.shift() ?? null,
    onNote: (listener) => {
      noteListeners.push(listener);
      if (notes.length > 0) tell([listener]);
    },
    stepIn: () => state.stepIn,
    stop: () => {
      state.stopped = true;
      clearInterval(timer);
    },
    poll,
  };
}
