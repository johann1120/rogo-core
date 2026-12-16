// Rule 10: a running headless step that has made no progress — no model turn,
// no tool call — for a while. Only an `agent` step: a system step (CI, a
// preview deploy, the committer, the closer) records no progress, and a CI run
// is often longer than the threshold. Counted from the later of its last
// progress and its start: a retry starts the record again and keeps the mark
// of the attempt before, and a record from before progress was recorded has
// none. Clears on the next progress.

import type { RecordFacts } from '../facts.js';

import { isRunning, type Rule } from './rule.js';

export const quiet: Rule = ({ cr, now, thresholds }) => {
  if (!isRunning(cr.status)) return null;
  // The quietest of the running agent records: a gate round runs several.
  const quietest = cr.records
    .filter((r) => r.status === 'in_progress' && r.mode === 'agent')
    .map((record) => ({ record, last: lastSignOf(record) }))
    .toSorted((a, b) => a.last.getTime() - b.last.getTime())
    .at(0);
  if (quietest === undefined) return null;
  const quietForMs = now.getTime() - quietest.last.getTime();
  if (quietForMs < thresholds.quietAfterMs) return null;
  return {
    state: 'stuck',
    attention: {
      kind: 'quiet',
      quietForMs,
      correlationId: quietest.record.correlationId,
    },
    since: quietest.last,
  };
};

function lastSignOf(record: RecordFacts): Date {
  const started = record.startedAt ?? record.createdAt;
  const progress = record.lastProgressAt;
  return progress !== null && progress > started ? progress : started;
}
