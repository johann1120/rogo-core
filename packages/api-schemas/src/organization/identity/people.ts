import { z } from 'zod';

const identity = z.strictObject({
  provider: z.string().trim().min(1).max(100),
  subject: z.string().min(1).max(512),
});
export const personCreateBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(255),
  identities: z.array(identity).min(1).max(32),
});
export const grantCreateBodySchema = z.discriminatedUnion('role', [
  z.strictObject({
    role: z.literal('super_admin'),
    place: z.strictObject({ kind: z.literal('everything') }),
  }),
  z.strictObject({
    role: z.enum(['viewer', 'requester', 'product_owner', 'engineer']),
    place: z.strictObject({
      kind: z.enum(['client', 'customer', 'product', 'project']),
      id: z.uuid(),
    }),
  }),
]);
export type PersonCreateBody = z.infer<typeof personCreateBodySchema>;
export type GrantCreateBody = z.infer<typeof grantCreateBodySchema>;
