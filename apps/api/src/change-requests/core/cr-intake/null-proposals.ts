// The Null host's canned proposals (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "The headless path"): one change request, an Epic of two, and
// `needs_epic`, so the e2e runs reach each. NOT stubs: each is built from the
// work item it is given and passes the same gate a real submission does, for
// a work item shaped like its scenario — a Request, a Bug or Tech debt for
// `one_cr` and `needs_epic` (which also needs another repository of the
// customer's to be two), an Epic for `epic_two_crs` (in two repositories when
// it has two; an Epic whose areas target more than two repositories needs
// more change requests than this proposes).
//
// It reads no code and cites nothing. Its one functional area is its repository's first
// top-level, non-cross-cutting declared one (on `sample-repo`, `sample-app`, the ancestor of
// everything under `src/`), or 'unmapped' where the repository declares none — a real primary on
// a mapped repository, so the gates that refuse `unmapped` there (15-functional-domain-gates) pass.
// The Null pipeline writes no code, so the entry says why no file lands in it.
//
// An Epic's plan carries its high-level design (_plans/high-level-design/plan.md, 5.3): every
// component a `kind`, profile `system` scaled by how many components there are, a headline, one
// `change_map` over every component with the plan's relations as its links, and a `flow` when the
// plan has at least two components (FLOW_MIN_COMPONENTS) — one component has nothing to hand on.

import type {
  AssessmentRequirement,
  ChangeScale,
  EpicPlan,
  HighLevelDesign,
  Proposal,
  ProposedChangeRequest,
} from '@rogo/api-schemas';
import { countOf, truncate } from '@rogo/api-schemas/primitives';

import type { WorkItemForIntake } from '../../../work-tracking/core/ports/WorkItemReader.port.js';

import { intakeKindExample, intakeKindFor } from './kinds/registry.js';

export type NullProposalScenario = 'one_cr' | 'epic_two_crs' | 'needs_epic';

interface Line {
  id: string;
  text: string;
}

// What a Null change request names: the repository's primary (`primaryAreas`), else 'unmapped'.
// Revision 1 of its CR functional area list (15): an existing entry, with Padding's escape.
export const NULL_UNUSED_REASON = 'The Null pipeline writes no code.';

function nullAreas(
  repositoryId: string,
  primaryAreas: ReadonlyMap<string, string> | undefined,
): ProposedChangeRequest['areas'] {
  const area = primaryAreas?.get(repositoryId) ?? 'unmapped';
  return [
    {
      area,
      role: 'primary',
      status: 'existing',
      reason:
        area === 'unmapped'
          ? 'The Null intake reads no code map.'
          : 'The Null intake names the top-level functional area of the repository.',
      unusedReason: NULL_UNUSED_REASON,
    },
  ];
}

// Where each change request goes: the repositories its functional areas
// target first, then the rest of its own; for `needs_epic`, the second in
// one of the customer's others, which is what makes it need an Epic.
function repositoriesFor(scenario: NullProposalScenario, workItem: WorkItemForIntake): string[] {
  const own = workItem.repositories.map((repository) => repository.id);
  const targeted = workItem.functionalAreas
    .map((area) => area.repositoryId)
    .filter((id) => own.includes(id));
  const ordered = [...new Set([...targeted, ...own])];
  const [first, second] = ordered;
  if (first === undefined) {
    throw new Error(`${workItem.displayNumber} has no repository to shape a change request in.`);
  }
  if (scenario === 'one_cr') return [first];
  if (scenario === 'epic_two_crs') return [first, second ?? first];
  return [first, workItem.otherRepositories[0]?.id ?? second ?? first];
}

function requirementFor(index: number, line: Line | undefined, ref: string): AssessmentRequirement {
  const id = `R${String(index + 1)}`;
  const what = line === undefined ? `its part of ${ref}` : `what ${line.id} of ${ref} asks for`;
  return {
    id,
    title: line === undefined ? `Its part of ${ref}` : `Delivers ${line.id} of ${ref}`,
    type: 'functional',
    statement: [`The change delivers ${what}.`],
    acceptanceCriteria: [
      {
        id: `${id}-AC1`,
        criterion: `Once the change is merged, it delivers ${what}.`,
        shape: 'example',
      },
    ],
    ...(line !== undefined && { derivedFrom: line.id }),
  };
}

// A flow needs a component to hand something to another.
const FLOW_MIN_COMPONENTS = 2;
// A flow shows at most five actors: the person and the first four components.
const FLOW_MAX_COMPONENTS = 4;

type PlanComponent = EpicPlan['components'][number];
type PlanRelation = EpicPlan['relations'][number];

