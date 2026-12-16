// The frame every activity body runs in.
//
// `withCorrelation` re-enters the Phase 4 correlationStore ALS frame on the
// worker side. Workflows are restricted from `node:async_hooks`; the activity
// is the boundary that hydrates the frame so every downstream Pino line +
// port call carries the workflow's correlationId.
//
// `withActivity` is that frame plus the retry decision (architecture-review
// Phase 5): the system activities run under an unbounded retry policy, so an
// error that repeating cannot fix must say so. A `DomainError` (core/domain/
// errors.ts) is such an error, and it surfaces here as an ApplicationFailure
// with `nonRetryable: true` — Temporal honours the flag whatever the proxy's
// `nonRetryableErrorTypes` says — typed by the error's own name so the
// workflow can still tell a missing CR from an illegal transition. Every
// other error passes through untouched and is retried.
//
// Either way the error is logged first, with itself under `err` and inside the
// correlation frame (failure-logging-and-diagnosis 2.6): once it is an
// ApplicationFailure the stack and cause chain no longer reach a log line.

import { activityInfo } from '@temporalio/activity';
import { ApplicationFailure } from '@temporalio/common';
import { getLogger } from '../../../../logger.js';
import { withRunContext } from '../../../../run-context.js';
import { DomainError } from '../../../../shared/core/domain/errors.js';

// A frame copied from the one the activity interceptor opened (its CR, record and step), with
// this correlation id laid over it (run-logging 0.3).
export function withCorrelation<T>(correlationId: string, fn: () => Promise<T>): Promise<T> {
  return withRunContext({ correlationId }, fn);
}

// The activity's own name and attempt, when there is one (a unit caller has none).
function activityFields(): { activityType?: string; attempt?: number } {
  try {
    const info = activityInfo();
    return { activityType: info.activityType, attempt: info.attempt };
  } catch {
    // silent-catch-ok: probe — outside an activity there is no activity info
    return {};
  }
}

export function withActivity<T>(correlationId: string, fn: () => Promise<T>): Promise<T> {
  return withCorrelation(correlationId, async () => {
    try {
      return await fn();
    } catch (error: unknown) {
      if (error instanceof DomainError) {
        getLogger().warn(
          { err: error, ...activityFields(), nonRetryable: true },
          'activity.failed.non_retryable',
        );
        throw ApplicationFailure.create({
          message: error.message,
          type: error.name,
          nonRetryable: true,
          cause: error,
        });
      }
      getLogger().warn({ err: error, ...activityFields() }, 'activity.failed');
      throw error;
    }
  });
}
