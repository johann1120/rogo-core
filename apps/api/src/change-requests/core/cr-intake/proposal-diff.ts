// What changed from one version of a proposal to the next
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4e): the
// screen marks those parts, so every answer shows where it landed. Pure.
//
// Paths are the ones a question's `affects` uses: `understood`, `verdict`,
// `decisions`, `notes`, `C1` (a change request added or dropped), `C1.scope`
// (one part of one), `plan.waves` (one part of an Epic's plan).

import type { ProposalDraft } from '@rogo/api-schemas';

type Part = Record<string, unknown>;

// A part's fields as a map, so a field named by the data is read with `get`.
function fieldsMap(part: object | undefined): Map<string, unknown> {
  return new Map(Object.entries(part ?? {}));
}

export function changedParts(previous: ProposalDraft | undefined, next: ProposalDraft): string[] {
  const changed: string[] = [];
  const top = { before: fieldsMap(previous), after: fieldsMap(next) };
  for (const key of ['needs', 'verdict', 'understood', 'decisions', 'notes']) {
    if (!same(top.before.get(key), top.after.get(key))) changed.push(key);
  }

  changed.push(...changeRequestChanges(previous?.changeRequests ?? [], next.changeRequests ?? []));

  const planBefore = fieldsMap(previous?.epicPlan);
  const planAfter = fieldsMap(next.epicPlan);
  for (const field of fieldsOf(planBefore, planAfter)) {
    if (!same(planBefore.get(field), planAfter.get(field))) changed.push(`plan.${field}`);
  }
  return changed;
}

// `C2` for a change request added or dropped, `C1.scope` for a part of one
// that changed.
function changeRequestChanges(
  previous: readonly { key: string }[],
  next: readonly { key: string }[],
): string[] {
  const changed: string[] = [];
  const before = new Map(previous.map((cr) => [cr.key, fieldsMap(cr)]));
  const after = new Map(next.map((cr) => [cr.key, fieldsMap(cr)]));
  for (const [key, cr] of after) {
    const was = before.get(key);
    if (was === undefined) {
      changed.push(key);
      continue;
    }
    for (const field of fieldsOf(was, cr)) {
      if (field !== 'key' && !same(was.get(field), cr.get(field))) changed.push(`${key}.${field}`);
    }
  }
  for (const key of before.keys()) {
    if (!after.has(key)) changed.push(key);
  }
  return changed;
}

function fieldsOf(a: Map<string, unknown>, b: Map<string, unknown>): string[] {
  return [...new Set([...a.keys(), ...b.keys()])];
}

// Structural equality of JSON values, key order ignored.
function same(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

function canonical(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Part)
      .filter(([, v]) => v !== undefined)
      .toSorted(([a], [b]) => a.localeCompare(b));
    const pairs = entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`);
    return `{${pairs.join(',')}}`;
  }
  return JSON.stringify(value);
}
