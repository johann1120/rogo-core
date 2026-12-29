// `plan.filed` — a plan written in Rogo's work units filed into Rogo (rogo-mvp
// `_plans/work-from-area-or-product.md`): the plan check it filed, the areas
// it created or reused, the product work items it created and linked, the dependencies it wrote and every
// fit judge finding a person overruled in writing, with the person's reason. Written once, when
// the filing completes; a repeat of a filed plan writes none. The act's own line is
// `agent.action_taken`.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';

const legacyPlanFiledPayloadSchema = z.object({
  formatVersion: z.literal(1).optional(),
  repositoryId: z.string().min(1),
  planPath: z.string().min(1).max(500),
  // The plan's digest (`sha256:<hex>`) and the check that judged it.
  digest: z.string().min(1).max(80),
  checkId: z.string().min(1),
  filingId: z.string().min(1),
  features: z.array(
    z.object({ ref: z.string().min(1), featureId: z.string().min(1), created: z.boolean() }),
  ),
  workItems: z.array(z.object({ ref: z.string().min(1), workItemId: z.string().min(1) })),
  dependencies: z.array(
    z.object({
      later: z.string().min(1),
      earlier: z.string().min(1),
      note: z.string().max(2000).nullable(),
    }),
  ),
  overrides: z.array(
    z.object({
      on: z.object({ kind: z.enum(['phase', 'feature', 'work_item']), ref: z.string().min(1) }),
      finding: z.string().min(1).max(64),
      reason: z.string().min(1).max(2000),
    }),
  ),
  // The person who filed it.
  by: z.string().min(1),
});
const nativePlanFiledPayloadSchema = legacyPlanFiledPayloadSchema
  .omit({ features: true, overrides: true, formatVersion: true })
  .extend({
    formatVersion: z.literal(2),
    workItems: z.array(
      z.object({
        ref: z.string().min(1),
        workItemId: z.string().min(1),
        created: z.boolean().optional(),
      }),
    ),
    areas: z.array(
      z.object({ ref: z.string().min(1), areaId: z.string().min(1), created: z.boolean() }),
    ),
    overrides: z.array(
      z.object({
        on: z.object({ kind: z.enum(['phase', 'area', 'work_item']), ref: z.string().min(1) }),
        finding: z.string().min(1).max(64),
        reason: z.string().min(1).max(2000),
      }),
    ),
  });
// Old events remain unchanged history; native events identify their format explicitly.
export const planFiledPayloadSchema = z.union([
  nativePlanFiledPayloadSchema,
  legacyPlanFiledPayloadSchema,
]);
export type PlanFiledPayload = z.infer<typeof planFiledPayloadSchema>;

export const planFiledSchema = auditEnvelopeSchema.extend({
  type: z.literal('plan.filed'),
  payload: planFiledPayloadSchema,
});
export type PlanFiledEvent = z.infer<typeof planFiledSchema>;
