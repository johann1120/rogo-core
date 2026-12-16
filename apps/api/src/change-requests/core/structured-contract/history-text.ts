// Text helpers the contracts' `historyDigest`s share (_plans/gate-cycle-history.md).
// Pure. A stored payload may predate the move from paragraphs to fact lists,
// so every reader here takes either shape.

import { collapseWhitespace, truncate } from '@rogo/api-schemas/primitives';

const SENTENCE_END = /[.!?](?=\s|$)/;
const HEADLINE_CAP = 240;

// A `facts()` field as a list, whether it was stored as the list or as the
// paragraph it used to be. Anything else reads as no facts.
export function factsOf(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() === '' ? [] : [value.trim()];
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string' && v.trim() !== '');
}

// The first sentence of the first fact, cut to a headline. '' when none.
export function firstSentence(value: unknown): string {
  const text = collapseWhitespace(factsOf(value)[0] ?? '');
  const end = SENTENCE_END.exec(text);
  return truncate(end === null ? text : text.slice(0, end.index + 1), HEADLINE_CAP);
}

// A verdict word as the history shows it: `revise` → `REVISE`.
export function verdictWord(verdict: unknown): string {
  return typeof verdict === 'string' && verdict !== '' ? verdict.toUpperCase() : 'NO VERDICT';
}
