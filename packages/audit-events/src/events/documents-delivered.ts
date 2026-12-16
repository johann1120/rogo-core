// `documents.delivered` — what an activity was SUPPOSED to handle: the
// `_rogo` document profile resolved for it, materialised before the model
// sees the prompt. One row per delivered document. A resumed session delivers
// again; the ledger upserts on (record, document), and reconciliation never
// counts deliveries.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';

export const deliveredDocumentSchema = z.object({
  id: z.string().min(1),
  // The catalog's per-document digest — what a conformance row binds to.
  digest: z.string().min(1),
  // Catalog vocabularies (`blocking` / `advisory` / …, `cite_file` / …,
  // `inline` / …) as strings: the catalog owns them, the audit line records
  // them, and a new value must never quarantine a delivery.
  severity: z.string().min(1),
  evidence: z.string().min(1),
  delivery: z.string().min(1),
});
export type DeliveredDocument = z.infer<typeof deliveredDocumentSchema>;

export const documentsDeliveredPayloadSchema = z.object({
  // Digest over (id, digest) pairs of the CR-wide superset the delivery was
  // cut from — the same value the gates compare rows against.
  profileDigest: z.string().min(1),
  // `pinned` = the committed `documents-profile.json`; `fresh` = compiled
  // from the catalog, either because the activity asked for it or because
  // the pinned file was missing/unreadable (then `fallbackReason` says why).
  mode: z.enum(['pinned', 'fresh']),
  fallbackReason: z.string().min(1).optional(),
  delivered: z.array(deliveredDocumentSchema),
  // The ids a per-activity delivery cap dropped. No cap exists since 0.18.0
  // (architecture-base-documents 1.5): no line carries it now, and a line
  // written before still parses with it.
  truncated: z.array(z.string().min(1)).optional(),
});
export type DocumentsDeliveredPayload = z.infer<typeof documentsDeliveredPayloadSchema>;

export const documentsDeliveredSchema = auditEnvelopeSchema.extend({
  type: z.literal('documents.delivered'),
  payload: documentsDeliveredPayloadSchema,
});
export type DocumentsDeliveredEvent = z.infer<typeof documentsDeliveredSchema>;
