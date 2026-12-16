// How a design round reads in the gate history (_plans/gate-cycle-history.md):
// the approach in a sentence and the components it touches. The documents
// themselves are on the branch; this is only enough to tell one round from the
// next.

import { countOf } from '@rogo/api-schemas/primitives';
import type { HistoryDigest, HistoryDigestContext } from '../../structured-contract/contract.js';
import { factsOf, firstSentence } from '../../structured-contract/history-text.js';
import type { SubmitDesignInput } from './schema.js';

export function solutionDesignHistoryDigest(
  payload: SubmitDesignInput,
  ctx: HistoryDigestContext,
): HistoryDigest {
  const components = payload.components.map((c) => `${c.name} (${c.change})`).join(', ');
  const approach = ctx.detail === 'full' ? factsOf(payload.approach.summary).slice(1) : [];
  return {
    headline: firstSentence(payload.approach.summary) || 'delivered a design',
    oneLine:
      `${countOf(payload.components.length, 'component')}, ` +
      countOf(payload.decisions.length, 'decision'),
    lines: [
      ...approach,
      `Components: ${components}`,
      ...(payload.openQuestions.length > 0
        ? [`Open questions: ${String(payload.openQuestions.length)}`]
        : []),
    ],
  };
}
