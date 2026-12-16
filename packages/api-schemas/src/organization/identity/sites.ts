import { z } from 'zod';

function isFingerprint(value: string): boolean {
  return /^[0-9a-f]{64}$/i.test(value.replaceAll(':', ''));
}

export const siteCreateBodySchema = z.strictObject({
  customerId: z.uuid(),
  name: z.string().trim().min(1).max(255),
  link: z.url().startsWith('https://').max(2048),
  accessTeam: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]*$/)
    .max(63),
  accessAudience: z.string().trim().min(1).max(255),
  certificate: z.string().trim().refine(isFingerprint),
});
export type SiteCreateBody = z.infer<typeof siteCreateBodySchema>;

export const siteSchema = z.object({
  id: z.uuid(),
  customerId: z.uuid(),
  name: z.string(),
  link: z.string(),
  accessTeam: z.string(),
  accessAudience: z.string(),
  certificate: z.string(),
});

const siteEmail = z.email().trim().toLowerCase().max(320);
export const sitePersonInviteBodySchema = z.strictObject({
  email: siteEmail,
  name: z.string().trim().min(1).max(255),
  role: z.enum(['viewer', 'requester', 'product_owner']),
  place: z.strictObject({ kind: z.enum(['customer', 'product', 'project']), id: z.uuid() }),
});
export type SitePersonInviteBody = z.infer<typeof sitePersonInviteBodySchema>;
export const sitePersonEmailBodySchema = z.strictObject({ email: siteEmail });
export type SitePersonEmailBody = z.infer<typeof sitePersonEmailBodySchema>;
export const sitePersonParamsSchema = z.strictObject({ id: z.uuid(), personId: z.uuid() });
