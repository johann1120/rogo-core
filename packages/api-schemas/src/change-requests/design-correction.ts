// An exact accepted delivery, by reference (plan-review-on-the-shared-doer-reviewer-base 2.7,
// inventory §7.5): the step it ran in, its activity type and record, its payload digest and its
// ledger digest (null: it kept no ledger) — what the workflow carries for a design correction and a
// plan review's reviewed deliveries (`domain/design-correction.ts`). One schema for every reader:
// the api's exact-delivery materialiser refuses a malformed one, the web's obligation ledger model
// leaves it out.

import { z } from 'zod';

// A reference's text field: present, at most 4 KiB.
const referenceTextSchema = z.string().min(1).max(4096);

/** One exact accepted delivery reference. Unknown keys are dropped. */
export const deliveryReferenceSchema = z.object({
  stepKey: referenceTextSchema,
  activityType: referenceTextSchema,
  recordId: referenceTextSchema,
  payloadDigest: referenceTextSchema,
  ledgerDigest: referenceTextSchema.nullable(),
});
export type DeliveryReference = z.infer<typeof deliveryReferenceSchema>;

/** A design correction's identity: its operation key and the delivery it corrects from. */
export const correctionExecutionSchema = z.object({
  operationKey: referenceTextSchema,
  base: deliveryReferenceSchema,
});
export type CorrectionExecution = z.infer<typeof correctionExecutionSchema>;
