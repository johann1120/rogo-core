// `gates.bypassed@1`: an operator overrode a parked review gate (`cr.gate.overridden`, who and
// why), or a design-review round left out a concern lens (`cr.gate.lens_skipped`, each lens and
// its reason). Recorded, advisory: both are allowed, and both are worth seeing.

import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import { childrenOf, type Row, rowOf, tailOf, textOf } from './reads.js';

const OVERRIDDEN = 'cr.gate.overridden';
const LENS_SKIPPED = 'cr.gate.lens_skipped';

function evidenceOf(event: Row, note: string) {
  return { role: 'events', note: `${textOf(event, 'id') ?? 'event'}: ${note}` };
}

function findingsFor(event: Row): FindingDraft[] {
  const type = textOf(event, 'eventType');
  const payload = rowOf(event['eventData']);
  const producer = textOf(payload, 'producer') ?? 'unknown';
  if (type === OVERRIDDEN) {
    const by = textOf(payload, 'by') ?? 'someone';
    const reason = textOf(payload, 'reason');
    return [
      findingOf('advisory', {
        category: 'gate_overridden',
        target: 'rogo_contract',
        title: `${by} overrode the review gate on ${producer}${tailOf(': ', reason)}`,
        step: producer,
        key: 'overridden',
        evidence: [evidenceOf(event, OVERRIDDEN)],
      }),
    ];
  }
  if (type === LENS_SKIPPED) {
    return childrenOf(payload, 'skipped').map((skipped) => {
      const lens = textOf(skipped, 'activityType') ?? 'unknown';
      const reason = textOf(skipped, 'reason');
      return findingOf('advisory', {
        category: 'gate_lens_skipped',
        target: 'rogo_contract',
        title: `A review round of ${producer} left out ${lens}${tailOf(': ', reason)}`,
        step: producer,
        key: lens,
        evidence: [evidenceOf(event, LENS_SKIPPED)],
      });
    });
  }
  return [];
}

export const gatesBypassed: AuditCheck = {
  id: 'gates.bypassed@1',
  title: 'No review gate was overridden and no concern lens left out',
  severity: 'advisory',
  run(view) {
    return resultOf(
      view.events.length > 0,
      view.events.flatMap((event) => findingsFor(event)),
    );
  },
};
