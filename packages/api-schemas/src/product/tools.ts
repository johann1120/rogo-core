import { z } from 'zod';
import { attachmentFilenameSchema } from '../work-tracking/attachments.js';
import { workItemFunctionalAreaSchema } from '../work-tracking/work-items/work-item.js';
import {
  areaAlignInputSchema,
  areaAlignmentFields,
  areaCreateInputSchema,
  areaEditInputSchema,
} from './areas.js';
import { PLAN_ACT_INPUTS, PLAN_READ_INPUTS } from './plan-grid.js';
import { nativeSubjectKindSchema } from './subject.js';
import { productWorkAreaSetBodySchema, productWorkCreateBodySchema } from './work.js';

const customer = { customerId: z.uuid() };
const write = { ...customer, opId: z.string().min(1).max(200) };
const version = { ...write, baseVersion: z.number().int().min(0) };
const title = z.string().trim().min(1).max(255);
const siteLabel = z.string().max(300).optional();
const siteControlArgs = z.object({
  ...write,
  productId: z.uuid(),
  requestId: z.uuid(),
  version: z.string().min(1).max(200),
  destination: siteLabel,
});
const siteFileArgs = z.object({
  ...write,
  productId: z.uuid(),
  conversationFileId: z.uuid(),
  toKind: z.enum(['request', 'area']),
  requestId: z.uuid().optional(),
  areaId: z.uuid().optional(),
  fileName: z.string().max(255).optional(),
  destination: siteLabel,
});
export const productSubjectArgs = {
  subjectKind: nativeSubjectKindSchema,
  productId: z.uuid().optional(),
  projectId: z.uuid().optional(),
  areaId: z.uuid().optional(),
  ideaId: z.uuid().optional(),
};
const destination = {
  toKind: nativeSubjectKindSchema,
  toProductId: z.uuid().optional(),
  toProjectId: z.uuid().optional(),
  toAreaId: z.uuid().optional(),
  toIdeaId: z.uuid().optional(),
};
const fileSubjectKindSchema = z.enum([...nativeSubjectKindSchema.options, 'work_item']);
const fileSubjectArgs = {
  ...productSubjectArgs,
  subjectKind: fileSubjectKindSchema,
  workItemId: z.uuid().optional(),
  fileId: z.uuid(),
};
const fileDestination = {
  ...destination,
  toKind: fileSubjectKindSchema,
  toWorkItemId: z.uuid().optional(),
};
const FILE_TEXT_MAX_CHARS = 800_000;
const FILE_TEXT_MAX_BYTES = 900_000;
const questionLookup = z.strictObject({ ...customer, questionId: z.uuid() });
export const PRODUCT_READ_INPUTS = {
  repository_ask: z.strictObject({
    ...customer,
    productId: z.uuid().optional(),
    repositoryIds: z.array(z.uuid()).min(1).max(100),
    question: z.string().trim().min(1).max(8000),
    context: z.string().max(16_000).optional(),
  }),
  repository_answer: questionLookup,
  repository_cancel: questionLookup,
  product_tree: z.object({ ...customer, productId: z.uuid() }),
  product_work_area_options: z.object({ ...customer, productId: z.uuid() }),
  explain_area: z.object({ ...customer, areaId: z.uuid() }),
  explain_idea: z.object({ ...customer, ideaId: z.uuid() }),
  file_list: z.object({
    ...customer,
    ...productSubjectArgs,
    subjectKind: z.enum([...fileSubjectKindSchema.options, 'change_request']),
    workItemId: z.uuid().optional(),
    changeRequestId: z.uuid().optional(),
  }),
  file_read: z.object({
    ...customer,
    fileId: z.uuid(),
    path: z.string().min(1).max(1000).optional().describe('One file inside a zip, as listed.'),
    offset: z.number().int().min(0).optional().describe('Read on from an earlier `nextOffset`.'),
  }),
  subject_read: z.object({ ...customer, ...productSubjectArgs }),
  search_product: z.object({
    ...customer,
    productId: z.uuid().optional(),
    query: z.string().min(1),
  }),
  plan_history: z.object({
    ...customer,
    repositoryId: z.uuid(),
    planPath: z.string().trim().min(1).max(500),
  }),
  // A plan written in Rogo's work units (_plans/plans-in-rogo-work-units.md, Phase 4).
  ...PLAN_READ_INPUTS,
};
export const PRODUCT_ACT_INPUTS = {
  area_align: areaAlignInputSchema,
  area_create: areaCreateInputSchema,
  area_rename: areaEditInputSchema,
  area_reparent: z.object({ ...version, areaId: z.uuid(), parentId: z.uuid().nullable() }),
  area_archive: z.object({ ...version, areaId: z.uuid(), archived: z.boolean() }),
  area_delete: z.object({ ...version, areaId: z.uuid() }),
  product_repositories_select: z.object({
    ...write,
    productId: z.uuid(),
    repositoryIds: z.array(z.uuid()),
  }),
  product_work_edit: z.object({
    ...write,
    productId: z.uuid(),
    workItemId: z.uuid(),
    title,
    version: z.string().min(1).max(128),
    text: z.string().trim().min(1).max(20_000),
    areaIds: z.array(z.uuid()).max(20),
  }),
  product_work_create: productWorkCreateBodySchema.extend({
    productId: z.uuid(),
    parts: z
      .array(
        z.object({
          projectId: z.uuid(),
          title,
          text: z.string().trim().max(20_000),
          functionalAreas: z.array(workItemFunctionalAreaSchema),
          after: z.array(z.uuid()).describe('Earlier project ids in this request'),
        }),
      )
      .min(1)
      .max(20)
      .optional(),
  }),
  work_item_areas_set: productWorkAreaSetBodySchema.extend({ workItemId: z.uuid() }),
  project_create: z.object({ ...write, productId: z.uuid(), name: title }),
  project_rename: z.object({ ...version, projectId: z.uuid(), name: title }),
  idea_capture: z.object({
    ...write,
    projectId: z.uuid(),
    title,
    body: z.string().max(20_000).default(''),
    fileIds: z.array(z.uuid()).default([]),
  }),
  idea_edit: z.object({
    ...version,
    ideaId: z.uuid(),
    title: title.optional(),
    toProjectId: z.uuid().optional(),
  }),
  idea_delete: z.object({ ...version, ideaId: z.uuid() }),
  idea_convert: z.object({
    ...version,
    ideaId: z.uuid(),
    parentId: z.uuid().nullable().default(null),
    ...areaAlignmentFields,
  }),
  description_edit: z.object({
    ...write,
    ...productSubjectArgs,
    baseRevision: z.number().int().min(0),
    body: z.string().max(100_000),
    sourceNoteIds: z.array(z.uuid()).default([]),
  }),
  description_restore: z.object({
    ...write,
    ...productSubjectArgs,
    baseRevision: z.number().int().min(0),
    revision: z.number().int().positive(),
  }),
  note_add: z.object({
    ...write,
    ...productSubjectArgs,
    body: z.string().trim().min(1).max(20_000),
  }),
  note_edit: z.object({
    ...version,
    ...productSubjectArgs,
    noteId: z.uuid(),
    body: z.string().trim().min(1).max(20_000),
  }),
  note_delete: z.object({ ...version, ...productSubjectArgs, noteId: z.uuid() }),
  note_move: z.object({ ...version, ...productSubjectArgs, ...destination, noteId: z.uuid() }),
  file_upload: z.object({
    ...write,
    filename: attachmentFilenameSchema,
    text: z
      .string()
      .min(1)
      .max(FILE_TEXT_MAX_CHARS)
      .refine(
        (value) =>
          new TextEncoder().encode(JSON.stringify(value)).byteLength <= FILE_TEXT_MAX_BYTES,
        'The text is too large to send this way: save it as a file and upload it with `path` from an editor.',
      )
      .describe(
        'The file’s text. Up to about 800 KB; a larger file is uploaded with `path` from an editor.',
      ),
  }),
  file_remove: z.object({ ...write, fileId: z.uuid() }),
  attachment_add: z.object({ ...write, ...fileSubjectArgs }),
  attachment_remove: z.object({ ...write, ...fileSubjectArgs }),
  attachment_move: z.object({ ...write, ...fileSubjectArgs, ...fileDestination }),
  site_file_attach: siteFileArgs,
  site_file_detach: siteFileArgs,
  site_note_add: z.object({
    ...write,
    productId: z.uuid(),
    requestId: z.uuid(),
    text: z.string().trim().min(1).max(10_000),
    destination: siteLabel,
  }),
  site_note_remove: z.object({
    ...write,
    productId: z.uuid(),
    requestId: z.uuid(),
    requestNoteId: z.uuid(),
    destination: siteLabel,
  }),
  site_request_start: siteControlArgs,
  site_request_hold: siteControlArgs,
  site_request_resume: siteControlArgs,
  site_request_cancel: siteControlArgs,
  site_request_release: siteControlArgs,
  site_request_close: siteControlArgs,
  site_proposal_accept: z.object({
    ...write,
    productId: z.uuid(),
    proposalId: z.uuid(),
    projectId: z.uuid().optional(),
    destination: siteLabel,
  }),
  site_proposal_decline: z.object({
    ...write,
    productId: z.uuid(),
    proposalId: z.uuid(),
    reason: z.string().trim().max(2000).optional(),
    destination: siteLabel,
  }),
  // A checked plan filed as features and work items (_plans/plans-in-rogo-work-units.md, Phase 5).
  ...PLAN_ACT_INPUTS,
};
export type ProductActName = keyof typeof PRODUCT_ACT_INPUTS;
export type ProductReadName = keyof typeof PRODUCT_READ_INPUTS;
