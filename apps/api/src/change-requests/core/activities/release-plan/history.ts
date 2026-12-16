// How a plan round reads in the gate history (_plans/gate-cycle-history.md):
// the plan in a sentence and its phases. The plan itself is on the branch;
// this is only enough to tell one round from the next.

import { countOf } from '@rogo/api-schemas/primitives';
import type { HistoryDigest, HistoryDigestContext } from '../../structured-contract/contract.js';
import { factsOf, firstSentence } from '../../structured-contract/history-text.js';
import type { SubmitReleasePlanInput } from './schema.js';

export function releasePlanHistoryDigest(
  payload: SubmitReleasePlanInput,
  ctx: HistoryDigestContext,
): HistoryDigest {
  const summary = ctx.detail === 'full' ? factsOf(payload.summary).slice(1) : [];
  return {
    headline: firstSentence(payload.summary) || 'delivered a plan',
    oneLine: countOf(payload.phases.length, 'phase'),
    lines: [...summary, `Phases: ${payload.phases.map((phase) => phaseLabel(phase)).join('; ')}`],
  };
}

function phaseLabel(phase: { id: string; title: string }): string {
  return `${phase.id} ${phase.title}`;
}
