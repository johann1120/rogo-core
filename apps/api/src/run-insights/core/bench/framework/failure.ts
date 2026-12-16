// A failed step's typed failure, as the bench reads it (post-deploy-bench 2.2). The executor already
// classifies every failed attempt (`activity_records.failure_class`, `FailureClass`); `cr-test`
// reads the class off the failed record and hands the bench this cause in its verdict, so nothing
// downstream matches on error text.
//
//   provider_error / provider_unavailable, detail exhausted | rate_limited → subscription_unavailable
//   provider_error / provider_unavailable, detail auth                     → configuration
//   kind infrastructure (any other provider class, a dropped push)         → infrastructure
//   kind model | validation (a ceiling, no submit, rejected submits, …)   → regression
//   kind delivery                                                          → infrastructure
//   source cancelled                                                       → cancelled
//   kind unknown                                                           → infrastructure

import type { FailureClass } from '@rogo/api-schemas';
import type { BenchFailureCause } from './domain.js';

const USAGE_FLOOR = new Set(['exhausted', 'rate_limited']);

export function benchCauseOf(failure: FailureClass): BenchFailureCause {
  if (failure.source === 'cancelled') return 'cancelled';
  const fromProvider =
    failure.source === 'provider_error' || failure.source === 'provider_unavailable';
  if (fromProvider && USAGE_FLOOR.has(failure.detail)) return 'subscription_unavailable';
  if (fromProvider && failure.detail === 'auth') return 'configuration';
  switch (failure.kind) {
    case 'model':
    case 'validation': {
      return 'regression';
    }
    case 'infrastructure':
    case 'delivery':
    case 'unknown': {
      return 'infrastructure';
    }
  }
}

// Which cause wins when one run's steps failed several ways: the one nearest the outside world
// first, so a usage floor is never read as the regression it caused downstream.
const CAUSE_ORDER: readonly BenchFailureCause[] = [
  'cancelled',
  'superseded',
  'configuration',
  'subscription_unavailable',
  'capability_unavailable',
  'infrastructure',
  'seed_refused',
  'regression',
];

/** The cause of a run whose steps failed with these causes; null when there were none. */
export function dominantCause(causes: readonly BenchFailureCause[]): BenchFailureCause | null {
  return CAUSE_ORDER.find((cause) => causes.includes(cause)) ?? null;
}
