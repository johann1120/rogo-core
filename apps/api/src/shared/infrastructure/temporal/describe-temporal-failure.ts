// A failure as the Temporal layer reads it (_plans/failure-logging-and-diagnosis.md, 1.2):
// the portable description (shared/core/domain/describe-failure.ts, without a stack) plus
// what only Temporal's failure classes say — which kind of failure it was, the timeout
// type, retryability, the ApplicationFailure type, and the activity that failed.
//
// Imports only `@temporalio/common`, so it is safe in the workflow bundle (the same
// classes `@temporalio/workflow` re-exports). Its output is plain JSON with no
// undefined field: it rides in workflow payloads, and carries no stack.

import {
  ActivityFailure,
  ApplicationFailure,
  CancelledFailure,
  ChildWorkflowFailure,
  ServerFailure,
  TemporalFailure,
  TerminatedFailure,
  TimeoutFailure,
} from '@temporalio/common';

import {
  causeChainOf,
  describeFailure,
  type FailureDescription,
} from '../../core/domain/describe-failure.js';

export type FailureKind =
  | 'application'
  | 'timeout'
  | 'server'
  | 'cancelled'
  | 'terminated'
  | 'unknown';

export interface TemporalFailureDescription extends Omit<FailureDescription, 'stack'> {
  failureKind: FailureKind;
  timeoutType?: string;
  nonRetryable?: boolean;
  // ApplicationFailure.type — the thrown error's name when Temporal converted it.
  applicationType?: string;
  // From the outermost ActivityFailure on the chain.
  activityType?: string;
  activityId?: string;
}

function isWrapper(link: unknown): boolean {
  return link instanceof ActivityFailure || link instanceof ChildWorkflowFailure;
}

function kindOf(link: TemporalFailure): FailureKind {
  if (link instanceof ApplicationFailure) return 'application';
  if (link instanceof TimeoutFailure) return 'timeout';
  if (link instanceof ServerFailure) return 'server';
  if (link instanceof CancelledFailure) return 'cancelled';
  if (link instanceof TerminatedFailure) return 'terminated';
  return 'unknown';
}

// The Temporal failure that says what happened: the first one on the chain under the
// ActivityFailure / ChildWorkflowFailure wrappers (a RecordedActivityFailure above them
// is no Temporal failure and is passed over). A TimeoutFailure whose cause is the last
// attempt's ApplicationFailure is still a timeout.
function meaningfulOf(chain: unknown[]): TemporalFailure | undefined {
  for (const link of chain) {
    if (link instanceof TemporalFailure && !isWrapper(link)) return link;
  }
  return undefined;
}

export function describeTemporalFailure(error: unknown): TemporalFailureDescription {
  const portable = describeFailure(error);
  const chain = causeChainOf(error);
  const activity = chain.find((link): link is ActivityFailure => link instanceof ActivityFailure);
  const meaningful = meaningfulOf(chain);

  const timeoutType = meaningful instanceof TimeoutFailure ? meaningful.timeoutType : undefined;
  const nonRetryable =
    meaningful instanceof ApplicationFailure || meaningful instanceof ServerFailure
      ? meaningful.nonRetryable
      : undefined;
  const applicationType = meaningful instanceof ApplicationFailure ? meaningful.type : undefined;

  return {
    ...portable,
    failureKind: meaningful === undefined ? 'unknown' : kindOf(meaningful),
    ...(typeof timeoutType === 'string' && { timeoutType }),
    ...(typeof nonRetryable === 'boolean' && { nonRetryable }),
    ...(typeof applicationType === 'string' && applicationType !== '' && { applicationType }),
    ...(activity !== undefined &&
      activity.activityType !== '' && {
        activityType: activity.activityType,
      }),
    ...(typeof activity?.activityId === 'string' &&
      activity.activityId !== '' && { activityId: activity.activityId }),
  };
}
