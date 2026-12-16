import { z } from 'zod';
import { inFlightIntakeItemSchema, inFlightItemSchema } from '../dispatch/in-flight/view.js';
import { attachmentWireSchema } from '../work-tracking/attachments.js';
import { workItemSchema } from '../work-tracking/work-items/work-item.js';
import { subjectRefSchema } from './subject.js';

const timestamps = { createdAt: z.string(), updatedAt: z.string() };
const owned = {
  id: z.uuid(),
  customerId: z.uuid(),
  productId: z.uuid(),
  projectId: z.uuid(),
  title: z.string(),
  version: z.number().int().positive(),
  ...timestamps,
};
export const productAreaSchema = z.object({
  id: z.uuid(),
  customerId: z.uuid(),
  projectId: z.uuid(),
  title: z.string(),
  isGeneral: z.boolean(),
  version: z.number().int().positive(),
  ...timestamps,
});
export type ProductArea = z.infer<typeof productAreaSchema>;
// Product-scoped target model. The project-shaped area above is a temporary tree projection.
export const nestedProductAreaSchema = productAreaSchema.omit({ projectId: true }).extend({
  productId: z.uuid(),
  parentId: z.uuid().nullable(),
  archivedAt: z.string().nullable(),
  convertedFromIdeaId: z.uuid().nullable(),
});
export type NestedProductArea = z.infer<typeof nestedProductAreaSchema>;
export const productFeatureSchema = z.object({
  areaId: z.uuid(),
  ...owned,
  archivedAt: z.string().nullable(),
  convertedFromIdeaId: z.uuid().nullable(),
});
export type ProductFeature = z.infer<typeof productFeatureSchema>;
export const productIdeaSchema = z.object({
  ...owned,
  convertedToFeatureId: z.uuid().nullable(),
  convertedToAreaId: z.uuid().nullable(),
});
export type ProductIdea = z.infer<typeof productIdeaSchema>;
export const productDescriptionSchema = z.object({
  customerId: z.uuid(),
  subject: subjectRefSchema,
  body: z.string(),
  revision: z.number().int(),
  updatedAt: z.string(),
});
export type ProductDescription = z.infer<typeof productDescriptionSchema>;
export const productDescriptionRevisionSchema = productDescriptionSchema.extend({
  id: z.uuid(),
  digest: z.string(),
  by: z.string(),
  source: z.enum(['person', 'ask']),
  sourceNoteIds: z.array(z.uuid()),
  opId: z.string(),
});
export type ProductDescriptionRevision = z.infer<typeof productDescriptionRevisionSchema>;
export const productNoteSchema = z.object({
  id: z.uuid(),
  customerId: z.uuid(),
  subject: subjectRefSchema,
  body: z.string(),
  by: z.string(),
  version: z.number().int(),
  ...timestamps,
});
export type ProductNote = z.infer<typeof productNoteSchema>;
export const productFeatureLinkSchema = z.object({
  workItemId: z.uuid(),
  featureId: z.uuid().nullable(),
  customerId: z.uuid(),
  linkedAt: z.string(),
  by: z.string(),
  version: z.number().int(),
});
export type ProductFeatureLink = z.infer<typeof productFeatureLinkSchema>;
export const featureActivitySchema = z.object({
  intakes: z.array(inFlightIntakeItemSchema).default([]),
  needsYou: z.number(),
  stuck: z.number(),
  inFlight: z.number(),
  upNext: z.number(),
  shippedThisWeek: z.number(),
  dots: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      href: z.string().optional(),
      state: z.enum(['queued', 'stuck', 'yours', 'moving', 'held', 'paused', 'done']),
    }),
  ),
  more: z.number(),
});
export type ProductFeatureActivity = z.infer<typeof featureActivitySchema>;
const subjectIdentity = subjectRefSchema.extend({
  customerId: z.uuid(),
  name: z.string(),
  productId: z.uuid(),
  projectId: z.uuid().nullable(),
  version: z.number().int().optional(),
});
export const productWorkSummarySchema = z.object({
  linkVersion: z.number().int().optional(),
  id: z.uuid(),
  kind: z.string(),
  displayNumber: z.string(),
  title: z.string(),
  status: z.string(),
  projects: z.array(z.object({ id: z.uuid(), name: z.string() })),
  updatedAt: z.string(),
});
export type ProductWorkSummary = z.infer<typeof productWorkSummarySchema>;
// Native product context and direct-area set; null links identify inferred Uncategorized work.
export const productWorkLinkSchema = z.object({
  workItemId: z.uuid(),
  customerId: z.uuid(),
  productId: z.uuid(),
  projectId: z.uuid(),
  areaIds: z.array(z.uuid()),
  linkedAt: z.string(),
  by: z.string(),
  version: z.number().int(),
});
export type ProductWorkLinkWire = z.infer<typeof productWorkLinkSchema>;
const areaMatchFields = {
  directAreaIds: z.array(z.uuid()),
  matchedAreaIds: z.array(z.uuid()),
  match: z.enum(['direct', 'descendant', 'uncategorized']),
};
export const productAreaWorkSummarySchema = productWorkSummarySchema.extend({
  productLink: productWorkLinkSchema.nullable(),
  ...areaMatchFields,
});
export type ProductAreaWorkSummary = z.infer<typeof productAreaWorkSummarySchema>;
export const productAreaWorkItemSchema = z.object({
  item: workItemSchema,
  link: productWorkLinkSchema.nullable(),
  ...areaMatchFields,
  changeRequests: z.array(inFlightItemSchema),
});
export const productShippedWorkSchema = z.object({
  id: z.uuid(),
  number: z.number(),
  title: z.string(),
  workItemId: z.uuid(),
  directAreaIds: z.array(z.uuid()),
  mergedAt: z.string(),
  prUrl: z.string().nullable(),
});
export type ProductShippedWork = z.infer<typeof productShippedWorkSchema>;
export const productAreaSyncSchema = z.object({
  enforced: z.boolean(),
  status: z.enum(['synced', 'custom', 'pending', 'failed', 'conflict']),
  mappings: z.array(
    z.object({
      repositoryId: z.uuid(),
      repositoryName: z.string(),
      functionalAreaId: z.string(),
      revision: z.string(),
    }),
  ),
  operationIds: z.array(z.string()),
  error: z.string().nullable(),
});
export const productAreaNodeSchema = nestedProductAreaSchema.extend({
  path: z.array(z.string()),
  pathIds: z.array(z.uuid()),
  depth: z.number().int().positive(),
  activity: featureActivitySchema,
  workCount: z.number().int(),
  directWorkCount: z.number().int(),
  searchText: z.string(),
  newNotes: z.number().int(),
  newFiles: z.number().int(),
  synchronization: productAreaSyncSchema,
  // The repository this area belongs to: its own mapping, else its nearest mapped ancestor's;
  // the project is that repository's. Null when nothing on its path is linked to a repository.
  repository: z
    .object({ id: z.uuid(), name: z.string(), projectId: z.uuid() })
    .nullable()
    .default(null),
});
export type ProductAreaNode = z.infer<typeof productAreaNodeSchema>;
export const productAreaOperationSchema = z.object({
  opId: z.string(),
  areaId: z.uuid().nullable(),
  title: z.string(),
  status: z.enum(['pending', 'failed', 'conflict']),
  error: z.string().nullable(),
});
export const productTreeSchema = z.object({
  customerId: z.uuid(),
  product: z.object({ id: z.uuid(), name: z.string() }),
  activityUnavailable: z.boolean(),
  areas: z.array(productAreaNodeSchema),
  workItems: z.array(productAreaWorkSummarySchema),
  uncategorized: z.array(productAreaWorkSummarySchema),
  workCount: z.number().int(),
  activity: featureActivitySchema,
  shippedWork: z.array(productShippedWorkSchema),
  areaOperations: z.array(productAreaOperationSchema),
  projects: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      version: z.number(),
      // The project's repositories; an area belongs to the project of its repository.
      repositories: z.array(z.object({ id: z.uuid(), name: z.string() })).default([]),
      ideas: z.array(productIdeaSchema),
    }),
  ),
});
export type ProductTree = z.infer<typeof productTreeSchema>;
export const productSubjectPageSchema = z.object({
  subject: subjectIdentity,
  description: productDescriptionSchema.nullable(),
  revisions: z.array(productDescriptionRevisionSchema),
  notes: z.array(productNoteSchema),
  attachments: z.array(attachmentWireSchema.extend({ linkedAt: z.string() })),
  area: productAreaNodeSchema.nullable().optional(),
  idea: productIdeaSchema.nullable(),
  productWorkItems: z.array(productAreaWorkItemSchema),
  areaPath: z.array(z.string()),
  workCount: z.number().int(),
  shippedWork: z.array(productShippedWorkSchema),
  activity: featureActivitySchema,
  activityUnavailable: z.boolean(),
});
export type ProductSubjectPage = z.infer<typeof productSubjectPageSchema>;
