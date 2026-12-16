// The CR document as the store reads and writes it (_plans/one-cr-store.md, 3.2): parsed on every
// read and after every rule, so a document no rule could produce is never served or stored.

import { type CrView, crViewSchema } from '@rogo/api-schemas';

// What a change request's document starts as: no section written.
export function emptyCrView(): CrView {
  return {};
}

// A stored document, checked against today's shape.
export function parseCrView(doc: unknown): CrView {
  return crViewSchema.parse(doc);
}
