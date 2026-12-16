// The CR folder as an export of the store (_plans/one-cr-store.md, 9.1). Every revision of a CR
// folder document — written once, immutable, its bytes a blob — puts one export entry on the change
// request's outbox in the revision's own transaction. The exporter writes the entries into the
// worktree; a delivery commit takes only the entries of its own attempt, at their revision, so a
// parallel renderer's draft never lands in another delivery's commit. An entry is marked exported
// only once the commit carrying it landed: a crash between the commit and the mark exports the same
// bytes again, which git commits as nothing new.
//
// An entry is not a change of the document: it moves no version, appends no event and has no rule
// in `apply.ts`. Its operation id names its revision, so a save retried enqueues it once.

import { z } from 'zod';

export const crExportEntrySchema = z.strictObject({
  kind: z.literal('documentWritten'),
  // The document's repository path (`_rogo/change-requests/CR-<n>-<slug>/…`, or a governed path
  // such as `_rogo/decisions/<id>.md`).
  path: z.string().min(1),
  revisionId: z.string().min(1),
  // sha256 of the revision's bytes (`produced_document_revisions.content_hash`).
  digest: z.string().min(1),
  // The attempt that wrote it; null for a write no attempt made (a reset, a capture, a person's
  // edit imported).
  activityRecordId: z.string().nullable(),
});
export type CrExportEntry = z.infer<typeof crExportEntrySchema>;

// One entry as the outbox holds it.
export interface CrExport {
  // The outbox row's id: what `acknowledge` marks.
  readonly id: string;
  readonly crId: string;
  readonly entry: CrExportEntry;
  readonly at: Date;
  readonly exportedAt: Date | null;
}

export function exportOpId(revisionId: string): string {
  return `export:${revisionId}`;
}
