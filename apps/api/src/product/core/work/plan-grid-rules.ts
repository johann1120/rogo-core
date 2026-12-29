// `checkPlanGrid` (_plans/plans-in-rogo-work-units.md, 2.2–2.4): the cut rules over a parsed plan,
// pure — its view of Rogo is the context it is handed, never a store. Errors refuse a filing;
// warnings are advice. What the parser could not read comes first, as errors.
//
// - The cut (2.2): a phase is in one work item, a work item's phases
//   are consecutive; every functional area is the repository's or marked ★ new (a warning that
//   names it; ★ on one the code map has is an error); product-area links and parents are in
//   this product, and new areas satisfy the coordinator's captured alignment policy; every work item has "Done when" lines, a proposed
//   approach, a kind a plan files (a Request, a Bug or Tech debt — an Epic is split into more work
//   items) and fields its kind's input takes.
// - Size: warnings for a phase that
//   delivers no "Done when" line of its own.
// - Dependencies (2.4): no cycle; a target in the grid or an open work item of the customer; each
//   edge says why; a phase that needs another work item's work comes after it. A dependent work
//   item waits until that one's change requests complete — Rogo's readiness, unchanged.

import {
  PLAN_ITEM_KINDS,
  PLAN_PROBLEM_CODES,
  type PlanDependency,
  type PlanGrid,
  type PlanProblem,
  type PlanWorkItem,
} from '@rogo/api-schemas';

import { functionalAreaId } from '../areas/area-alignment.js';
import { type PlanAreaRulesContext, productAreaProblems } from './plan-area-rules.js';
import type { ParsedPlan } from './plan-grid.js';
import { type PlanItemScope, planItemInput } from './plan-work-item.js';

// Captured context: work scope, native product-area hierarchy, synchronization facts, the
// repository's functional areas and the customer's open work items.
export interface PlanRulesContext extends PlanItemScope, PlanAreaRulesContext {
  readonly functionalAreaIds: readonly string[];
  readonly openWorkItems: readonly { readonly id: string; readonly displayNumber: string }[];
  readonly existingWork: readonly ExistingWork[];
}

export interface ExistingWork {
  readonly id: string;
  readonly displayNumber: string;
  readonly title: string;
  readonly kind: string;
  readonly projectIds: readonly string[];
  readonly underDelivery: readonly string[];
}

// One "comes after" edge the filing writes: the later work item of the grid after the earlier one,
// a grid ref or an open work item's id, with its why.
export interface PlanEdge {
  readonly later: string;
  readonly earlier: { readonly ref: string } | { readonly workItemId: string };
  readonly why: string;
}

export interface PlanRulesResult {
  readonly errors: PlanProblem[];
  readonly warnings: PlanProblem[];
  readonly edges: PlanEdge[];
  readonly updates: ReadonlyMap<string, string>;
}

const FIT_FINDINGS: ReadonlySet<string> = new Set(
  PLAN_PROBLEM_CODES.filter((code) => code.startsWith('fit_')),
);

const phaseNumber = (id: string): number => Number(id.slice(1));

class Found {
  readonly errors: PlanProblem[] = [];
  readonly warnings: PlanProblem[] = [];
  error(code: PlanProblem['code'], message: string, at?: string): void {
    this.errors.push({ code, message, ...(at !== undefined && { at }) });
  }
  warn(code: PlanProblem['code'], message: string, at?: string): void {
    this.warnings.push({ code, message, ...(at !== undefined && { at }) });
  }
}

// ── the cut ───────────────────────────────────────────────────────────────────

function cutRules(grid: PlanGrid, found: Found): void {
  const itemsOfPhase = new Map<string, string[]>();
  for (const phase of grid.phases) {
    itemsOfPhase.set(phase.id, [...(itemsOfPhase.get(phase.id) ?? []), phase.workItemRef]);
  }
  for (const [id, items] of itemsOfPhase) {
    if (items.length > 1) {
      found.error(
        'phase_in_two_items',
        `${id} has ${String(items.length)} rows (${[...new Set(items)].join(', ')}): a phase is in one work item.`,
        id,
      );
    }
  }
  const order = [...new Set(grid.phases.map((p) => p.id))].toSorted(
    (a, b) => phaseNumber(a) - phaseNumber(b),
  );
  for (const item of grid.workItems) {
    const at = item.phaseIds.map((id) => order.indexOf(id)).toSorted((a, b) => a - b);
    const first = at[0];
    const last = at.at(-1);
    if (first === undefined || last === undefined) continue;
    if (last - first + 1 !== at.length) {
      const between = order.slice(first, last + 1).filter((id) => !item.phaseIds.includes(id));
      found.error(
        'phases_not_consecutive',
        `${item.ref}'s phases are not consecutive: ${between.join(', ')} ${between.length === 1 ? 'sits' : 'sit'} between them in another work item.`,
        item.ref,
      );
    }
  }
}

