// Writing run records (_plans/cr-retro/run-analysis-service.md, 3.3). Every method inserts and
// none updates or deletes (rule.run-record-immutable): a part already stored is skipped, a final
// capture is kept, a second final record for a change request's generation is refused in favour of
// the first.

import type { PartRef } from '../domain/manifest.js';
import type { NewPart } from '../domain/part.js';
import type { AttemptCapture, CrIdentity, NewRecord } from '../domain/records.js';

export interface RunRecordWriter {
  // Parts already stored (same digest) are skipped.
  putParts(parts: readonly NewPart[]): Promise<void>;
  // `written` for a new capture or one replacing an incomplete one; `kept` when a final capture
  // for that attempt already exists, which is left as it was.
  putAttemptCapture(capture: AttemptCapture): Promise<'written' | 'kept'>;
  // The record and its part refs, in one transaction; a final record also writes its sealed
  // outbox row there. Every part a ref names is already stored. A final record for a CR and
  // generation that already has one is not written: `created` is false and `recordId` is the
  // existing one.
  putRecord(
    record: NewRecord,
    refs: readonly PartRef[],
  ): Promise<{ recordId: string; created: boolean }>;
  // A CR's identity as it started; an identity already kept is left as it is.
  noteCrIdentity(identity: Omit<CrIdentity, 'deletedAt' | 'row'>): Promise<void>;
}
