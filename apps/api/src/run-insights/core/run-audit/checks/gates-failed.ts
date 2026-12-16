// `gates.failed@1`: a review loop ran out of rounds (`cr.gate.max_cycles`, whether or not a
// pass-on-exhaustion policy then let the work through), or a review was suspected of passing
// falsely (`cr.review.suspected_false_success`: a reviewer approved beside a failed verifier).

import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import { numberOf, type Row, rowOf, textOf } from './reads.js';

const MAX_CYCLES = 'cr.gate.max_cycles';
const FALSE_SUCCESS = 'cr.review.suspected_false_success';

function eventEvidence(event: Row, note: string) {
  return { role: 'events', note: `${textOf(event, 'id') ?? 'event'}: ${note}` };
}

function findingFor(event: Row): FindingDraft | null {
  const type = textOf(event, 'eventType');
  const payload = rowOf(event['eventData']);
  const producer = textOf(payload, 'producer') ?? 'unknown';
  if (type === MAX_CYCLES) {
    const passed = payload?.['passed'] === true;
    return findingOf('blocking', {
      category: 'gate_max_cycles',
      target: 'rogo_prompt',
      title: `The review loop on ${producer} ran out of rounds${passed ? ' and let the work through' : ''}`,
      step: producer,
      key: 'max_cycles',
      evidence: [eventEvidence(event, MAX_CYCLES)],
    });
  }
  if (type === FALSE_SUCCESS) {
    const cycle = numberOf(payload, 'cycle');
    const round = cycle === null ? '' : ` (round ${String(cycle)})`;
    return findingOf('blocking', {
      category: 'review_false_success',
      target: 'rogo_contract',
      title: `A review of ${producer} approved while a verifier rejected${round}`,
      step: producer,
      key: 'suspected_false_success',
      evidence: [eventEvidence(event, FALSE_SUCCESS)],
    });
  }
  return null;
}

export const gatesFailed: AuditCheck = {
  id: 'gates.failed@1',
  title: 'No review loop ran out of rounds or passed falsely',
  severity: 'blocking',
  run(view) {
    const findings = view.events.flatMap((event) => {
      const finding = findingFor(event);
      return finding === null ? [] : [finding];
    });
    return resultOf(view.events.length > 0, findings);
  },
};
