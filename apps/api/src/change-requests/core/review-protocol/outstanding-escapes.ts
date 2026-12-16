// The escapes still owed a correction (verified-review-cycle 7.2). A design gate's reviewer that
// kept a finding as an escape (5.7, `escape-rule.ts`) recorded it on its output
// (`escapedFindings`, a reviewer failed entry with its target and `toHold`). The handoff is durable:
// the record is the escape, and it stays outstanding until a later delivery of its producer was
// handed it in its failed list (`inputData.failedList`, the correction's subset) — that delivery's
// own review gate then holds the correction open until a review approves it
// (`design-correction-progress.ts` `resolveCorrectionReview`), which is when the escape is
// complete. An escape is never routed twice.
//
// Read by the plan gate's capture of the accepted design deliveries (`capture-design-deliveries.ts`),
// which hands the outstanding ones to the workflow beside the deliveries; the workflow routes them
// (`design-correction.ts` `planDesignCorrection`, `escapes`).
//
// PURE: the current run's records are handed in.

import { concernKeyOfEntry } from './concern-key.js';
import type { GateRecord } from './deliveries.js';
import type { EscapedDesignEntry } from './design-correction.js';
import { escapedEntriesIn } from './escape-rule.js';
import { failedListIn } from './revise-run.js';

/**
 * The outstanding escapes on `producers`' deliveries, in the order their reviews finished, each
 * concern once (its first record): recorded by a successful review that is not a panel member's,
 * and handed to no later delivery of its producer.
 */
export function outstandingEscapesOf(
  records: readonly GateRecord[],
  producers: ReadonlySet<string>,
): EscapedDesignEntry[] {
  const ordered = records.filter((record) => record.status === 'success').toSorted(byFinish);
  const outstanding = new Map<string, EscapedDesignEntry>();
  ordered.forEach((record, index) => {
    if (isMember(record)) return;
    for (const entry of escapedEntriesIn(record.outputData)) {
      if (!producers.has(entry.producer)) continue;
      const key = concernKeyOfEntry(entry);
      if (key === null || outstanding.has(key)) continue;
      if (handedLater(ordered.slice(index + 1), entry.producer, key)) continue;
      outstanding.set(key, { entry, reviewRecordId: record.id });
    }
  });
  return [...outstanding.values()];
}

// Whether a later delivery of the producer was handed an entry of the same concern.
function handedLater(later: readonly GateRecord[], producer: string, key: string): boolean {
  return later.some(
    (record) =>
      record.activityType === producer &&
      failedListIn(record.inputData).some((entry) => concernKeyOfEntry(entry) === key),
  );
}

function isMember(record: GateRecord): boolean {
  const panel = record.inputData?.['panel'];
  return (
    panel !== null &&
    typeof panel === 'object' &&
    (panel as Record<string, unknown>)['role'] === 'member'
  );
}

function byFinish(a: GateRecord, b: GateRecord): number {
  const at = (record: GateRecord) => (record.completedAt ?? record.createdAt).getTime();
  return at(a) - at(b) || a.id.localeCompare(b.id);
}
