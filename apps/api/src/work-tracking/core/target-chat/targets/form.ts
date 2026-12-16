// The generic form target (_plans/target-chat-and-attachments.md, 4.1): a form described by its
// caller, so a conversation can draft any form with no adapter per form. The ref is `{ customerId,
// formId }`, the state the form's values, the descriptor its fields. A proposal is a strict partial
// patch built from the current descriptor: a field it no longer has, a select's value outside its
// options, a text over its limit are refused with a tool error, never cut.

import {
  type FormDescriptor,
  type FormField,
  type FormFieldKind,
  type FormRef,
  type FormValues,
  formDescriptorSchema,
  formRefSchema,
  formValuesSchema,
  mockupProposalSchema,
  WIREFRAME_FENCE,
  wireframeFenceErrors,
} from '@rogo/api-schemas';
import { type ZodType, z } from 'zod';
import type { SessionToolDefinition } from '../../../../agent-execution/core/ports/session-tools.js';
import type {
  ChatTarget,
  ChatTargetContext,
  ChatTargetToolContext,
  TargetRepository,
} from '../../ports/ChatTargets.port.js';
import { mockupErrors } from '../../work-items/mockup.js';
import { TARGET_CHAT_ACTIVITY } from '../feature.js';

// A list item's or a tag's length.
const ITEM_MAX = 2000;
// A text with no limit of its own.
const TEXT_MAX = 20_000;

export type FormTarget = ChatTarget<FormRef, FormValues, FormDescriptor>;

const listValue = (field: FormField): ZodType =>
  z.array(z.string().max(ITEM_MAX)).max(field.maxLength ?? 50);

// Adding a field kind registers its own value schema; existing kinds stay independent.
const VALUE_SCHEMAS: Record<FormFieldKind, (field: FormField) => ZodType> = {
  text: (field) => z.string().max(field.maxLength ?? TEXT_MAX),
  markdown: (field) =>
    z
      .string()
      .max(field.maxLength ?? TEXT_MAX)
      .superRefine(drawsWireframes),
  select: (field) => {
    const [first, ...rest] = field.options ?? [];
    return z.enum([first ?? '', ...rest]);
  },
  list: listValue,
  tags: listValue,
  mockup: () =>
    mockupProposalSchema.superRefine((mockup, ctx) => {
      for (const error of mockupErrors(mockup)) ctx.addIssue({ code: 'custom', message: error });
    }),
};

function valueSchemaOf(field: FormField): ZodType {
  const schema = VALUE_SCHEMAS[field.kind](field);
  return field.required === true ? schema : schema.nullable();
}

// A markdown text's ```wireframe fences must each draw, or the proposal is refused with the reason.
function drawsWireframes(text: string, ctx: z.RefinementCtx): void {
  for (const error of wireframeFenceErrors(text)) ctx.addIssue({ code: 'custom', message: error });
}

// How to sketch a screen in a markdown field: the high-level design's wireframe, as a fence.
export const WIREFRAME_GUIDE = [
  `To sketch a screen in a markdown field, write a \`\`\`${WIREFRAME_FENCE} fence holding one JSON object — never ASCII art; the form draws it as boxes, before and after side by side:`,
  `\`\`\`${WIREFRAME_FENCE}`,
  JSON.stringify({
    title: 'Intro moves behind a help button',
    why: 'The page opens on the table, not a paragraph.',
    surface: 'Admin › Model uses',
    before: [
      {
        label: 'Header',
        layout: 'column',
        change: 'changed',
        items: [
          { label: 'Model uses', type: 'heading', change: 'unchanged' },
          { label: 'The model each place that calls…', type: 'text', change: 'moved' },
        ],
      },
    ],
    after: [
      {
        label: 'Header',
        layout: 'row',
        change: 'changed',
        items: [
          { label: 'Model uses', type: 'heading', change: 'unchanged' },
          { label: '?', type: 'icon', change: 'added', note: 'opens the intro as a popover' },
        ],
      },
    ],
  }),
  '```',
  'Regions run top to bottom (1–8 a side, `layout` row | column, label ≤ 40 chars), items in screen order (≤ 8 a region, label ≤ 50). Item `type`: text | heading | button | link | chip | input | list | icon | meta | image. `change`: added | changed | removed | moved | unchanged. `title` ≤ 80, `why` ≤ 120, `note` ≤ 60 and only when the mark needs it. `before` is the screen today with what goes marked removed; `after` leaves it out and marks what is new added. One fence per screen; prose around it says the rest. A fence that does not fit this shape is refused.',
].join('\n');

