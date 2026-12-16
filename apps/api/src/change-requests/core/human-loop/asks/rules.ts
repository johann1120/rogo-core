// The ask rules (_plans/mvp-rework/05-asking-the-person.md, "The judges"): rules first, no model.
// A whole call is refused naming every problem at once, the intake judge's way, so the run repairs
// it in one call:
//
//   - a question says why it matters and what it affects, recommends exactly one option with its
//     reason, and is grounded (a location or a context);
//   - a task says what it is for, its steps and what to tell back;
//   - none was answered already in this step — any cycle of it, so a send-back cannot re-ask what
//     the person settled — and none is in the batch twice.
//
// Null when the call may go on to the judge.

import type { PersonAskItem } from '@rogo/api-schemas';
import { truncate } from '@rogo/api-schemas/primitives';

import { blank, isGrounded, normalise, recommendationProblem } from './ask-rules.js';

// What the person already answered in this step: the text of each item they answered.
export interface PriorAskItem {
  readonly text: string;
}

// The words an item is known by: a question's question, a task's task.
export function itemText(item: PersonAskItem): string {
  return item.kind === 'question' ? item.question : item.task;
}

function questionProblems(item: Extract<PersonAskItem, { kind: 'question' }>): string[] {
  const problems: string[] = [];
  if (blank(item.why)) problems.push('say why it matters (why)');
  if (item.affects.every((part) => blank(part))) {
    problems.push('name what the answer changes (affects)');
  }
  const recommendation = recommendationProblem(item.options);
  if (recommendation !== null) problems.push(recommendation);
  if (!isGrounded(item)) {
    problems.push('say where it comes from: a location (path:line) or a context');
  }
  return problems;
}

function taskProblems(item: Extract<PersonAskItem, { kind: 'task' }>): string[] {
  const problems: string[] = [];
  if (blank(item.purpose)) problems.push('say what it is for (purpose)');
  if (item.steps.every((step) => blank(step))) {
    problems.push('give the exact steps or commands (steps)');
  }
  if (blank(item.expect)) problems.push('say what the person should tell back (expect)');
  return problems;
}

export function askProblems(
  items: readonly PersonAskItem[],
  prior: readonly PriorAskItem[],
): string | null {
  const answered = new Set(prior.map((item) => normalise(item.text)));
  const batch = new Set<string>();
  const ids = new Set<string>();
  const refused = items.flatMap((item, index) => {
    const problems: string[] = [];
    const text = normalise(itemText(item));
    if (answered.has(text))
      problems.push('the person answered it already in this change request: use that answer');
    else if (batch.has(text)) problems.push('it is in this call twice');
    batch.add(text);
    if (ids.has(item.id)) problems.push(`its id ${item.id} is used twice`);
    ids.add(item.id);
    problems.push(...(item.kind === 'question' ? questionProblems(item) : taskProblems(item)));
    return problems.length === 0
      ? []
      : [`Item ${String(index + 1)} ("${truncate(itemText(item), 80)}"): ${problems.join('; ')}.`];
  });
  if (refused.length === 0) return null;
  return [
    'Nothing was asked.',
    ...refused,
    'Drop what was answered, fix the rest, then call ask_person again.',
  ].join('\n');
}