function areaRules(grid: PlanGrid, context: PlanRulesContext, found: Found): void {
  const known = new Set(context.functionalAreaIds);
  const publishedByAreas = new Set(
    grid.areas
      .filter(
        (area) =>
          area.areaId === null && area.newFunctionalArea?.repositoryId === context.repositoryId,
      )
      .map((area) => area.newFunctionalArea?.functionalAreaId ?? functionalAreaId(area.title)),
  );
  for (const item of grid.workItems) {
    const added = new Set(item.newFunctionalAreas);
    for (const area of new Set(item.functionalAreas)) {
      if (added.has(area) && known.has(area)) {
        found.error(
          'new_area_exists',
          `${item.ref} marks functional area \`${area}\` ★ new, but the repository's code map has it: drop the ★.`,
          item.ref,
        );
      } else if (added.has(area) && !publishedByAreas.has(area)) {
        found.warn(
          'new_area',
          `${item.ref} adds functional area \`${area}\`, not in the repository's code map yet: its change request adds it to \`_rogo/functional-area-list.yaml\` and the policy of its folder.`,
          item.ref,
        );
      } else if (!known.has(area) && !publishedByAreas.has(area)) {
        found.error(
          'unknown_area',
          `${item.ref} names functional area \`${area}\`, which is not in the repository's code map: mark it \`★ ${area}\` when this plan's work adds it.`,
          item.ref,
        );
      }
    }
  }
}

function kindRule(item: PlanWorkItem, context: PlanRulesContext, found: Found): void {
  if ((PLAN_ITEM_KINDS as readonly string[]).includes(item.kind)) {
    const built = planItemInput(item, context);
    if (!built.ok) found.errors.push(...built.problems);
    return;
  }
  found.error(
    'kind_not_filed',
    item.kind === 'epic'
      ? `${item.ref} is an Epic: a plan files no Epics — split it into more work items, one change request each.`
      : `${item.ref}'s kind is \`${item.kind}\`: a plan files a request, a bug or tech_debt.`,
    item.ref,
  );
}

function criteriaRules(grid: PlanGrid, item: PlanWorkItem, found: Found): void {
  const ids = new Set(item.acceptanceCriteria.map((c) => c.id));
  for (const phase of grid.phases.filter((p) => p.workItemRef === item.ref)) {
    const unknown = phase.criteria.filter((id) => !ids.has(id));
    if (unknown.length > 0) {
      found.error(
        'unknown_criterion',
        `${phase.id} covers ${unknown.join(', ')}, which ${item.ref}'s "Done when" does not list.`,
        phase.id,
      );
    }
    if (phase.criteria.length === 0) {
      found.warn(
        'phase_too_small',
        `${phase.id} delivers no "Done when" line of its own: it may not stand alone.`,
        phase.id,
      );
    }
  }
}

function itemRules(grid: PlanGrid, context: PlanRulesContext, found: Found): void {
  for (const item of grid.workItems) {
    kindRule(item, context, found);
    if (item.acceptanceCriteria.length === 0) {
      found.error('no_done_when', `${item.ref} has no "Done when" lines (\`- AC1 …\`).`, item.ref);
    }
    if (!hasSteps(grid, item)) {
      found.error(
        'no_guidance',
        `${item.ref}'s phases have no steps: its proposed approach is empty.`,
        item.ref,
      );
    }
    criteriaRules(grid, item, found);
  }
}

function hasSteps(grid: PlanGrid, item: PlanWorkItem): boolean {
  return grid.phases.some((p) => p.workItemRef === item.ref && p.body.trim() !== '');
}

// ── work items that already exist ─────────────────────────────────────────────

function existingProblem(
  item: PlanWorkItem,
  work: ExistingWork,
  context: PlanRulesContext,
): string | null {
  const named = `${item.ref} updates ${work.displayNumber}`;
  if (work.kind !== item.kind)
    return `${named}, which is a ${work.kind}, not a ${item.kind}: a work item's kind does not change.`;
  if (!work.projectIds.includes(context.projectId))
    return `${named}, which is not in this plan's project.`;
  if (work.underDelivery.length > 0)
    return `${named}, which already has ${work.underDelivery.join(', ')}: cancel it first, or file this as a new work item.`;
  return null;
}

