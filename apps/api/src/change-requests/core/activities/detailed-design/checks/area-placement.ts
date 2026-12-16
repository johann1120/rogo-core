// `detailed-design.area-placement` — every line of a detailed design lands in a functional area
// (design-levels-adoption 1.3: moved behind the check registry from the detailed design's gate,
// rule 5, unchanged). On a repository with a map, every file and artifact names its areas, and
// each is the map's, `unmapped`, or a new one — the detail's own list's when it carries one, else
// the high-level design's.
//
// The findings are the detailed design's gate's, rendered there; the check only says what it
// found. Pure.

import { type CompiledAreaIndex, designAreaChanges } from '@rogo/api-schemas';

import { knownAreaIds } from '../../../../../governance/core/code-map-driven-governance/labels.js';
import { areaPlacementFinding } from '../../../doer-reviewer/area-placement.js';
import type { Check, CheckResult } from '../../../doer-reviewer/check.js';
import { flag, itemsOf } from '../../../doer-reviewer/check.js';
import { linesOf } from '../lines.js';
import type { SubmitDetailedDesignInput } from '../schema.js';

export type AreaPlacementDelivery = Pick<
  SubmitDetailedDesignInput,
  'files' | 'otherArtifacts' | 'functionalAreas'
>;

export interface AreaPlacementContext {
  areaIndex: CompiledAreaIndex;
  // The approved high-level design's new functional areas; null: no high-level design on record.
  highLevel: { proposedAreas: string[] } | null;
}

export type DetailAreaFinding =
  | { rule: 'dd_area_missing'; entries: string[] }
  | { rule: 'dd_area_unknown'; entries: string[]; known: string[] };

type AreaRule = (
  payload: AreaPlacementDelivery,
  ctx: AreaPlacementContext,
) => DetailAreaFinding | null;

// ── 5. areas (the map, when the repository has one) ────────────────────────
// The rule is the area-placement service's; the detail supplies its lines (files and artifacts),
// what it creates — its own list's new entries when it has one (15-functional-domain-gates), else
// the high-level design's — and its codes.
const areaRule: AreaRule = (payload, ctx) =>
  areaPlacementFinding<DetailAreaFinding>(
    {
      lines: linesOf(payload),
      known: knownAreaIds(ctx.areaIndex),
      created:
        payload.functionalAreas === undefined
          ? (ctx.highLevel?.proposedAreas ?? [])
          : designAreaChanges({ functionalAreas: payload.functionalAreas }).created,
    },
    {
      missing: (entries) => ({ rule: 'dd_area_missing', entries }),
      unknown: (entries, known) => ({ rule: 'dd_area_unknown', entries, known }),
    },
  );

export const detailedDesignAreaPlacementCheck: Check<
  AreaPlacementDelivery,
  AreaPlacementContext,
  DetailAreaFinding
> = {
  id: 'detailed-design.area-placement',
  describe:
    "every file and artifact names the functional areas it lands in, each one the map's, unmapped, or a new one this change lists",
  mode: 'blocking',
  run: (delivery, context) => resultOf(delivery, context),
};

function resultOf(
  delivery: AreaPlacementDelivery,
  context: AreaPlacementContext,
): CheckResult<DetailAreaFinding> {
  const finding = areaRule(delivery, context);
  const findings = finding === null ? [] : [finding];
  const flagged = new Map<string, string[]>();
  for (const found of findings) {
    flag(
      flagged,
      found.entries.map((entry) => entry.split(' → ')[0] ?? entry),
      found.rule,
    );
  }
  return {
    checkId: detailedDesignAreaPlacementCheck.id,
    findings,
    items: itemsOf(
      'part',
      linesOf(delivery).map((line) => line.label),
      flagged,
    ),
  };
}
