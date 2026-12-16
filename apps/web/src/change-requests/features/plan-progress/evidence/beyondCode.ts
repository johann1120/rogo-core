// `beyondCode[]` (migrations, config, docs, rollout) ↔ phase completed.
// Labelled "assumed", stated honestly — nothing verifies these today.

import { countOf } from '@rogo/api-schemas/primitives';
import type { ItemGroup, ItemRow } from '../types';
import type { EvidenceContext } from './context';

export function planned(phasePlan: { readonly beyondCode: readonly string[] }): string[] {
  return [...phasePlan.beyondCode];
}

export function evidence(label: string, ctx: EvidenceContext): ItemRow {
  return {
    id: label,
    label,
    tick: ctx.phaseCompleted ? 'done' : 'pending',
    ...(ctx.phaseCompleted && { detail: 'assumed by completion' }),
  };
}

export function buildBeyondCodeGroup(
  phasePlan: { readonly beyondCode: readonly string[] },
  ctx: EvidenceContext,
): ItemGroup {
  const items = planned(phasePlan);
  return {
    kind: 'beyondCode',
    title: countOf(items.length, 'beyond-code item'),
    items: items.map((label) => evidence(label, ctx)),
  };
}