function scaleOf(count: number): ChangeScale {
  if (count <= 1) return 'small';
  return count <= 3 ? 'medium' : 'large';
}

// The Null plan's high-level design, drawn from its own components and relations.
function highLevelFor(
  workItem: WorkItemForIntake,
  components: readonly PlanComponent[],
  relations: readonly PlanRelation[],
): HighLevelDesign {
  const ref = workItem.displayNumber;
  const repositories = new Set(components.map((component) => component.repositoryId)).size;
  const changeMap: HighLevelDesign['views'][number] = {
    kind: 'change_map',
    title: truncate(`The parts of ${ref}`, 80),
    why: 'Which parts the Epic changes, and how each builds on the one before it.',
    components: components.slice(0, 12).map((component) => ({
      key: component.key,
      change: component.change,
    })),
    links: relations.slice(0, 16).map((relation) => ({
      from: relation.from,
      to: relation.to,
      label: truncate(relation.what, 40),
      change: 'new' as const,
    })),
  };
  const shown = components.slice(0, FLOW_MAX_COMPONENTS);
  const flow: HighLevelDesign['views'][number] | null =
    components.length < FLOW_MIN_COMPONENTS
      ? null
      : {
          kind: 'flow',
          title: truncate(`How ${ref} lands, part by part`, 80),
          why: 'What each part hands the next, in the order the waves land them.',
          actors: ['The person', ...shown.map((component) => component.key)],
          steps: [
            {
              from: 'The person',
              to: shown.at(0)?.key ?? '',
              what: truncate(`Asks for what ${ref} delivers`, 70),
              change: 'new' as const,
            },
            ...shown.slice(1).map((to, index) => ({
              from: shown.at(index)?.key ?? '',
              to: to.key,
              what: truncate(`Hands on what ${shown.at(index)?.key ?? ''} delivers`, 70),
              change: 'new' as const,
            })),
          ],
        };
  return {
    profile: { shape: 'system', scale: scaleOf(components.length) },
    headline: truncate(
      `${ref} changes ${countOf(components.length, 'part', 'parts')} in ${countOf(repositories, 'repository', 'repositories')}: ${workItem.title}`,
      200,
    ),
    views: flow === null ? [changeMap] : [changeMap, flow],
  };
}

function planFor(workItem: WorkItemForIntake, crs: ProposedChangeRequest[]): EpicPlan {
  const ref = workItem.displayNumber;
  const components = crs.map((cr, index) => ({
    key: `K${String(index + 1)}`,
    name: truncate(`Part ${String(index + 1)} of ${ref}`, 80),
    role: truncate(`What ${cr.key} builds for ${ref}.`, 300),
    repositoryId: cr.repositoryId,
    change: 'changed' as const,
    implementedBy: [cr.key],
    kind: 'service' as const,
  }));
  // Each component beside the one before it: the order the waves give.
  const pairs = components.slice(1).map((to, index) => ({ from: components.at(index), to }));
  const contracts = pairs
    .filter((pair) => pair.from !== undefined && pair.from.repositoryId !== pair.to.repositoryId)
    .map((pair, index) => ({
      key: `T${String(index + 1)}`,
      between: [pair.from?.key ?? '', pair.to.key],
      what: `What ${pair.from?.key ?? ''} hands ${pair.to.key}, in the terms of ${ref}.`,
      honouredBy: [...(pair.from?.implementedBy ?? []), ...pair.to.implementedBy],
    }));
  const relations = pairs.map((pair) => ({
    from: pair.from?.key ?? '',
    to: pair.to.key,
    what: `${pair.to.key} builds on what ${pair.from?.key ?? ''} delivers.`,
  }));
  return {
    goals: [truncate(`${ref}: ${workItem.title}`, 600)],
    nonGoals: [],
    entities: [],
    contracts,
    designDecisions:
      crs.length < 2
        ? []
        : [
            {
              key: 'ED1',
              decision: 'The order the change requests land in',
              chosen: 'One after another, in the order proposed',
              alternatives: [
                { option: 'All at once', whyNot: 'Each builds on what the one before delivers.' },
              ],
              concerns: crs.map((cr) => cr.key),
            },
          ],
    quality: {
      security: ['Nothing changes for security.'],
      operations: ['Nothing changes for operations.'],
      cost: ['Nothing changes for cost.'],
    },
    risks: [],
    rollout: [
      crs.length < 2
        ? 'It lands as one change request.'
        : 'Each change request lands after the one before it.',
    ],
    components,
    relations,
    waves: crs.map((cr, index) => ({
      changeRequests: [cr.key],
      why: index === 0 ? 'It comes first.' : `It builds on ${crs[index - 1]?.key ?? ''}.`,
    })),
    highLevel: highLevelFor(workItem, components, relations),
  };
}

