import { z } from 'zod';

export const customerSchema = z.object({
  id: z.uuid(),
  clientId: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  settings: z.record(z.string(), z.unknown()),
  isActive: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Customer = z.infer<typeof customerSchema>;

export const createCustomerBodySchema = z.object({
  clientId: z.uuid(),
  name: z.string().min(1).max(255),
  description: z.string().max(2000).nullish(),
  settings: z.record(z.string(), z.unknown()).optional(),
  isActive: z.boolean().optional(),
});
export type CreateCustomerBody = z.infer<typeof createCustomerBodySchema>;

export const updateCustomerBodySchema = z.object({
  name: z.string().min(1).max(255).optional(),
  description: z.string().max(2000).nullish(),
  settings: z.record(z.string(), z.unknown()).optional(),
  isActive: z.boolean().optional(),
});
export type UpdateCustomerBody = z.infer<typeof updateCustomerBodySchema>;
