// The create tool takes every field its kinds take (_plans/work-item-kind-fields.md 3.3): walks
// `KIND_RULES`, so a field added to a kind fails here until `work_item_create` (its schema and its
// description) and `work_item_propose` take it too; and `kindFields` agrees with the input
// schemas' own keys (`ownFieldKeys`) beside the shared text and the proposed approach, so the two
// lists cannot drift.

import {
  EDITABLE_FIELDS,
  workItemCreateInputSchema,
  workItemKindSchema,
  workItemProposalDraftShape,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { PROPOSE_DESCRIPTION } from '../../../src/run-insights/features/bot-tools/proposals.js';
import { botTools } from '../../../src/run-insights/features/bot-tools/tools.js';
import {
  KIND_RULES,
  kindFields,
  SHARED_TEXT_FIELDS,
  writableFields,
} from '../../../src/work-tracking/core/work-items/kinds.js';
import { ownFieldKeys } from '../../../src/work-tracking/core/work-items/work-item-fields.js';

const CREATABLE = workItemCreateInputSchema.shape.kind.options;
const PROPOSABLE: ReadonlySet<string> = new Set(['request', 'bug', 'tech_debt']);

function ownOf(kind: (typeof CREATABLE)[number]): string[] {
  // eslint-disable-next-line security/detect-object-injection -- `kind` is one of the table's keys
  const rules = KIND_RULES[kind];
  return [
    ...rules.ownText.map((f) => f.field),
    ...(rules.firstDoneWhen === null ? [] : [rules.firstDoneWhen.field]),
    ...rules.settled.map((f) => f.field),
  ];
}

const CREATE_DESCRIPTION =
  botTools().find((tool) => tool.name === 'work_item_create')?.description ?? '';

const byName = (x: string, y: string): number => x.localeCompare(y);

describe('the create tool takes every field its kinds take', () => {
  it.each(CREATABLE)('%s: every own field is in work_item_create and work_item_propose', (kind) => {
    const createKeys = Object.keys(workItemCreateInputSchema.shape);
    const proposeKeys = Object.keys(workItemProposalDraftShape);
    for (const field of [...SHARED_TEXT_FIELDS, ...ownOf(kind)]) {
      expect(createKeys, `work_item_create lacks ${kind}.${field}`).toContain(field);
      if (PROPOSABLE.has(kind))
        expect(proposeKeys, `work_item_propose lacks ${kind}.${field}`).toContain(field);
    }
  });

  it.each(CREATABLE)('%s: the tools’ descriptions name every own field', (kind) => {
    for (const field of ownOf(kind)) {
      expect(CREATE_DESCRIPTION, `work_item_create's description lacks ${field}`).toContain(
        `\`${field}\``,
      );
      if (PROPOSABLE.has(kind))
        expect(PROPOSE_DESCRIPTION, `work_item_propose's description lacks ${field}`).toContain(
          `\`${field}\``,
        );
    }
  });

  it.each(
    CREATABLE,
  )('%s: work_item_create and edit_work_item take every writable field', (kind) => {
    const created = Object.keys(workItemCreateInputSchema.shape);
    for (const field of writableFields(kind)) {
      expect(created, `work_item_create lacks ${kind}.${field}`).toContain(field);
      expect(EDITABLE_FIELDS, `edit_work_item lacks ${kind}.${field}`).toContain(field);
    }
  });

  // The proposed approach (_plans/plans-in-rogo-work-units.md, 1.1) is a shared column, not a
  // kind's own field: in `kindFields` exactly when the kind takes one.
  it.each(
    workItemKindSchema.options,
  )('%s: kindFields is the shared text, the proposed approach it takes, and ownFieldKeys', (kind) => {
    // eslint-disable-next-line security/detect-object-injection -- `kind` is one of the table's keys
    const takesGuidance = KIND_RULES[kind].hasGuidance;
    expect(kindFields(kind).has('guidance')).toBe(takesGuidance);
    const shared: ReadonlySet<string> = new Set([...SHARED_TEXT_FIELDS, 'guidance']);
    const own = [...kindFields(kind)].filter((field) => !shared.has(field));
    expect(own.toSorted(byName)).toEqual(ownFieldKeys(kind).toSorted(byName));
  });
});
