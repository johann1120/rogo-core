import { z } from 'zod';
import { workItemInputSchema } from '../work-tracking/work-items/work-item.js';

export const productWorkCreateBodySchema = z.object({
  customerId: z.uuid(),
  opId: z.string().min(1).max(200),
  projectId: z.uuid(),
  areaIds: z.array(z.uuid()),
  draft: workItemInputSchema,
  keepAttachmentIds: z.array(z.uuid()).default([]),
});
export const productWorkAreaSetBodySchema = z.object({
  customerId: z.uuid(),
  opId: z.string().min(1).max(200),
  productId: z.uuid(),
  projectId: z.uuid(),
  areaIds: z.array(z.uuid()),
  baseVersion: z.number().int().min(0),
});
