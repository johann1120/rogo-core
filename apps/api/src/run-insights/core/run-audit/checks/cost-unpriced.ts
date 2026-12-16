// `cost.unpriced@1` (rogo-admin's "unpriced" panel): a model session on a provider route billed per
// call has no price (`api_cost_usd` NULL — billed, amount unknown). A run on a subscription (a
// harness's own login on a plan) has no price by design: counted, never failed.

import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import { attemptEvidence, sessionFacts } from './reads.js';

export const costUnpriced: AuditCheck = {
  id: 'cost.unpriced@1',
  title: 'Every model session on a billed route has a price',
  severity: 'advisory',
  run(view) {
    let modelSessions = 0;
    let unpricedSubscription = 0;
    const findings: FindingDraft[] = [];
    for (const attempt of view.attempts) {
      for (const session of attempt.sessions.map((row) => sessionFacts(row))) {
        if (session.route === 'none') continue;
        modelSessions += 1;
        if (session.costUsd !== null) continue;
        if (session.route === 'subscription') {
          unpricedSubscription += 1;
          continue;
        }
        const route = `${session.provider ?? 'unknown'}/${session.model ?? 'unknown'}`;
        findings.push(
          findingOf('advisory', {
            category: 'cost_unpriced',
            target: 'rogo_harness',
            title: `A ${attempt.activityType} session on ${route} has no price`,
            step: attempt.activityType,
            key: route,
            evidence: [attemptEvidence(attempt, `session ${session.id ?? '?'}`)],
          }),
        );
      }
    }
    return resultOf(modelSessions > 0, findings, {
      unpriced: findings.length,
      unpricedSubscriptionSessions: unpricedSubscription,
    });
  },
};
