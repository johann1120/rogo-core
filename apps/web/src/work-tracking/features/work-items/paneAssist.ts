// The work item pane as a form the assistant can read and propose into
// (_plans/target-chat-and-attachments.md, 6.3): the descriptor of the draft's kind — its title, its
// text in the kind's words, "Done when" as a list, the kind's choices — the draft's values as the
// conversation's state, and an accepted value back as a patch of the draft. Pure.

import {
  type FormDescriptor,
  type FormField,
  type FormValues,
  requestTypeSchema,
  severitySchema,
  techDebtCategorySchema,
  type WorkItemKind,
} from '@rogo/api-schemas';

import type { WorkItemDraft } from './draft';
import { KIND_FORM } from './kindForm';

// The conversation's target type.
export const PANE_TARGET = 'work_item';

// One descriptor version per kind: a kind switched is a new form.
const KIND_VERSION: Record<WorkItemKind, number> = {
  initiative: 1,
  epic: 2,
  request: 3,
  bug: 4,
  tech_debt: 5,
};

const PURPOSE: Record<WorkItemKind, string> = {
  initiative: 'An Initiative: an outcome several Epics deliver.',
  epic: 'An Epic: a goal delivered by several change requests across repositories.',
  request:
    'A Request: a change someone asked for, in their words, with what must be true when it is done.',
  bug: 'A Bug: what happened, what should happen, and how to see it.',
  tech_debt: 'Tech debt: what it is, what carrying it costs, and how to pay it down.',
};

// The kind's own choices, as select fields.
const CHOICES: Partial<Record<WorkItemKind, FormField>> = {
  request: {
    key: 'requestType',
    label: 'Type',
    kind: 'select',
    options: [...requestTypeSchema.options],
    hint: 'Left empty, intake decides.',
  },
  bug: {
    key: 'severity',
    label: 'Severity',
    kind: 'select',
    options: [...severitySchema.options],
    required: true,
  },
  tech_debt: {
    key: 'category',
    label: 'Category',
    kind: 'select',
    options: [...techDebtCategorySchema.options],
  },
};

const TEXT_MAX = 20_000;

export function paneDescriptor(kind: WorkItemKind): FormDescriptor {
  // eslint-disable-next-line security/detect-object-injection -- a WorkItemKind, the map's own keys
  const form = KIND_FORM[kind];
  const text = (spec: { key: string; label: string; hint: string; required?: boolean }) => ({
    key: spec.key,
    label: spec.label,
    kind: 'markdown' as const,
    maxLength: TEXT_MAX,
    hint: spec.hint,
    ...(spec.required === true && { required: true }),
  });
  // eslint-disable-next-line security/detect-object-injection -- a WorkItemKind, the map's own keys
  const choice = CHOICES[kind];
  const fields: FormField[] = [
    { key: 'title', label: 'Title', kind: 'text', required: true, maxLength: 255 },
    text(form.description),
    ...form.own.map((spec) => text(spec)),
    ...form.folded.map((spec) => text(spec)),
    ...(form.doneWhen === null
      ? []
      : [
          {
            key: 'acceptanceCriteria',
            label: 'Done when',
            kind: 'list' as const,
            maxLength: 30,
            hint: 'One criterion per item; each becomes an acceptance criterion.',
          },
        ]),
    ...(choice === undefined ? [] : [choice]),
    {
      key: 'mockup',
      label: 'Mockup',
      kind: 'mockup',
      hint: 'A realistic HTML screen, before and after. Accept attaches it to the description.',
    },
  ];
  // eslint-disable-next-line security/detect-object-injection -- a WorkItemKind, the map's own keys
  return { version: KIND_VERSION[kind], purpose: PURPOSE[kind], fields };
}

const lines = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

// The draft as the assistant reads it: each field's value, and beside them what its tools need
// (`kind`, `clientId`, `projectIds`, `workItemId`).
export function paneState(draft: WorkItemDraft, workItemId: string | null): FormValues {
  const record = new Map<string, unknown>(Object.entries(draft));
  const textOf = (key: string): string => {
    const value = record.get(key);
    return typeof value === 'string' ? value : '';
  };
  const fields = paneDescriptor(draft.kind).fields;
  const entries: [string, FormValues[string]][] = [
    ...fields
      .filter((f) => f.kind !== 'list')
      .map((f): [string, string | null] => [f.key, textOf(f.key) || null]),
    ...fields
      .filter((f) => f.kind === 'list')
      .map((f): [string, string[]] => [f.key, lines(textOf(f.key))]),
  ];
  const values: FormValues = Object.fromEntries(entries);
  return {
    ...values,
    kind: draft.kind,
    clientId: draft.clientId,
    projectIds: [...draft.projectIds],
    workItemId,
  };
}

// An accepted value as a patch of the draft: a list joined back to its lines, an empty one to ''.
export function paneApply(changes: Record<string, unknown>): Partial<WorkItemDraft> {
  return Object.fromEntries(
    Object.entries(changes)
      .filter(([key]) => key !== 'mockup')
      .map(([key, value]) => [
        key,
        Array.isArray(value) ? value.map(String).join('\n') : (value ?? ''),
      ]),
  );
}
