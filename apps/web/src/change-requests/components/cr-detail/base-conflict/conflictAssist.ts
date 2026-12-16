// The merge conflict as a form the assistant can read and propose into
// (_plans/merge-conflict-with-main.md 4.5), as `features/work-items/paneAssist.ts` makes the work
// item pane one: the descriptor — one text field per conflict, keyed by its id (c1, c2, …) — the
// state — each conflict's draft as the person sees it, and the conflict they have open — and an
// accepted value back as that conflict's draft. Pure. A draft is only ever a draft: the pane's
// Approve is what decides a conflict.

import {
  type BaseConflictItemView,
  type BaseConflictView,
  FORM_MAX_FIELDS,
  type FormDescriptor,
  type FormValues,
  MERGE_RESOLUTION_CAPS,
} from '@rogo/api-schemas';
import { truncate } from '@rogo/api-schemas/primitives';

// The conversation's target type: the api's `merge_conflict` chat target.
export const CONFLICT_TARGET = 'merge_conflict';

const LABEL_MAX = 120;

// The conflicts the assistant drafts a text for: the text ones, in order, as many as a form holds.
// A whole-file conflict takes a side, which the person picks.
export function assistable(view: Pick<BaseConflictView, 'items'>): BaseConflictItemView[] {
  return view.items.filter((item) => item.kind === 'text').slice(0, FORM_MAX_FIELDS);
}

/** What the pane shows as Claude's suggestion for a conflict, as text; null before it proposed. */
export function suggestionText(item: BaseConflictItemView): string | null {
  const proposal = item.proposal;
  if (proposal === null) return null;
  switch (proposal.choice) {
    case 'merged': {
      return proposal.text;
    }
    case 'left': {
      return item.left;
    }
    case 'right': {
      return item.right;
    }
  }
}

/** A conflict's draft: the person's own (or an accepted one), else Claude's suggestion. */
export function draftOf(
  item: BaseConflictItemView,
  drafts: ReadonlyMap<string, string>,
): string | null {
  return drafts.get(item.key) ?? suggestionText(item);
}

function labelOf(item: BaseConflictItemView): string {
  const where = item.startLine === null ? '' : `, line ${String(item.startLine)}`;
  const label = `${item.key} — ${item.path}${where}`;
  return truncate(label, LABEL_MAX);
}

export function conflictDescriptor(
  view: Pick<BaseConflictView, 'items' | 'targetBranch'>,
): FormDescriptor {
  return {
    version: 1,
    purpose:
      `The resolutions of a merge conflict between ${view.targetBranch} (left) and this change ` +
      'request (right). One field per conflict, by its id: the exact lines that replace that ' +
      'conflict in its file, in its own indentation and line endings, with no conflict markers. ' +
      '`selected` names the conflict the person has open. Read a conflict with `conflict`, a whole ' +
      'file with `file`, a commit’s change with `commit_diff`. A person approves every resolution.',
    fields: assistable(view).map((item) => ({
      key: item.key,
      label: labelOf(item),
      kind: 'text' as const,
      maxLength: MERGE_RESOLUTION_CAPS.text,
    })),
  };
}

/** The drafts as the assistant reads them, and the conflict the person has open. */
export function conflictState(
  view: Pick<BaseConflictView, 'items'>,
  drafts: ReadonlyMap<string, string>,
  selected: string | null,
): FormValues {
  const values: FormValues = Object.fromEntries(
    assistable(view).map((item): [string, string | null] => [item.key, draftOf(item, drafts)]),
  );
  return { ...values, selected };
}

// A proposed value as a draft's text: a text field's value is a string, or null for none.
export function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  return JSON.stringify(value);
}

/** Accepted values as drafts, by conflict id. */
export function conflictApply(changes: Record<string, unknown>): Map<string, string> {
  return new Map(Object.entries(changes).map(([key, value]) => [key, asText(value)]));
}