export function nullProposal(
  scenario: NullProposalScenario,
  workItem: WorkItemForIntake,
  primaryAreas?: ReadonlyMap<string, string>,
): Proposal {
  const kind = intakeKindFor(workItem.kind);
  if (kind === null) {
    throw new Error(`${workItem.displayNumber} is not a work item intake shapes.`);
  }
  const example = intakeKindExample(kind.kind);
  const ref = workItem.displayNumber;
  const repositories = repositoriesFor(scenario, workItem);
  const names = new Map(
    [...workItem.repositories, ...workItem.otherRepositories].map((r) => [r.id, r.name]),
  );
  // The "Done when" lines dealt out in turn, so every line is some change
  // request's and each change request's `covers` is what it derives from.
  const linesOf = (index: number): Line[] =>
    workItem.doneWhen.filter((_, line) => line % repositories.length === index);

  const crs = repositories.map((repositoryId, index): ProposedChangeRequest => {
    const lines = linesOf(index);
    const key = `C${String(index + 1)}`;
    return {
      key,
      repositoryId,
      title: truncate(
        repositories.length === 1 ? workItem.title : `${workItem.title}, part ${String(index + 1)}`,
        200,
      ),
      kind: kind.crKind(workItem) ?? 'change',
      covers: lines.map((line) => line.id),
      after: index === 0 || scenario === 'needs_epic' ? [] : [`C${String(index)}`],
      requirements:
        lines.length === 0
          ? [requirementFor(0, undefined, ref)]
          : lines.map((line, at) => requirementFor(at, line, ref)),
      scope: {
        in: [truncate(`What ${ref} asks of ${names.get(repositoryId) ?? repositoryId}`, 200)],
        out: [],
      },
      areas: nullAreas(repositoryId, primaryAreas),
      constraints: [],
      openQuestions: [],
      smells: [],
    };
  });

  const needsEpic = scenario === 'needs_epic';
  return {
    verdict: needsEpic
      ? {
          outcome: 'needs_epic',
          reason: ['It needs a change request in each of two repositories.'],
        }
      : { outcome: 'proceed', reason: ['The Null intake shapes the work item as it stands.'] },
    understood: [truncate(`${ref}: ${workItem.title}`, 600)],
    changeRequests: crs,
    // What the form settled, as the service may have recorded it.
    decisions: kind.carried(workItem),
    notes: example.notes,
    ...(example.plan && !needsEpic && { epicPlan: planFor(workItem, crs) }),
  };
}

// One of the Epic's change requests as a rework's Null proposal carries it.
export interface ReworkedChangeRequest {
  id: string;
  repositoryId: string;
  title: string;
}

// A rework of an Epic's plan, as the Null host proposes it (stage 4, 9b): every change request
// of the Epic that goes on kept as it is, one after another, nothing dropped, nothing affected.
// It passes the rework's gate for any Epic with at most eight such change requests.
export function nullReworkProposal(
  workItem: WorkItemForIntake,
  existing: readonly ReworkedChangeRequest[],
  primaryAreas?: ReadonlyMap<string, string>,
): Proposal {
  const ref = workItem.displayNumber;
  const lines = workItem.doneWhen;
  const crs = existing.slice(0, 8).map((cr, index): ProposedChangeRequest => {
    const mine = lines.filter((_, line) => line % existing.length === index);
    return {
      key: `C${String(index + 1)}`,
      repositoryId: cr.repositoryId,
      title: truncate(cr.title, 200),
      kind: 'change',
      covers: mine.map((line) => line.id),
      after: index === 0 ? [] : [`C${String(index)}`],
      requirements:
        mine.length === 0
          ? [requirementFor(0, undefined, ref)]
          : mine.map((line, at) => requirementFor(at, line, ref)),
      scope: { in: [truncate(`What ${ref} asks of it`, 200)], out: [] },
      areas: nullAreas(cr.repositoryId, primaryAreas),
      constraints: [],
      openQuestions: [],
      smells: [],
      existing: { changeRequestId: cr.id, action: 'keep' },
    };
  });
  return {
    verdict: { outcome: 'proceed', reason: ['The Null intake keeps the plan as it stands.'] },
    understood: [truncate(`${ref}: ${workItem.title}`, 600)],
    changeRequests: crs,
    decisions: [],
    notes: {},
    epicPlan: planFor(workItem, crs),
    rework: { drop: [], affected: [] },
  };
}
