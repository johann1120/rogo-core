import { z } from 'zod';

import { workItemRefSchema } from './work-item.js';

// What the Work Items screens offer to pick from
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 2). Functional
// areas are not among them: the picker reads `GET /api/functional-areas` for
// the repositories of the chosen projects, which these name.

// What the tenant switcher in the app header may offer the caller (R45).
export const tenantAccessSchema = z.enum(['all', 'client', 'customer']);
const tenantScopeSchema = z.enum(['all', 'client', 'customer', 'product', 'project', 'restricted']);
export type TenantAccess = z.infer<typeof tenantAccessSchema>;

// A customer's product, pickable in the switcher (_plans/customer-product-picker.md):
// picked, it narrows what Change Requests, Work Items and the Dashboard show to
// its projects.
export const tenantProductSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  projectIds: z.array(z.uuid()),
});
export type TenantProduct = z.infer<typeof tenantProductSchema>;

export const tenantCustomerSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  products: z.array(tenantProductSchema),
});

export const tenantClientSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  customers: z.array(tenantCustomerSchema),
});
export type TenantClient = z.infer<typeof tenantClientSchema>;

// `GET /api/tenants`
export const tenantsResponseSchema = z.object({
  access: tenantAccessSchema,
  scope: tenantScopeSchema.optional(),
  clients: z.array(tenantClientSchema),
});
export type TenantsResponse = z.infer<typeof tenantsResponseSchema>;

export const choiceRepositorySchema = z.object({ id: z.uuid(), name: z.string() });

export const choiceProjectSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  repositories: z.array(choiceRepositorySchema),
});
export type ChoiceProject = z.infer<typeof choiceProjectSchema>;

export const choiceProductSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  projects: z.array(choiceProjectSchema),
});
export type ChoiceProduct = z.infer<typeof choiceProductSchema>;

// `GET /api/work-items/choices?customerId=`
export const choicesResponseSchema = z.object({
  products: z.array(choiceProductSchema),
  initiatives: z.array(workItemRefSchema),
});
export type ChoicesResponse = z.infer<typeof choicesResponseSchema>;
