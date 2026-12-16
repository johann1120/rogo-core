// What went wrong with a request to a provider, in one vocabulary whatever the
// harness or the kind (_plans/llm-provider-design/design.md, D10, R26).
//
// The classes are what a person and the fallback (D7) act on: a rate limit
// clears with time or another route, an unreachable host or a server error
// fails over, a timeout may, a bad request or a refused credential never does
// — another provider would refuse the same request or the same mistake.
export type ErrorClass =
  // A plan's usage used up until its window resets — a subscription's, not a
  // provider's (subscription-fallback D7). It carries `resetsAt` where the
  // vendor says.
  | 'exhausted'
  | 'rate_limited'
  | 'unreachable'
  | 'server_error'
  | 'timeout'
  | 'bad_request'
  | 'auth'
  | 'unknown';

// The classes a run fails over on (D7, R41).
export const FAILOVER_CLASSES: ReadonlySet<ErrorClass> = new Set([
  'rate_limited',
  'unreachable',
  'server_error',
  'timeout',
]);

// The classes a subscription run moves to its next link on
// (subscription-fallback D6): everything another vendor's plan could answer —
// the plan used up, rate-limited, down, failing or silent, or its login
// refused. A bad request is not: the next link would refuse it too.
export const SUBSCRIPTION_FAILOVER_CLASSES: ReadonlySet<ErrorClass> = new Set([
  'exhausted',
  'rate_limited',
  'unreachable',
  'server_error',
  'timeout',
  'auth',
]);

// An HTTP answer's class, for a caller that sees the status itself (a probe,
// discovery, a one-shot call) rather than a harness's text.
export function httpStatusClass(status: number): ErrorClass {
  if (status === 429) return 'rate_limited';
  if (status === 401 || status === 403) return 'auth';
  if (status === 408 || status === 504) return 'timeout';
  if (status >= 500) return 'server_error';
  if (status >= 400) return 'bad_request';
  return 'unknown';
}

// A step's provider did not answer before the step started (D11): the run fails
// at once, naming the provider and why, instead of minutes later inside the
// harness's own retries.
export class ProviderUnavailableError extends Error {
  constructor(
    readonly providerId: string,
    readonly url: string,
    reason: string,
    readonly errorClass: ErrorClass,
  ) {
    super(`provider '${providerId}' at ${url} is not answering: ${reason}`);
    this.name = 'ProviderUnavailableError';
  }
}

// The probe failures that fail a step before it starts: no host and no answer.
// A rate limit or a server error on the model list may not stop the request
// itself, so those still go to the harness.
export const UNAVAILABLE_CLASSES: ReadonlySet<ErrorClass> = new Set(['unreachable', 'timeout']);
