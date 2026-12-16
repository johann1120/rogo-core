// The hard budget rules (post-deploy-bench 2.1): each fails a run on its own, no reference needed.
// One outcome per scenario. A failure whose cause is not the change's (a usage floor, the stack, a
// cancel) is not theirs to judge: `verdictOf` decides those on the cause.

import type { BenchReport, RuleOutcome } from '../framework/domain.js';
import type { BudgetRule } from '../framework/ports.js';

function noParams(params: Readonly<Record<string, unknown>>): string | null {
  const extra = Object.keys(params).filter((key) => key !== 'rule');
  return extra.length === 0 ? null : `takes no parameters (got ${extra.join(', ')})`;
}

function perScenario(
  rule: string,
  report: BenchReport,
  judge: (scenario: string) => { failed: boolean; reason: string },
): RuleOutcome[] {
  return report.scenarios.map(({ scenario }) => {
    const { failed, reason } = judge(scenario);
    return { rule, scenario, outcome: failed ? 'fail' : 'pass', reason };
  });
}

// A scenario run that failed on the change itself: a step's model or contract, a gate that never
// converged.
export const scenariosCompletedRule: BudgetRule = {
  id: 'hard.scenarios-completed',
  kind: 'hard',
  check: noParams,
  evaluate({ report }) {
    return perScenario('hard.scenarios-completed', report, (scenario) => {
      const regressions = report.failures.filter(
        (failure) => failure.scenario === scenario && failure.cause === 'regression',
      );
      return regressions.length === 0
        ? { failed: false, reason: 'no run failed on the change' }
        : {
            failed: true,
            reason: regressions.map((failure) => failure.reason).join('; '),
          };
    });
  },
};

// A run whose triage chose another depth than the scenario expects measured another thing.
export const depthMatchedRule: BudgetRule = {
  id: 'hard.depth-matched',
  kind: 'hard',
  check: noParams,
  evaluate({ report }) {
    return perScenario('hard.depth-matched', report, (scenario) => {
      const summary = report.scenarios.find((s) => s.scenario === scenario);
      const off = summary?.depthMismatched ?? 0;
      return off === 0
        ? { failed: false, reason: 'every run had the expected depth' }
        : {
            failed: true,
            reason: `${String(off)} of ${String(summary?.runs ?? 0)} run(s) not at depth ${summary?.expectedDepth ?? '?'}`,
          };
    });
  },
};

// The seed judge refused the seed a scenario needs: the intake or triage it captured is not fit.
export const seedAcceptedRule: BudgetRule = {
  id: 'hard.seed-accepted',
  kind: 'hard',
  check: noParams,
  evaluate({ report }) {
    return perScenario('hard.seed-accepted', report, (scenario) => {
      const refused = report.failures.find(
        (failure) => failure.scenario === scenario && failure.cause === 'seed_refused',
      );
      return refused === undefined
        ? { failed: false, reason: 'its seed was accepted or reused' }
        : { failed: true, reason: refused.reason };
    });
  },
};

// No record of the scenario's runs was refused at a hand-off (plan-review-on-the-shared-doer-
// reviewer-base 0.6): a reviewer or the planner that could not read the delivery it was handed —
// CR-16's "exact delivery obligation ledger is malformed or has changed". Read off every measured
// run of the scenario, completed or partial (`planning.handoffRefusals`). Evidence that is
// unavailable — no run measured, a run whose records were read without their failures, a run that
// never reached the hand-off — fails the rule: it is never counted as zero refusals.
export const noHandoffRefusalRule: BudgetRule = {
  id: 'hard.no-handoff-refusal',
  kind: 'hard',
  check: noParams,
  evaluate({ report }) {
    return perScenario('hard.no-handoff-refusal', report, (scenario) => {
      const crs = report.crs.filter((cr) => cr.scenario === scenario);
      if (crs.length === 0) {
        return { failed: true, reason: 'no run of it was measured: no evidence of its hand-offs' };
      }
      const unavailable = crs.filter((cr) => cr.planning?.handoffRefusals == null);
      const refused = crs.filter((cr) => (cr.planning?.handoffRefusals ?? 0) > 0);
      if (refused.length > 0) {
        return {
          failed: true,
          reason: refused
            .map(
              (cr) =>
                `CR-${String(cr.crNumber)}: ${String(cr.planning?.handoffRefusals)} refused — ${(cr.planning?.refusals ?? []).join('; ')}`,
            )
            .join(' · '),
        };
      }
      if (unavailable.length > 0) {
        return {
          failed: true,
          reason: `evidence unavailable, never counted as zero: ${unavailable
            .map(
              (cr) => `CR-${String(cr.crNumber)} ${cr.planning?.handoffEvidence ?? 'not measured'}`,
            )
            .join(', ')}`,
        };
      }
      return { failed: false, reason: `no hand-off refused in ${String(crs.length)} run(s)` };
    });
  },
};
