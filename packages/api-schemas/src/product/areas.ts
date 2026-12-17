import { z } from 'zod';
import { functionalAreaListEntrySchema } from '../governance/area-map.js';

const title = z.string().trim().min(1).max(255);
export const areaAlignmentFields = {
  mapping: z
    .object({
      repositoryId: z.uuid(),
      functionalAreaId: z.string().trim().pipe(functionalAreaListEntrySchema.shape.id),
    })
    .optional(),
  newFunctionalArea: z
    .object({
      repositoryId: z.uuid(),
      functionalAreaId: z.string().trim().pipe(functionalAreaListEntrySchema.shape.id).optional(),
      purpose: z.string().trim().pipe(functionalAreaListEntrySchema.shape.purpose),
    })
    .optional(),
};
export const areaCreateBodySchema = z
  .object({
    customerId: z.uuid(),
    opId: z.string().min(1).max(200),
    title,
    parentId: z.uuid().nullable().default(null),
    ...areaAlignmentFields,
  })
  .refine((input) => input.mapping === undefined || input.newFunctionalArea === undefined, {
    message: 'Select an existing functional area or create a new one.',
  })
  .refine(
    (input) =>
      input.newFunctionalArea === undefined ||
      functionalAreaListEntrySchema.shape.name.safeParse(input.title).success,
    { message: 'A new functional area needs a name of at most 120 characters.', path: ['title'] },
  );
export const areaCreateInputSchema = areaCreateBodySchema.safeExtend({ productId: z.uuid() });
export const areaEditInputSchema = z.object({
  areaId: z.uuid(),
  customerId: z.uuid(),
  opId: z.string().min(1).max(200),
  baseVersion: z.number().int().positive(),
  title,
});

export const areaAlignBodySchema = z
  .object({
    customerId: z.uuid(),
    opId: z.string().min(1).max(200),
    baseVersion: z.number().int().positive(),
    ...areaAlignmentFields,
  })
  .refine((input) => (input.mapping === undefined) !== (input.newFunctionalArea === undefined), {
    message: 'Select an existing functional area or create a new one.',
  });

export const areaAlignInputSchema = areaAlignBodySchema.safeExtend({ areaId: z.uuid() });

const publishedAreaReadSchema = z.object({
  status: z.enum(['ok', 'none', 'unreadable', 'invalid']),
  headSha: z.string().nullable(),
  messages: z.array(z.string()),
  areas: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      purpose: z.string(),
      parent: z.string().nullable(),
    }),
  ),
});
export const productAreaOptionsSchema = z.object({
  depth: z.number().int().positive(),
  enforcedDepth: z.number().int().nonnegative(),
  repositoryIds: z.array(z.uuid()),
  repositories: z.array(
    z.object({ id: z.uuid(), name: z.string(), map: publishedAreaReadSchema.nullable() }),
  ),
  eligibleRepositories: z.array(
    z.object({ id: z.uuid(), projectId: z.uuid(), name: z.string(), defaultBranch: z.string() }),
  ),
  mappings: z.array(
    z.object({
      customerId: z.uuid(),
      productId: z.uuid(),
      areaId: z.uuid(),
      repositoryId: z.uuid(),
      functionalAreaId: z.string(),
      revision: z.string(),
    }),
  ),
});
export type ProductAreaOptions = z.infer<typeof productAreaOptionsSchema>;
