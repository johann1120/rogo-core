// `satisfies[]` ↔ phase completed. No finer evidence exists today — the tick
// says "by phase completion" in its title, honestly, rather than implying a
// per-requirement check nothing produces.
//
// The row carries the requirement's TITLE as its label (from the intake's
// latest payload, via `ctx.requirementTitles`) and the id separately — the
// checklist renders the label as plain text and ignores `requirementId`
// (items are text there, never a `RequirementChip`).

import { countOf } from '@rogo/api-schemas/primitives';
import type { ItemGroup, ItemRow } from '../types';
import type { EvidenceContext } from './context';

export function planned(phasePlan: { readonly satisfies: readonly string[] }): string[] {
  return [...phasePlan.satisfies];
}

export function evidence(id: string, ctx: EvidenceContext): ItemRow {
  return {
    id,
    requirementId: id,
    label: ctx.requirementTitles.get(id) ?? id,
    tick: ctx.phaseCompleted ? 'done' : 'pending',
    ...(ctx.phaseCompleted && { detail: 'by phase completion' }),
  };
}

export function buildRequirementsGroup(
  phasePlan: { readonly satisfies: readonly string[] },
  ctx: EvidenceContext,
): ItemGroup {
  const items = planned(phasePlan);
  return {
    kind: 'requirements',
    title: countOf(items.length, 'requirement'),
    items: items.map((id) => evidence(id, ctx)),
  };
}
