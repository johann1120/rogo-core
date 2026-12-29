// A field its kind does not take, kept (_plans/work-item-kind-fields.md, 1.2): a create or a
// propose that names one — another kind's (a Bug's `foundIn`) or no kind's (`reporter`, a misspelt
// `proposed_fix`) — keeps it in the description under "Other fields", one `<field>: <value>` line
// each, never refused and never dropped. Edit refuses such a field instead (`edit_work_item`).
//
// In core/domain so the toolsets that file (run-insights' `work_item_create` and its card) fold
// with the same function the proposals service does.

import type { WorkItemKind } from '@rogo/api-schemas';

import { WorkItemProblemsError } from '../work-items/errors.js';
import { kindFields, writableFields } from '../work-items/kinds.js';

export const OTHER_FIELDS_HEADING = '## Other fields';

// The most a description holds, as the create tool takes it.
export const DESCRIPTION_MAX = 20_000;

// What a call names that is not a field of the work item: its kind and where it is filed.
const NOT_FIELDS: ReadonlySet<string> = new Set([
  'kind',
  'changeRequestId',
  'projectIds',
  'customerId',
  'attachmentIds',
]);

// A description its other fields would take over its limit. Keeps `WorkItemProblemsError`'s name:
// the routes and tools map a problems error by it.
export class OtherFieldsTooLongError extends WorkItemProblemsError {
  constructor(others: readonly string[]) {
    super([
      {
        field: 'description',
        message: `With its other fields (${others.join(', ')}) the description is over ${String(DESCRIPTION_MAX)} characters: shorten them.`,
      },
    ]);
  }
}

function valueText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

// The named args with every field outside the kind's moved into the description; the args as they
// are when there is none, or no description to keep them in (the create is refused for that
// anyway). `WorkItemProblemsError` on `description` when the result is over its limit — never cut.
export function withOtherFields<T extends Record<string, unknown>>(
  kind: WorkItemKind,
  named: T,
  fields: ReadonlySet<string> = kindFields(kind),
): T {
  const isOther = (key: string, value: unknown): boolean =>
    value !== undefined && value !== null && !fields.has(key) && !NOT_FIELDS.has(key);
  const entries = Object.entries(named);
  const others = entries.filter(([key, value]) => isOther(key, value));
  const description = named['description'];
  if (others.length === 0 || typeof description !== 'string' || description.trim() === '') {
    return named;
  }
  const lines = others.map(([key, value]) => `${key}: ${valueText(value)}`);
  const folded = `${description.trimEnd()}\n\n${OTHER_FIELDS_HEADING}\n\n${lines.join('\n')}`;
  if (folded.length > DESCRIPTION_MAX) {
    throw new OtherFieldsTooLongError(others.map(([key]) => key));
  }
  const kept = entries.filter(([key, value]) => !isOther(key, value));
  return { ...Object.fromEntries(kept), description: folded } as unknown as T;
}

export function withPersonFields<T extends Record<string, unknown>>(
  kind: WorkItemKind,
  named: T,
): T {
  return withOtherFields(kind, named, writableFields(kind));
}