function existingRules(
  grid: PlanGrid,
  context: PlanRulesContext,
  found: Found,
): Map<string, string> {
  const updates = new Map<string, string>();
  for (const item of grid.workItems) {
    if (item.existing === null) continue;
    const id = resolveOpen(item.existing, context.existingWork)?.id;
    const work = context.existingWork.find((row) => row.id === id);
    if (work === undefined) {
      found.error(
        'existing_item',
        `${item.ref} updates ${item.existing}, which is not an open work item of the customer.`,
        item.ref,
      );
      continue;
    }
    const twice = [...updates].find(([, other]) => other === work.id)?.[0];
    const problem =
      twice === undefined
        ? existingProblem(item, work, context)
        : `${twice} and ${item.ref} both update ${work.displayNumber}.`;
    if (problem !== null) {
      found.error('existing_item', problem, item.ref);
      continue;
    }
    updates.set(item.ref, work.id);
    const fields = Object.keys(item.fields).join(', ');
    const more = fields === '' ? '' : `, and ${fields}`;
    found.warn(
      'updates_existing',
      `${item.ref} replaces the text of ${work.displayNumber} "${work.title}": its title, description, "Done when", proposed approach, functional areas and product areas${more}. Its status, files and dependencies stay.`,
      item.ref,
    );
  }
  return updates;
}

// ── dependencies ──────────────────────────────────────────────────────────────

function resolveOpen(
  target: string,
  rows: PlanRulesContext['openWorkItems'],
): { readonly id: string } | undefined {
  const word = target.trim().toLowerCase();
  const number = /^#?(\d+)$/.exec(word)?.[1] ?? /^[a-z]{1,2}-(\d+)$/.exec(word)?.[1];
  return rows.find(
    (w) =>
      w.id.toLowerCase() === word ||
      w.displayNumber.toLowerCase() === word ||
      (number !== undefined && w.displayNumber.toLowerCase().endsWith(`-${number}`)),
  );
}

interface DependencyScope {
  readonly item: PlanWorkItem;
  readonly refs: ReadonlySet<string>;
  readonly order: readonly string[];
  readonly firstPhase: ReadonlyMap<string, number>;
  readonly context: PlanRulesContext;
  readonly updates: ReadonlyMap<string, string>;
}

const targetName = (dep: PlanDependency): string =>
  'ref' in dep.on ? dep.on.ref : dep.on.workItem;

// The edge one dependency makes, or null when it makes none; its problems reported.
function edgeOf(dep: PlanDependency, scope: DependencyScope, found: Found): PlanEdge | null {
  const { item } = scope;
  if (dep.why.trim() === '') {
    found.error(
      'dependency_without_why',
      `${dep.phaseId}'s dependency on ${targetName(dep)} says no why: write \`<work item> — <why>\`.`,
      dep.phaseId,
    );
  }
  const open =
    'ref' in dep.on ? undefined : resolveOpen(dep.on.workItem, scope.context.openWorkItems);
  const updatedBy = [...scope.updates].find(([, id]) => id === open?.id)?.[0];
  if (!('ref' in dep.on) && updatedBy === undefined) {
    if (open !== undefined)
      return { later: item.ref, earlier: { workItemId: open.id }, why: dep.why.trim() };
    found.error(
      'unknown_dependency',
      `${dep.phaseId} depends on ${dep.on.workItem}, which is neither in the grid nor an open work item of the customer.`,
      dep.phaseId,
    );
    return null;
  }
  const target = 'ref' in dep.on ? dep.on.ref : (updatedBy ?? '');
  if (target === item.ref) {
    found.error(
      'dependency_cycle',
      `${dep.phaseId} names its own work item ${item.ref}.`,
      dep.phaseId,
    );
    return null;
  }
  if (!scope.refs.has(target)) {
    found.error(
      'unknown_dependency',
      `${dep.phaseId} depends on ${target}, which is not in the grid.`,
      dep.phaseId,
    );
    return null;
  }
  if ((scope.firstPhase.get(target) ?? -1) > scope.order.indexOf(dep.phaseId)) {
    found.error(
      'dependency_on_later_item',
      `${dep.phaseId} needs ${target}, whose phases come after it: put ${dep.phaseId} in a later work item, or ${target}'s phases first.`,
      dep.phaseId,
    );
  }
  return { later: item.ref, earlier: { ref: target }, why: dep.why.trim() };
}

