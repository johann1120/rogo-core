// A work item's "Done when" lines, numbered (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4d, decision 9): `DW1`, `DW2`, … — a Bug's What should happen first,
// then each line of `acceptance_criteria`, one criterion per line. The ids
// are positions, so an edit renumbers every line after it; a link keeps the
// text of the lines it covers for that reason.
//
// Pure, over the work item as the store holds it: the reader, the pane's
// view and making it an Epic all number the lines here, so they agree.

import { splitLines } from '@rogo/api-schemas/primitives';

import { kindRules } from './kinds.js';
import type { WorkItem } from './types.js';

export interface DoneWhenLine {
  id: string;
  text: string;
}

// The lines of a "Done when" text: one per line, blank ones left out.
export function criteriaLines(text: string | null): string[] {
  if (text === null) return [];
  return splitLines(text)
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

// A text field of a work item by the key its kind's table names, or null
// when it is empty or not the work item's.
export function textOf(item: WorkItem, field: string): string | null {
  // eslint-disable-next-line security/detect-object-injection -- `field` is a key from the kinds table
  const value = (item as unknown as Record<string, unknown>)[field];
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

export function doneWhenLines(item: WorkItem): DoneWhenLine[] {
  const first = kindRules(item.kind).firstDoneWhen;
  const firstText = first === null ? null : textOf(item, first.field);
  const texts = [
    ...(firstText === null ? [] : [firstText]),
    ...criteriaLines(item.acceptanceCriteria),
  ];
  return texts.map((text, index) => ({ id: `DW${String(index + 1)}`, text }));
}
