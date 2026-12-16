import { z } from 'zod';

export const productSchema = z.object({
  id: z.uuid(),
  customerId: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  settings: z.record(z.string(), z.unknown()),
  isActive: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Product = z.infer<typeof productSchema>;

export const createProductBodySchema = z.object({
  customerId: z.uuid(),
  name: z.string().min(1).max(255),
  description: z.string().max(2000).nullish(),
  settings: z.record(z.string(), z.unknown()).optional(),
  isActive: z.boolean().optional(),
});
export type CreateProductBody = z.infer<typeof createProductBodySchema>;

export const updateProductBodySchema = z.object({
  name: z.string().min(1).max(255).optional(),
  description: z.string().max(2000).nullish(),
  settings: z.record(z.string(), z.unknown()).optional(),
  isActive: z.boolean().optional(),
});
export type UpdateProductBody = z.infer<typeof updateProductBodySchema>;
