// The planner's rules on the CR functional area list (_plans/mvp-rework/15-functional-domain-gates.md,
// 15.7): every new and amended functional area on the list is created as coder work, in exactly
// one phase, no later than the first phase that puts code in its folder, and that phase carries
// its map files. Told only — the step's `detailedDesign` parameter — and only on a CR the list
// gates (`functionalAreaList` in the gate context); a plan from before either skips them all.

import type { CodeMapFormat, CrFunctionalAreaEntry } from '@rogo/api-schemas';
import { isUnder, normalizeRepoPath } from '@rogo/api-schemas/primitives';

import { listMapFiles } from '../../domain/functional-area-list.js';

import type { SubmitReleasePlanInput } from './schema.js';

export interface FunctionalAreaPlanContext {
  detailedDesignTold: boolean;
  // The CR's functional area list as the detailed design left it; null on a CR the list does not
  // gate.
  functionalAreaList?: CrFunctionalAreaEntry[] | null;
  // Where each functional area's map files go (`listMapFiles`): the map's format, and for an
  // amendment on the older format the policy file that defines it.
  areaIndex?: { format: CodeMapFormat };
  definingPolicies?: ReadonlyMap<string, string>;
}

export type FunctionalAreaPlanFinding =
  | { rule: 'new_functional_area_not_planned'; ids: string[] }
  | { rule: 'functional_area_planned_twice'; entries: string[] }
  | { rule: 'functional_area_created_late'; entries: string[] }
  | { rule: 'functional_area_map_files_unlisted'; entries: string[] };

type PlanRule = (
  payload: SubmitReleasePlanInput,
  ctx: FunctionalAreaPlanContext,
) => FunctionalAreaPlanFinding | null;

// The list's new and amended entries, when the rules apply at all.
function createdOf(ctx: FunctionalAreaPlanContext): CrFunctionalAreaEntry[] | null {
  const list = ctx.functionalAreaList;
  if (!ctx.detailedDesignTold || list === null || list === undefined) return null;
  return list.filter((entry) => entry.status !== 'existing');
}

const notPlannedRule: PlanRule = (payload, ctx) => {
  const created = createdOf(ctx);
  if (created === null) return null;
  const planned = new Set(payload.phases.flatMap((phase) => phase.createsFunctionalAreas));
  const ids = created.map((e) => e.functionalAreaId).filter((id) => !planned.has(id));
  return ids.length === 0 ? null : { rule: 'new_functional_area_not_planned', ids };
};

const plannedTwiceRule: PlanRule = (payload, ctx) => {
  if (createdOf(ctx) === null) return null;
  const phasesOf = new Map<string, string[]>();
  for (const phase of payload.phases) {
    for (const id of new Set(phase.createsFunctionalAreas)) {
      phasesOf.set(id, [...(phasesOf.get(id) ?? []), phase.id]);
    }
  }
  const entries = [...phasesOf]
    .filter(([, phases]) => phases.length > 1)
    .map(([id, phases]) => `${id} (${phases.join(', ')})`);
  return entries.length === 0 ? null : { rule: 'functional_area_planned_twice', entries };
};

// Phases run in list order (`after` points only up, 06): a phase that puts a file under a new
// functional area's folder before the phase that creates it would commit code the map does not
// cover yet.
const createdLateRule: PlanRule = (payload, ctx) => {
  const created = createdOf(ctx);
  if (created === null) return null;
  const entries = created.flatMap((entry) => {
    if (entry.status !== 'new' || entry.dir === undefined) return [];
    const dir = entry.dir;
    const createdAt = payload.phases.findIndex((phase) =>
      phase.createsFunctionalAreas.includes(entry.functionalAreaId),
    );
    if (createdAt === -1) return [];
    const early = payload.phases
      .slice(0, createdAt)
      .filter((phase) => phase.files.some((file) => isUnder(file.path, dir)))
      .map((phase) => phase.id);
    const creator = payload.phases.at(createdAt)?.id ?? '';
    return early.length === 0
      ? []
      : [`${entry.functionalAreaId}: ${early.join(', ')} before ${creator}`];
  });
  return entries.length === 0 ? null : { rule: 'functional_area_created_late', entries };
};

const mapFilesListedRule: PlanRule = (payload, ctx) => {
  const created = createdOf(ctx);
  if (created === null) return null;
  const format = ctx.areaIndex?.format ?? 'none';
  const entries = created.flatMap((entry) => {
    const phase = payload.phases.find((p) =>
      p.createsFunctionalAreas.includes(entry.functionalAreaId),
    );
    if (phase === undefined) return [];
    const files = new Set(phase.files.map((file) => normalizeRepoPath(file.path) ?? file.path));
    const missing = listMapFiles(
      entry,
      format,
      ctx.definingPolicies?.get(entry.functionalAreaId),
    ).filter((path) => !files.has(path));
    return missing.length === 0
      ? []
      : [`${entry.functionalAreaId} in ${phase.id}: ${missing.join(', ')}`];
  });
  return entries.length === 0 ? null : { rule: 'functional_area_map_files_unlisted', entries };
};

export const FUNCTIONAL_AREA_PLAN_RULES: readonly PlanRule[] = [
  notPlannedRule,
  plannedTwiceRule,
  createdLateRule,
  mapFilesListedRule,
];

export function renderFunctionalAreaPlanFinding(finding: FunctionalAreaPlanFinding): string {
  switch (finding.rule) {
    case 'new_functional_area_not_planned': {
      return `No phase creates ${finding.ids.join(', ')}. Every new or amended functional area on the list is coder work: name it in the \`createsFunctionalAreas\` of the phase that writes it into the code map — the first phase that puts code in its folder, or an earlier one — then re-submit.`;
    }
    case 'functional_area_planned_twice': {
      return `A functional area is created in more than one phase: ${finding.entries.join('; ')}. Each is created once — keep it in the earliest phase that needs it, then re-submit.`;
    }
    case 'functional_area_created_late': {
      return `A phase puts code in a new functional area's folder before the phase that creates it: ${finding.entries.join('; ')}. Create it in that phase or an earlier one, then re-submit.`;
    }
    case 'functional_area_map_files_unlisted': {
      return `The phase that creates a functional area does not carry its map files: ${finding.entries.join('; ')}. Add them to that phase's files (from the detailed design's list), with a step that names them, then re-submit.`;
    }
  }
}
