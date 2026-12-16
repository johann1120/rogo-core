// `subscriptions.failovers@1`: a run failed over from one subscription to the next mid-run — its
// plan ran out, it was rate-limited, its vendor failed. Findings name from, to and why.

import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import { attemptEvidence, sessionFacts, textOf } from './reads.js';

export const subscriptionsFailovers: AuditCheck = {
  id: 'subscriptions.failovers@1',
  title: 'No run failed over between subscriptions',
  severity: 'advisory',
  run(view) {
    let onSubscription = 0;
    const findings: FindingDraft[] = [];
    for (const attempt of view.attempts) {
      for (const session of attempt.sessions.map((row) => sessionFacts(row))) {
        if (session.route === 'subscription') onSubscription += 1;
        const from = session.failedOverFrom;
        if (from === null) continue;
        const fromLink = `${textOf(from, 'harness') ?? '?'}/${textOf(from, 'model') ?? '?'}`;
        const toLink = `${session.harness ?? '?'}/${session.model ?? '?'}`;
        const why = textOf(from, 'errorClass') ?? 'unknown';
        findings.push(
          findingOf('advisory', {
            category: 'subscription_failover',
            target: 'rogo_harness',
            title: `${attempt.activityType} failed over from ${fromLink} to ${toLink} (${why})`,
            step: attempt.activityType,
            key: `${fromLink}>${toLink}:${why}`,
            evidence: [attemptEvidence(attempt, `session ${session.id ?? '?'}`)],
          }),
        );
      }
    }
    return resultOf(onSubscription > 0, findings);
  },
};
