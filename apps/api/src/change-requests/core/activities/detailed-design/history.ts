// How a detailed design round reads in the gate history (_plans/gate-cycle-history.md): its
// summary in a sentence and how many files and artifacts it lists.

import { countOf } from '@rogo/api-schemas/primitives';
import type { HistoryDigest, HistoryDigestContext } from '../../structured-contract/contract.js';
import { factsOf, firstSentence } from '../../structured-contract/history-text.js';
import type { SubmitDetailedDesignInput } from './schema.js';

export function detailedDesignHistoryDigest(
  payload: SubmitDetailedDesignInput,
  ctx: HistoryDigestContext,
): HistoryDigest {
  const summary = ctx.detail === 'full' ? factsOf(payload.summary).slice(1) : [];
  return {
    headline: firstSentence(payload.summary) || 'delivered a detailed design',
    oneLine:
      `${countOf(payload.files.length, 'file')}, ` +
      countOf(payload.otherArtifacts.length, 'other artifact'),
    lines: [
      ...summary,
      `Files: ${payload.files.map((file) => fileLabel(file)).join(', ')}`,
      ...(payload.openQuestions.length > 0
        ? [`Open questions: ${String(payload.openQuestions.length)}`]
        : []),
    ],
  };
}

function fileLabel(file: SubmitDetailedDesignInput['files'][number]): string {
  return `${file.path} (${file.status})`;
}