function dependencyRules(
  grid: PlanGrid,
  context: PlanRulesContext,
  updates: ReadonlyMap<string, string>,
  found: Found,
): PlanEdge[] {
  const refs = new Set(grid.workItems.map((i) => i.ref));
  const order = [...new Set(grid.phases.map((p) => p.id))].toSorted(
    (a, b) => phaseNumber(a) - phaseNumber(b),
  );
  const firstPhase = new Map(
    grid.workItems.map((i) => [
      i.ref,
      Math.min(...i.phaseIds.map((id) => order.indexOf(id)).filter((n) => n >= 0)),
    ]),
  );
  const edges: PlanEdge[] = [];
  for (const item of grid.workItems) {
    const scope: DependencyScope = { item, refs, order, firstPhase, context, updates };
    for (const dep of item.dependsOn) {
      const edge = edgeOf(dep, scope, found);
      if (edge !== null) edges.push(edge);
    }
  }
  for (const cycle of cyclesOf(edges)) {
    found.error(
      'dependency_cycle',
      `The work items depend on each other in a cycle: ${cycle.join(' → ')}.`,
      cycle[0],
    );
  }
  return mergedEdges(edges);
}

// One edge per pair; its whys, each once.
function mergedEdges(edges: readonly PlanEdge[]): PlanEdge[] {
  const byPair = new Map<string, { edge: PlanEdge; whys: string[] }>();
  for (const edge of edges) {
    const key = `${edge.later}>${'ref' in edge.earlier ? edge.earlier.ref : edge.earlier.workItemId}`;
    const was = byPair.get(key);
    if (was === undefined) byPair.set(key, { edge, whys: edge.why === '' ? [] : [edge.why] });
    else if (edge.why !== '' && !was.whys.includes(edge.why)) was.whys.push(edge.why);
  }
  return [...byPair.values()].map(({ edge, whys }) => ({ ...edge, why: whys.join('; ') }));
}

// Each cycle among the grid's own work items, as the path that closes it (`W1 → W2 → W1`).
function cyclesOf(edges: readonly PlanEdge[]): string[][] {
  const next = new Map<string, string[]>();
  for (const edge of edges) {
    if (!('ref' in edge.earlier)) continue;
    next.set(edge.later, [...(next.get(edge.later) ?? []), edge.earlier.ref]);
  }
  const cycles: string[][] = [];
  const seen = new Set<string>();
  const visit = (node: string, path: string[]): void => {
    const at = path.indexOf(node);
    if (at !== -1) {
      const cycle = [...path.slice(at), node];
      const key = cycle
        .slice(0, -1)
        .toSorted((a, b) => a.localeCompare(b))
        .join(',');
      if (!seen.has(key)) {
        seen.add(key);
        cycles.push(cycle);
      }
      return;
    }
    for (const to of next.get(node) ?? []) visit(to, [...path, node]);
  };
  for (const node of next.keys()) visit(node, []);
  return cycles;
}

// ── overrides ─────────────────────────────────────────────────────────────────

function overrideRules(grid: PlanGrid, found: Found): void {
  const known = {
    phase: new Set(grid.phases.map((p) => p.id)),
    area: new Set(grid.areas.map((area) => area.ref)),
    work_item: new Set(grid.workItems.map((i) => i.ref)),
  };
  for (const override of grid.overrides) {
    if (!FIT_FINDINGS.has(override.finding)) {
      found.error(
        'override_unknown',
        `An override names \`${override.finding}\`: only a fit judge finding (${[...FIT_FINDINGS].join(', ')}) can be overruled.`,
        override.on.ref,
      );
    }
    if (!known[override.on.kind].has(override.on.ref)) {
      found.error(
        'override_unknown',
        `An override names ${override.on.ref}, which the plan does not have.`,
        override.on.ref,
      );
    }
    if (override.reason.trim() === '') {
      found.error(
        'override_unknown',
        `The override of ${override.on.ref} gives no reason.`,
        override.on.ref,
      );
    }
  }
}

export function checkPlanGrid(parsed: ParsedPlan, context: PlanRulesContext): PlanRulesResult {
  const found = new Found();
  found.errors.push(...parsed.problems);
  const { grid } = parsed;
  cutRules(grid, found);
  found.errors.push(...productAreaProblems(grid, context));
  areaRules(grid, context, found);
  itemRules(grid, context, found);
  const updates = existingRules(grid, context, found);
  const edges = dependencyRules(grid, context, updates, found);
  overrideRules(grid, found);
  return { errors: found.errors, warnings: found.warnings, edges, updates };
}
