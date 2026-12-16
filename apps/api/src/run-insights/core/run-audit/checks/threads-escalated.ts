// `threads.escalated@1` (`audit@5`, design-review-convergence 8.5, 8.9): a review thread that went
// to a person — the doer disagreed twice and its reviewer still disputed it. Advisory: escalation
// is the protocol working, but each one is a disagreement neither model settled, worth a look at
// the finding, the reply and the document behind them. One finding per thread, on the reviewer
// that kept it open. Not applicable to a record without the threads part, or with no threads.

import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import { threadsOf } from './review-reads.js';

export const threadsEscalated: AuditCheck = {
  id: 'threads.escalated@1',
  title: 'No review thread had to go to a person',
  severity: 'advisory',
  run(view) {
    const threads = threadsOf(view) ?? [];
    const escalated = threads.filter((thread) => thread.state === 'escalated');
    const findings: FindingDraft[] = escalated.map((thread) => {
      const about = thread.obligationId === null ? '' : ` (${thread.obligationId})`;
      return findingOf('advisory', {
        category: 'thread_escalated',
        target: 'target_documents',
        title: `${thread.threadId} at ${thread.stepId} went to a person after ${String(thread.disagreeRounds)} disagree replies${about}`,
        step: thread.openedBy ?? thread.stepId,
        key: `${thread.stepId}/${thread.threadId}`,
        evidence: [
          {
            role: 'review-threads',
            note: `${thread.stepId} ${thread.threadId}, escalated in round ${String(thread.escalatedRound ?? '?')}`,
          },
        ],
      });
    });
    return resultOf(threads.length > 0, findings, {
      threads: threads.length,
      escalated: escalated.length,
    });
  },
};
