// A run's verdict (post-deploy-bench 2.2): `green | red | skipped | error`, and the rule or cause
// that decided it. Pure: the report, its reference (or none) and the budgets the config resolved
// to. Decided on typed failure causes, never on error text. Precedence, first match wins:
//
//   1. a run stopped from outside — a failure `cancelled` or `superseded`     → skipped
//   2. a budget rule failed (hard or relative), or a failure the change caused
//      (`regression`, `seed_refused`) with no rule configured to say so       → red
//   3. a failure the stack or the config caused (`infrastructure`,
//      `configuration`) or one nothing classified                            → error
//   4. a usage floor or a step this stack cannot run (`subscription_
//      unavailable`, `capability_unavailable`)                                → skipped
//   5. nothing measured at all                                                → error
//   6. otherwise                                                              → green
//
// So a regression found in one scenario is red even when another hit a usage floor (2 before 4),
// and a partial run — a scenario skipped for usage, the rest within budget — is skipped, not green:
// promotion reads green only.

import type {
  BenchFailure,
  BenchFailureCause,
  BenchReport,
  RuleOutcome,
  VerdictRecord,
} from './domain.js';
import { dominantCause } from './failure.js';
import type { BudgetRule } from './ports.js';

/** A config's budget entry, resolved to its registered rule. */
export interface ResolvedBudget {
  rule: BudgetRule;
  params: Readonly<Record<string, unknown>>;
}

const OUTSIDE: ReadonlySet<BenchFailureCause> = new Set(['cancelled', 'superseded']);
const CHANGE: ReadonlySet<BenchFailureCause> = new Set(['regression', 'seed_refused']);
const STACK: ReadonlySet<BenchFailureCause> = new Set(['infrastructure', 'configuration']);
const UNAVAILABLE: ReadonlySet<BenchFailureCause> = new Set([
  'subscription_unavailable',
  'capability_unavailable',
]);

function causesIn(failures: readonly BenchFailure[], set: ReadonlySet<BenchFailureCause>) {
  return failures.flatMap((failure) =>
    failure.cause !== undefined && set.has(failure.cause) ? [failure.cause] : [],
  );
}

function firstOf(
  failures: readonly BenchFailure[],
  cause: BenchFailureCause,
): BenchFailure | undefined {
  return failures.find((failure) => failure.cause === cause);
}

function where(failure: BenchFailure | undefined): string {
  if (failure === undefined) return '';
  const step = failure.step === undefined ? '' : ` at ${failure.step}`;
  return `${failure.scenario}${step}: ${failure.reason}`;
}

export function verdictOf(
  report: BenchReport,
  reference: { report: BenchReport; runId: string } | null,
  budgets: readonly ResolvedBudget[],
): VerdictRecord {
  const outcomes: RuleOutcome[] = budgets.flatMap(({ rule, params }) =>
    rule.evaluate({ report, reference: reference?.report ?? null, params }),
  );
  const decided = (
    verdict: VerdictRecord['verdict'],
    decidedBy: string,
    reason: string,
  ): VerdictRecord => ({
    verdict,
    decidedBy,
    reason,
    reference:
      reference === null
        ? null
        : { runId: reference.runId, label: reference.report.label, date: reference.report.date },
    outcomes,
  });
  const { failures } = report;

  const outside = dominantCause(causesIn(failures, OUTSIDE));
  if (outside !== null) {
    return decided('skipped', `cause:${outside}`, where(firstOf(failures, outside)));
  }
  const failed = outcomes.find((outcome) => outcome.outcome === 'fail');
  if (failed !== undefined) {
    const scenario = failed.scenario === null ? '' : `${failed.scenario}: `;
    return decided('red', `rule:${failed.rule}`, `${scenario}${failed.reason}`);
  }
  // The change's own failures are red without a rule saying so, too.
  const change = dominantCause(causesIn(failures, CHANGE));
  if (change !== null) return decided('red', `cause:${change}`, where(firstOf(failures, change)));
  const stack = dominantCause(causesIn(failures, STACK));
  if (stack !== null) return decided('error', `cause:${stack}`, where(firstOf(failures, stack)));
  const unclassified = failures.find((failure) => failure.cause === undefined);
  if (unclassified !== undefined) {
    return decided('error', 'cause:unclassified', where(unclassified));
  }
  const unavailable = dominantCause(causesIn(failures, UNAVAILABLE));
  if (unavailable !== null) {
    return decided('skipped', `cause:${unavailable}`, where(firstOf(failures, unavailable)));
  }
  if (report.crs.length === 0) return decided('error', 'nothing-measured', 'no run was measured');
  const reason =
    reference === null
      ? 'every hard rule held; no reference, so the relative rules were not applied'
      : 'every rule held';
  return decided('green', 'all-rules', reason);
}
