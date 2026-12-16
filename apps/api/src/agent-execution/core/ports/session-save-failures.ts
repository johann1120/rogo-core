// A finished run whose session could not be saved (_plans/cr-diagnosis-finds-the-cause.md 1b.3).
//
// A run that had its submit accepted delivers even when its `budget_continuation` anchor cannot be
// written: the save is bookkeeping, and failing delivered work for it is what CR-12 did. The
// failure must still be recorded on the step's activity record, and the session's driver (deep
// inside the agent's runner) is not where that record is written — the executor is, once the
// agent returned. The driver notes the failure here under the drive's activity record; the
// executor takes it after the run and writes it to the record.
//
// In-process and keyed by record: the driver and the executor run in the same worker process, one
// attempt at a time per record. A note nobody takes (a run outside the executor) is replaced by
// the next note for the same record; the map is bounded so it can never grow without end.

const MAX_NOTES = 256;

const notes = new Map<string, unknown>();

export function noteSessionSaveFailure(activityRecordId: string, error: unknown): void {
  notes.delete(activityRecordId);
  notes.set(activityRecordId, error);
  if (notes.size > MAX_NOTES) {
    const oldest = notes.keys().next().value;
    if (oldest !== undefined) notes.delete(oldest);
  }
}

// The save failure noted for this record, removed as it is read; undefined when there is none.
export function takeSessionSaveFailure(activityRecordId: string): unknown {
  const error = notes.get(activityRecordId);
  notes.delete(activityRecordId);
  return error;
}
