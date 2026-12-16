// The form target (_plans/target-chat-and-attachments.md, 4.1): a form described by its caller —
// its fields, their kinds, options and limits — so a conversation can draft any form without an
// adapter per form. The descriptor travels with the conversation's open and may be replaced by a
// message (a work item's kind changed); its `version` says which one a proposal saw.

import { z } from 'zod';

import { ATTACHMENT_MOCKUP_MAX_BYTES } from '../attachments.js';

// At most this many fields, and this many bytes of descriptor.
export const FORM_MAX_FIELDS = 60;
export const FORM_MAX_DESCRIPTOR_BYTES = 20 * 1024;

export const formFieldKindSchema = z.enum(['text', 'markdown', 'select', 'list', 'tags', 'mockup']);
export type FormFieldKind = z.infer<typeof formFieldKindSchema>;

// A proposal remains text until the person accepts it; only the page uploads its HTML.
export const mockupProposalSchema = z.strictObject({
  title: z.string().trim().min(1).max(500),
  html: z
    .string()
    .min(1)
    .max(ATTACHMENT_MOCKUP_MAX_BYTES)
    .refine((html) => new TextEncoder().encode(html).byteLength <= ATTACHMENT_MOCKUP_MAX_BYTES, {
      message: `A mockup is at most ${String(ATTACHMENT_MOCKUP_MAX_BYTES)} UTF-8 bytes.`,
    }),
});
export type MockupProposal = z.infer<typeof mockupProposalSchema>;

export const formFieldSchema = z
  .object({
    key: z.string().regex(/^[A-Za-z]\w{0,63}$/),
    label: z.string().trim().min(1).max(120),
    kind: formFieldKindSchema,
    // A `select`'s choices; a value is one of them.
    options: z.array(z.string().min(1).max(120)).min(1).max(50).optional(),
    required: z.boolean().optional(),
    // Characters, for text; items, for a list or tags.
    maxLength: z.number().int().positive().max(100_000).optional(),
    hint: z.string().max(500).optional(),
  })
  .refine((field) => field.kind !== 'select' || field.options !== undefined, {
    message: 'A select names its options.',
    path: ['options'],
  });
export type FormField = z.infer<typeof formFieldSchema>;

export const formDescriptorSchema = z
  .object({
    version: z.number().int().positive(),
    // What the form is for, in a sentence or two: the model reads it first.
    purpose: z.string().trim().min(1).max(2000),
    fields: z.array(formFieldSchema).min(1).max(FORM_MAX_FIELDS),
  })
  .refine((d) => new Set(d.fields.map((f) => f.key)).size === d.fields.length, {
    message: 'Each field has its own key.',
    path: ['fields'],
  })
  .refine((d) => JSON.stringify(d).length <= FORM_MAX_DESCRIPTOR_BYTES, {
    message: `A form descriptor is at most ${String(FORM_MAX_DESCRIPTOR_BYTES)} bytes.`,
  });
export type FormDescriptor = z.infer<typeof formDescriptorSchema>;

// A form's values: text for `text`, `markdown` and `select`, a list of strings for `list` and
// `tags`; null for one left empty.
export const formValueSchema = z.union([
  z.string(),
  z.array(z.string()),
  mockupProposalSchema,
  z.null(),
]);
export type FormValue = z.infer<typeof formValueSchema>;
export const formValuesSchema = z.record(z.string(), formValueSchema);
export type FormValues = z.infer<typeof formValuesSchema>;

// What points at one form: the customer it belongs to and the caller's own name for it (the work
// item pane's draft, a new Bug).
export const formRefSchema = z.object({
  customerId: z.uuid(),
  formId: z.string().trim().min(1).max(200),
});
export type FormRef = z.infer<typeof formRefSchema>;
