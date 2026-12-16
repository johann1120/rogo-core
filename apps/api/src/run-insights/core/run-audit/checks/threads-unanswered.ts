// `threads.unanswered@1` (`audit@5`, design-review-convergence 8.9): a review thread still owed
// the doer's reply when the run sealed — raised and never answered (`open`), or kept open by its
// reviewer and never answered again (`still_open`). The protocol refuses a resubmission that
// leaves an open thread without a reply, so one standing at seal is a gate that let the doer's
// work through on an unanswered finding, or a run that ended mid-gate. One finding per thread, on
// the gate's producer. Not applicable to a record without the threads part, or with no threads.

import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import { OWED_STATES, producersByStep, threadsOf } from './review-reads.js';

export const threadsUnanswered: AuditCheck = {
  id: 'threads.unanswered@1',
  title: 'Every review thread was answered by the doer',
  severity: 'advisory',
  run(view) {
    const threads = threadsOf(view) ?? [];
    const producers = producersByStep(threads);
    const owed = threads.filter((thread) => OWED_STATES.has(thread.state));
    const findings: FindingDraft[] = owed.map((thread) => {
      const who = [thread.openedBy ?? 'a reviewer', thread.obligationId]
        .filter((part) => part !== null)
        .join(', ');
      const blocking = thread.blocking ? ' — a blocking finding' : '';
      return findingOf('advisory', {
        category: 'thread_unanswered',
        target: 'rogo_contract',
        title: `${thread.threadId} at ${thread.stepId} (${who}) stood ${thread.state.replaceAll('_', ' ')} at seal${blocking}`,
        step: producers.get(thread.stepId) ?? thread.stepId,
        key: `${thread.stepId}/${thread.threadId}`,
        evidence: [{ role: 'review-threads', note: `${thread.stepId} ${thread.threadId}` }],
      });
    });
    return resultOf(threads.length > 0, findings, {
      threads: threads.length,
      unanswered: owed.length,
      blocking: owed.filter((thread) => thread.blocking).length,
    });
  },
};
