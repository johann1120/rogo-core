// One bound on a wait (_plans/one-citation-reader-and-shared-helpers.md, 2.3 and 6.6): the
// promise's own settling, or the end of the wait — the bound passing, or the caller's `signal`
// aborting — whichever comes first.
//
// The order, fixed (the specs pin each step):
//   1. The work settles first: the timer is cleared and the abort listener removed, then the
//      returned promise settles as the work did — its value, or its own error unchanged.
//   2. The wait ends first — the bound passes, or `signal` aborts (already aborted at the call, it
//      ends at once and no timer starts): the timer is cleared and the listener removed, then
//      `onTimeout(by)` runs — the place to abort the work, so whatever the work records of a
//      cancelled call is in place before the caller hears — and only then does the returned
//      promise reject with `makeError(by)`. A throw from either of the two is the rejection
//      instead. The work settling while `onTimeout` aborts it is already late (step 3): once the
//      wait has ended, the work cannot win.
//   3. After the wait ended: a rejection of the work goes to `onLateRejection` (dropped when none
//      is given) and is never an unhandled rejection; a late value is dropped. A throw from
//      `onLateRejection` itself is the caller's bug and surfaces as an unhandled rejection.
//
// The bound: `null` waits for the work (and `signal`) alone, with no timer. A negative bound is 0,
// and so is NaN; a work already settled still wins at 0, since its reaction runs before the
// timer's turn. A bound past the timer's ceiling (2^31−1 ms, about 24.8 days), Infinity included,
// is no bound: `setTimeout` would fire such a timer after 1 ms.
//
// The copies Phase 6 (6.6) moves onto it, each an adapter:
//   - `structured-contract/completion/verifier.ts` `bounded`: makes the AbortController the check
//     runs under, `onTimeout` aborts it with "timed out after N ms", `makeError` a timeout error
//     its catch answers `{ unavailable }` for (the check's own failure keeps `{ unavailable, err }`
//     and `CompletionCheckBlockedError` is still rethrown); the bound is null when the check has
//     none.
//   - `decide/act/bounded.ts` `bounded`: `makeError: () => new ActTimeout()`, which
//     `act/still-open.ts` tells apart from other failures (debug, not warn), and
//     `onLateRejection` logs `decide.act.abandoned_rejected` at debug. Its negative bounds
//     (`deadline - Date.now()`) are 0 here as they are there.
//   - `cleanup/verification-attempt.ts` `bounded`: 10 s, `makeError` its "verification attempt
//     lookup timed out", no late-rejection report.
// `infrastructure/git/GitBaseMoves.ts` `within` never rejects — it resolves at the bound — and
// stays its own.

// Which end of the wait came first.
export type TimedOutBy = 'bound' | 'signal';

export interface WithTimeoutOptions {
  // The caller's own cancellation: aborting it ends the wait as the bound passing does.
  readonly signal?: AbortSignal;
  // Runs once the wait has ended, before the returned promise rejects.
  readonly onTimeout?: (by: TimedOutBy) => void;
  // The rejection when the wait ends. Not given: a `TimeoutError` naming `by` — "timed out after
  // N ms", or for the signal "aborted before it settled" with the signal's reason as its `cause`.
  readonly makeError?: (by: TimedOutBy) => Error;
  // The work's rejection after the wait ended.
  readonly onLateRejection?: (error: unknown) => void;
}

// The default rejection. Its name is the one `AbortSignal.timeout` gives its DOMException, which
// the provider adapters already read as "timed out".
export class TimeoutError extends Error {
  readonly by: TimedOutBy;

  constructor(by: TimedOutBy, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'TimeoutError';
    this.by = by;
  }
}

const TIMER_CEILING_MS = 2_147_483_647;

function boundOf(ms: number | null): number | null {
  if (ms === null || ms > TIMER_CEILING_MS) return null;
  return ms > 0 ? ms : 0;
}

function defaultError(by: TimedOutBy, bound: number | null, signal?: AbortSignal): Error {
  if (by === 'bound') return new TimeoutError(by, `timed out after ${String(bound)} ms`);
  return new TimeoutError(by, 'aborted before it settled', { cause: signal?.reason });
}

export function withTimeout<T>(
  promise: PromiseLike<T>,
  ms: number | null,
  options: WithTimeoutOptions = {},
): Promise<T> {
  const { signal, onTimeout, onLateRejection } = options;
  const bound = boundOf(ms);
  const makeError = options.makeError ?? ((by: TimedOutBy) => defaultError(by, bound, signal));
  return new Promise<T>((resolve, reject) => {
    let over = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const end = (): void => {
      over = true;
      clearTimeout(timer);
      if (onAbort !== undefined) signal?.removeEventListener('abort', onAbort);
    };
    const expire = (by: TimedOutBy): void => {
      if (over) return;
      end();
      try {
        onTimeout?.(by);
        reject(makeError(by));
      } catch (error) {
        // The caller's own callback failed; that failure is what it hears.
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- passed on as thrown, whatever it is
        reject(error);
      }
    };
    void Promise.resolve(promise).then(
      (value) => {
        if (over) return;
        end();
        resolve(value);
      },
      (error: unknown) => {
        if (over) {
          onLateRejection?.(error);
          return;
        }
        end();
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the work's own rejection, passed through unchanged
        reject(error);
      },
    );
    if (signal?.aborted === true) {
      expire('signal');
      return;
    }
    if (signal !== undefined) {
      onAbort = () => {
        expire('signal');
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
    if (bound !== null) {
      timer = setTimeout(() => {
        expire('bound');
      }, bound);
    }
  });
}