// The patch a proposal may make: any of the descriptor's fields, each in its kind's shape.
export function formProposalSchema(
  descriptor: FormDescriptor | null,
): ZodType<Record<string, unknown>> {
  const shape = Object.fromEntries(
    (descriptor?.fields ?? []).map((field) => [field.key, valueSchemaOf(field).optional()]),
  );
  return z.strictObject(shape);
}

function fieldLine(field: FormField): string {
  const facts = [
    field.kind,
    field.required === true ? 'required' : null,
    field.options === undefined ? null : `one of: ${field.options.join(' | ')}`,
    field.maxLength === undefined ? null : `at most ${String(field.maxLength)}`,
  ].filter((fact): fact is string => fact !== null);
  const hint = field.hint === undefined ? '' : ` — ${field.hint}`;
  return `- \`${field.key}\` “${field.label}” (${facts.join(', ')})${hint}`;
}

export function describeForm(descriptor: FormDescriptor | null, guide = WIREFRAME_GUIDE): string {
  if (descriptor === null) return 'The form has no fields yet.';
  return [
    descriptor.purpose,
    '',
    'Its fields, by the key `propose` takes (`list` and `tags` values are arrays of strings):',
    ...descriptor.fields.map((field) => fieldLine(field)),
    ...(descriptor.fields.some((field) => field.kind === 'markdown') ? ['', guide] : []),
  ].join('\n');
}

export interface FormTargetOptions {
  subjects?: FormTarget['subjects'];
  type: string;
  guide?: string;
  activityType?: string;
  allowedActivities?: readonly string[];
  title?: (ctx: ChatTargetContext<FormRef, FormValues, FormDescriptor>) => string;
  tools?: (
    ctx: ChatTargetToolContext<FormRef, FormValues, FormDescriptor>,
  ) => SessionToolDefinition[];
  // The repositories its chat mounts read-only; absent, none (the plain form target).
  repositoriesOf?: (
    ctx: ChatTargetContext<FormRef, FormValues, FormDescriptor>,
  ) => Promise<readonly TargetRepository[]>;
}

// A form target of its own type: the generic `form`, or a feature's extension of it (`work_item`).
export function buildFormTarget(options: FormTargetOptions): FormTarget {
  const activityType = options.activityType ?? TARGET_CHAT_ACTIVITY;
  return {
    type: options.type,
    activityType,
    allowedActivities: options.allowedActivities ?? [activityType],
    refSchema: formRefSchema,
    stateSchema: formValuesSchema,
    descriptorSchema: formDescriptorSchema,
    ...(options.subjects && { subjects: options.subjects }),
    customerOf: (ref) => Promise.resolve(ref.customerId),
    describe: (ctx) =>
      Promise.resolve({
        title: options.title?.(ctx) ?? `the form ${ctx.ref.formId}`,
        context: describeForm(ctx.descriptor, options.guide),
      }),
    proposalSchema: (ctx) => formProposalSchema(ctx.descriptor),
    seen: (state, fields) =>
      // eslint-disable-next-line security/detect-object-injection -- a field the proposal schema allowed
      Object.fromEntries(fields.map((field) => [field, state[field] ?? null])),
    tools: (ctx) => options.tools?.(ctx) ?? [],
    ...(options.repositoriesOf !== undefined && { repositoriesOf: options.repositoriesOf }),
  };
}

export const FORM_TARGET = 'form';

export const formTarget: FormTarget = buildFormTarget({
  type: FORM_TARGET,
  subjects: (ref, state) => {
    const id = state['productId'];
    if (!ref.formId.startsWith('product-work:')) return Promise.resolve([]);
    return Promise.resolve(typeof id === 'string' ? [{ arg: 'productId', id }] : null);
  },
});
