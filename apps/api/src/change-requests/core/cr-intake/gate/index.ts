// Change request intake's gate (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "The gate"): `gate = composeGate(baseRules, kind.gateRules)`, and
// every finding rendered at once, grouped by change request, in one
// "…, then re-submit" message.

import type { IntakeKindName } from '../kinds/kind-name.js';
import { intakeStrategy } from '../kinds/registry.js';

import { perChangeRequestRules } from './per-cr.js';
import { notesRule, PROPOSAL_RULES } from './proposal.js';
import { reworkRules } from './rework.js';
import type { GateFinding, GateRule } from './rules.js';
import { composeGate } from './rules.js';

export type { AltitudeNote } from './epic-plan.js';
export { altitudeNotes } from './epic-plan.js';
export type { GateFinding, GateRule, IntakeGateContext } from './rules.js';
export { composeGate } from './rules.js';

// What every proposal meets, whatever its kind: today's intake rules on each
// change request, and the rules across the proposal.
export const BASE_RULES: GateRule[] = [perChangeRequestRules, ...PROPOSAL_RULES];

// The base rules, the kind's notes checked by its schema, and the kind's own; a rework's are an
// Epic's and its three (stage 4, 9b). Every other intake refuses a rework's parts.
export function gateFor(kind: IntakeKindName, purpose: 'shape' | 'rework' = 'shape'): GateRule {
  const intake = intakeStrategy(kind, purpose);
  const guard = purpose === 'rework' ? [] : [reworkRules];
  return composeGate(BASE_RULES, [notesRule(intake.notesSchema)], intake.gateRules, guard);
}

// The proposal first, then each change request in key order, then the plan.
function rank(where: string): [number, number, string] {
  if (where === 'proposal') return [0, 0, where];
  const key = /^C(\d+)$/.exec(where);
  if (key !== null) return [1, Number(key[1]), where];
  if (where === 'plan') return [2, 0, where];
  return [3, 0, where];
}

function compareWhere(a: string, b: string): number {
  const [ra, na, wa] = rank(a);
  const [rb, nb, wb] = rank(b);
  return ra - rb || na - nb || wa.localeCompare(wb);
}

function heading(where: string): string {
  if (where === 'proposal') return 'The proposal:';
  if (where === 'plan') return "The Epic's plan:";
  return `${where}:`;
}

// Every finding at once, grouped by where it is; null when there is none.
export function formatFindings(findings: GateFinding[]): string | null {
  if (findings.length === 0) return null;
  const groups = new Map<string, string[]>();
  for (const finding of findings) {
    groups.set(finding.where, [...(groups.get(finding.where) ?? []), finding.message]);
  }
  const sections = [...groups.keys()]
    .toSorted(compareWhere)
    .map((where) =>
      [heading(where), ...(groups.get(where) ?? []).map((message) => `- ${message}`)].join('\n'),
    );
  const count = findings.length;
  return [
    `The proposal was not accepted: ${String(count)} finding${count === 1 ? '' : 's'}.`,
    ...sections,
    count === 1 ? 'Fix it, then re-submit.' : `Fix all ${String(count)}, then re-submit.`,
  ].join('\n\n');
}
