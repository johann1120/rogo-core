import { z } from 'zod';
import { auditEnvelopeSchema } from '../envelope.js';

export const grantChangePayloadSchema = z.strictObject({
  by: z.uuid(),
  personId: z.uuid(),
  grantId: z.uuid(),
  role: z.enum(['viewer', 'requester', 'product_owner', 'engineer', 'super_admin']),
  placeKind: z.enum(['everything', 'client', 'customer', 'product', 'project']),
  placeId: z.uuid().optional(),
});
export const accessRefusedPayloadSchema = z.strictObject({
  personId: z.uuid().optional(),
  status: z.union([z.literal(403), z.literal(404), z.literal(503)]),
  permission: z
    .enum([
      'work.view',
      'work.edit',
      'work.manage',
      'work.control',
      'cr.answer',
      'cr.view',
      'cr.process',
      'cr.approve',
      'customer.admin',
      'rogo.view',
      'rogo.admin',
    ])
    .optional(),
});
export const grantGivenSchema = auditEnvelopeSchema.extend({
  type: z.literal('grant.given'),
  payload: grantChangePayloadSchema,
});
export const grantRemovedSchema = auditEnvelopeSchema.extend({
  type: z.literal('grant.removed'),
  payload: grantChangePayloadSchema,
});
export const accessRefusedSchema = auditEnvelopeSchema.extend({
  type: z.literal('access.refused'),
  payload: accessRefusedPayloadSchema,
});
