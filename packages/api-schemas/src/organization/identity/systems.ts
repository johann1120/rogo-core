import { z } from 'zod';

// The systems that may call the api (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 11): each registered by a name and its Auth0 machine client id, filing work items for one
// customer — or for none: an operations System is Rogo's own, served only the `ops` toolset
// (_plans/cr-retro/hermes-bot-platform.md, 4.1), and proposes work items into the customer it
// names. Rogo's built-in one, the Dispatcher, has no
// client id and no customer, and is not edited. `GET/POST/PATCH /api/systems`, for the Systems
// page; a person's routes only.

// An Auth0 client id as its dashboard shows it. A machine token's subject is `<id>@clients`,
// so the id itself never has an @.
export const auth0ClientIdSchema = z
  .string({ error: 'Give its Auth0 client id.' })
  .trim()
  .min(1, 'Give its Auth0 client id.')
  .max(128)
  .regex(/^[\w.-]+$/, 'An Auth0 client id is letters, digits, dots, dashes and underscores.');

const systemNameSchema = z
  .string({ error: 'Give it a name.' })
  .trim()
  .min(1, 'Give it a name.')
  .max(120);

export const systemSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  // Null for the built-in one.
  auth0ClientId: z.string().nullable(),
  // The one customer it files for; null for Rogo's own (the built-in one, an operations System).
  customerId: z.uuid().nullable(),
  // Where an operations System's work item proposals go
  // (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.2); null on every other System.
  // Absent reads as none.
  proposesForCustomerId: z.uuid().nullish(),
  builtIn: z.boolean(),
  active: z.boolean(),
  createdBy: z.string().nullable(),
  createdAt: z.string(),
});
export type System = z.infer<typeof systemSchema>;

export const systemCreateBodySchema = z.object({
  name: systemNameSchema,
  auth0ClientId: auth0ClientIdSchema,
  // Null registers an operations System.
  customerId: z.uuid().nullable(),
  // An operations System's proposals customer; refused on a System of a customer.
  proposesForCustomerId: z.uuid().nullable().optional(),
});
export type SystemCreateBody = z.infer<typeof systemCreateBodySchema>;

// Edit or deactivate: what is sent changes, the rest stays.
export const systemUpdateBodySchema = z
  .object({
    name: systemNameSchema.optional(),
    auth0ClientId: auth0ClientIdSchema.optional(),
    customerId: z.uuid().nullable().optional(),
    proposesForCustomerId: z.uuid().nullable().optional(),
    active: z.boolean().optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'Say what changes.',
  });
export type SystemUpdateBody = z.infer<typeof systemUpdateBodySchema>;

export const systemsResponseSchema = z.object({ data: z.array(systemSchema) });
export type SystemsResponse = z.infer<typeof systemsResponseSchema>;
