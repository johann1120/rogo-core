// How a developer round reads in the gate history (_plans/gate-cycle-history.md):
// what it said it did, and which files it REPORTED. The real worktree is the
// history's "Now" block — this is only the claim, and says so.

import { countOf } from '@rogo/api-schemas/primitives';
import { isPipelineRecord } from '../../domain/pipelineRecords.js';
import type { HistoryDigest, HistoryDigestContext } from '../../structured-contract/contract.js';
import { factsOf, firstSentence } from '../../structured-contract/history-text.js';
import type { SubmitFileChangesInput } from './schema.js';

export function developerHistoryDigest(
  payload: SubmitFileChangesInput,
  ctx: HistoryDigestContext,
): HistoryDigest {
  const paths = payload.fileChanges.map((change) => change.filePath);
  const code = paths.filter((p) => !isPipelineRecord(p));
  const records = paths.length - code.length;
  const reported = [...code, ...(records > 0 ? [countOf(records, 'pipeline record')] : [])].join(
    ', ',
  );
  const summary = ctx.detail === 'full' ? factsOf(payload.summary).slice(1) : [];
  return {
    headline: firstSentence(payload.summary) || 'delivered',
    oneLine: `reported ${countOf(paths.length, 'file')}`,
    lines: [...summary, `Reported: ${reported === '' ? 'no files' : reported}`],
  };
}
