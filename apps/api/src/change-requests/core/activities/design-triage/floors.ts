// What the design triage's depth is floored at, and the level it would hoist (model-step-tools 9.5,
// `triage_floors`): the gate's own functions on the gate's own context, so the model is shown the
// floor it is held to instead of reading `rigor:` out of the YAML (CR-23's three `rigor_floor`
// refusals, each against a value the YAML cannot give).
//
//   - the areas' compiled rigor — what Rogo fills as `rigor.readings` (`filledRigor`) — and the
//     depth floor they set (`computeRigorFloor`, G3), with the areas that set it;
//   - the floors a draft's own facts raise: an analysis it demands (G2), a `migration` risk (G3b),
//     a `one_way` decision (G3c) — each `full`;
//   - the routing (`deriveRouting`) and the assurance level (`deriveAssuranceLevel`, or the
//     operator's pin) the draft would hoist.
//
// Pure: everything it reads is in `DesignTriageGateContext`, read before the run.

import type { AssuranceLevel } from '../../domain/assurance-level.js';
import type { DesignTriageGateContext, RigorClass } from './gate.js';
import { computeRigorFloor, rigorRank } from './gate.js';
import { deriveAssuranceLevel, deriveRouting } from './routing.js';
import type { SubmitDesignTriageInput } from './schema.js';
import { filledRigor } from './server-filled.js';

// The draft facts a floor reads; every one optional, so the tool answers before a draft exists.
export interface TriageFloorsDraft {
  readonly depth?: RigorClass;
  readonly requiredAnalyses?: readonly { readonly kind: string }[];
  readonly risks?: readonly { readonly kind: string; readonly location: string }[];
  readonly decisions?: readonly { readonly title: string; readonly reversibility: string }[];
}

export interface TriageFloor {
  readonly rigor: RigorClass;
  // Which rule sets it, by the gate's rule name.
  readonly rule:
    | 'rigor_floor'
    | 'analysis_below_full'
    | 'migration_below_full'
    | 'one_way_below_full';
  readonly because: string;
}

export interface TriageFloors {
  // What Rogo writes as `rigor`: one reading per classified area, its compiled class.
  readonly readings: SubmitDesignTriageInput['rigor'];
  // Every floor in force, the areas' first, then the draft's.
  readonly floors: readonly TriageFloor[];
  // The strictest of them; null: no floor, any depth passes.
  readonly depthFloor: RigorClass | null;
  // The draft's depth against the floor, when it named one.
  readonly depth?: { readonly asked: RigorClass; readonly passes: boolean };
  // The routing and the assurance level a draft with these facts would hoist.
  readonly routing: ReturnType<typeof deriveRouting>;
  readonly assuranceLevel: { readonly level: AssuranceLevel; readonly pinned: boolean };
}

/** The floors the gate holds a triage to, for the classified areas and the draft's facts. */
export function triageFloorsOf(
  ctx: DesignTriageGateContext,
  draft: TriageFloorsDraft = {},
): TriageFloors {
  const readings = filledRigor(ctx);
  const floors: TriageFloor[] = [];
  const areaFloor = computeRigorFloor(ctx);
  if (areaFloor !== null)
    floors.push({
      rigor: areaFloor.rigor,
      rule: 'rigor_floor',
      because: `area(s) ${areaFloor.areas.join(', ')} compile to rigor '${areaFloor.rigor}' (the strictest over every folder each covers)`,
    });
  const analyses = draft.requiredAnalyses ?? [];
  if (analyses.length > 0)
    floors.push({
      rigor: 'full',
      rule: 'analysis_below_full',
      because: `only a full design runs analyses (${[...new Set(analyses.map((a) => a.kind))].join(', ')})`,
    });
  const migrations = (draft.risks ?? []).filter((risk) => risk.kind === 'migration');
  if (migrations.length > 0)
    floors.push({
      rigor: 'full',
      rule: 'migration_below_full',
      because: `a migration risk (${migrations.map((risk) => risk.location).join(', ')})`,
    });
  const oneWay = (draft.decisions ?? []).filter((d) => d.reversibility === 'one_way');
  if (oneWay.length > 0)
    floors.push({
      rigor: 'full',
      rule: 'one_way_below_full',
      because: `a one-way decision (${oneWay.map((d) => d.title).join(', ')})`,
    });
  const depthFloor = floors.reduce<RigorClass | null>(
    (best, floor) =>
      best === null || rigorRank(floor.rigor) > rigorRank(best) ? floor.rigor : best,
    null,
  );
  // The routing and the level read these fields alone (`routing.ts`).
  const payload = {
    verdict: { depth: draft.depth ?? depthFloor ?? 'minimal' },
    rigor: readings,
    risks: draft.risks ?? [],
    decisions: draft.decisions ?? [],
  } as unknown as SubmitDesignTriageInput;
  return {
    readings,
    floors,
    depthFloor,
    ...(draft.depth !== undefined && {
      depth: {
        asked: draft.depth,
        passes: depthFloor === null || rigorRank(draft.depth) >= rigorRank(depthFloor),
      },
    }),
    routing: deriveRouting(payload),
    assuranceLevel:
      ctx.assuranceLevelPin === null
        ? { level: deriveAssuranceLevel(payload, ctx.areaIndex), pinned: false }
        : { level: ctx.assuranceLevelPin, pinned: true },
  };
}
