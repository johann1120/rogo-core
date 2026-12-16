// The kinds change request intake shapes, each registered once
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4e, "The
// kinds"). Adding a kind is its module and its row here; `satisfies` makes a
// kind name without a row a type error.

import type { WorkItemKind } from '@rogo/api-schemas';

import { bugExample, bugKind } from './bug.js';
import { epicExample, epicKind } from './epic.js';
import { epicReworkKind } from './epic-rework.js';
import type { IntakeKind, IntakeKindExample, IntakeKindName } from './kind.js';
import { requestExample, requestKind } from './request.js';
import { techDebtExample, techDebtKind } from './tech-debt.js';

const ENTRIES = {
  request: { kind: requestKind, example: requestExample },
  bug: { kind: bugKind, example: bugExample },
  tech_debt: { kind: techDebtKind, example: techDebtExample },
  epic: { kind: epicKind, example: epicExample },
} as const satisfies Record<IntakeKindName, { kind: IntakeKind; example: IntakeKindExample }>;

export const INTAKE_KINDS: readonly IntakeKind[] = Object.values(ENTRIES).map(
  (entry) => entry.kind,
);

// The kind a work item is shaped as; null for an Initiative, which is not a
// source: its work is in its Epics.
export function intakeKindFor(kind: WorkItemKind): IntakeKind | null {
  return INTAKE_KINDS.find((entry) => entry.kind === kind) ?? null;
}

// The strategy an intake runs by: its kind, and for a rework of an Epic's plan (stage 4, 9b)
// `epic_rework`. Only an Epic is reworked.
export function intakeStrategy(name: IntakeKindName, purpose: 'shape' | 'rework'): IntakeKind {
  return purpose === 'rework' && name === 'epic' ? epicReworkKind : intakeKind(name);
}

export function intakeKind(name: IntakeKindName): IntakeKind {
  // eslint-disable-next-line security/detect-object-injection -- `name` is an IntakeKindName, the table's own keys
  return ENTRIES[name].kind;
}

export function intakeKindExample(name: IntakeKindName): IntakeKindExample {
  // eslint-disable-next-line security/detect-object-injection -- `name` is an IntakeKindName, the table's own keys
  return ENTRIES[name].example;
}
