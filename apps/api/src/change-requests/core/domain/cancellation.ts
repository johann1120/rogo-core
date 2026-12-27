// The one error an aborted activity run rejects with (architecture-review
// Phase 5). Its `name` is deliberately `AbortError`: that is what
// `@temporalio/worker` checks (`isAbortError`) to report the attempt as
// CANCELLED rather than failed when the activity's cancellationSignal fired.
// The executor records the run as `failed` with this message; the workflow
// sees a CancelledFailure.

export const ACTIVITY_CANCELLED_MESSAGE = 'activity cancelled';

export class ActivityCancelledError extends Error {
  override readonly name = 'AbortError';

  constructor(message: string = ACTIVITY_CANCELLED_MESSAGE, options?: ErrorOptions) {
    super(message, options);
  }
}

// The worker shut down under the run (_plans/mvp-rework/01-session-resume.md, Decision 3): an
// interruption, not a person's cancel — the session's anchor is kept and the next drive of the
// same seat resumes it. A cancel like any other, so every existing handling holds; the session
// driver reads it off the abort reason.
export class WorkerInterruptedError extends ActivityCancelledError {
  constructor(message = 'Interrupted: the worker shut down while the step ran') {
    super(message);
  }
}

// The run's session lease was lost under it (01-session-resume, Decisions 1, 3 and 7): another
// driver took the session over after this one stopped renewing — a frozen container, a stalled
// event loop. An interruption like a worker shutdown: the anchor is kept, the step parks
// interrupted and the Dispatcher may resume it. Thrown by the session's driver, with the run's own
// error as its cause; the activity reads it and returns an interrupted result.
export const LEASE_LOST_MESSAGE = 'Interrupted: the run lost its session lease while the step ran';

// The same interruption when what failed was the save of the run's session after it ran — the
// driver's required anchor write threw on every try (_plans/cr-diagnosis-finds-the-cause.md 1.2).
// Recovery is a lost lease's (cause `lease_lost`, the Dispatcher resumes it); only the words differ,
// so the park says what happened. `innermost` is the store's own message, already bounded.
//
// The anchor-write failure itself is `SessionAnchorWriteError` (agent-execution's session-lease
// port). Activities may not import a port module (depcruise `activities-not-to-port-getters`), so
// the chain is read here by the error's name; `ANCHOR_WRITE_ERROR_NAME` is the name that class
// sets, and a spec holds the two together.
export const ANCHOR_WRITE_ERROR_NAME = 'SessionAnchorWriteError';

// The anchor-write failure in an error's cause chain, or null when there is none.
export function anchorWriteFailureOf(error: unknown): Error | null {
  const seen = new Set<unknown>();
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    if (seen.has(current)) return null;
    seen.add(current);
    if (current.name === ANCHOR_WRITE_ERROR_NAME) return current;
  }
  return null;
}

export function anchorWriteInterruptionMessage(innermost: string): string {
  return `Interrupted: the run's session could not be saved after it ran: ${innermost}`;
}

export class LeaseLostInterruptedError extends ActivityCancelledError {
  constructor(options?: ErrorOptions) {
    super(LEASE_LOST_MESSAGE, options);
  }
}

// Whether an error, or any error in its cause chain, is a lost lease's interruption.
export function isLeaseLostInterruption(error: unknown): boolean {
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    if (current instanceof LeaseLostInterruptedError) return true;
  }
  return false;
}

export function isInterruption(error: unknown, signal?: AbortSignal): boolean {
  return (
    error instanceof WorkerInterruptedError ||
    signal?.reason instanceof WorkerInterruptedError ||
    isLeaseLostInterruption(error)
  );
}
