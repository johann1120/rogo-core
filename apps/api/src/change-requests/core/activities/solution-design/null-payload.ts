// Canned payloads for the hermetic path (req §15): the depth scenarios an
// e2e run drives with no LLM at all. High-level designs since the design split
// (_plans/mvp-rework/07-design-split.md): no citations, analyses or verification — the canned
// detailed design (`detailed-design/null-payload.ts`) is built from these and carries them.
//
// They are NOT stubs — the Null agent pushes them through the same schema,
// the same gate and the same renderers a real run uses, so a hermetic e2e at
// each depth exercises the rules end-to-end. A canned payload that would not
// survive its own gate is an LSP violation, and a unit test asserts exactly
// that.
//
// They are written against the hermetic upstream the other canned payloads
// describe: an intake that recorded R1 and R2, and a design triage whose own
// canned verdict at this depth named these mustCover points and demanded
// these analyses. That coupling is the point — drift between two canned
// worlds fails in a unit test rather than in an e2e minutes later.

import type { CompiledAreaIndex, CrFunctionalAreaEntry } from '@rogo/api-schemas';
import { knownAreaIds } from '../../../../governance/core/code-map-driven-governance/labels.js';
import { topLevelFunctionalArea } from '../../../../governance/core/code-map-driven-governance/new-functional-areas.js';
import type { ContractScenario } from '../../structured-contract/index.js';

import type { SubmitDesignInput } from './schema.js';
import { UNMAPPED_AREA } from './schema.js';

// The requirement ids the canned design leaves unaddressed: every id the
// intake recorded that the design does not satisfy. Derived from the gate
// context rather than hardcoded, so the canned design agrees with the world
// it lands in — a minimal intake records only R1, and a design that then
// declared R2 "not addressed" would fail its own gate.
function notAddressed(requirementIds: readonly string[], reason: string) {
  return requirementIds.filter((id) => id !== 'R1').map((id) => ({ id, reason }));
}

// The CR functional area list a canned design completes (15-functional-domain-gates): the
// incoming list (intake's, on a gated CR) and the repository's map.
export interface NullListContext {
  incoming: readonly CrFunctionalAreaEntry[];
  areaIndex: CompiledAreaIndex;
}

// The new functional area every canned design lists on a mapped repository, so the Null pipeline
// exercises the whole path: the design lists it, the detailed design places its file and its map
// files, the plan creates it in its one phase, the Null developer writes it with
// `write_functional_area`'s writer, and the phase rules find it in the map.
export const NULL_FUNCTIONAL_AREA = 'null-change';
export const NULL_FUNCTIONAL_AREA_DIR = 'src/null-change';
const NULL_UNUSED = 'The Null pipeline writes no code.';

// The id the canned design creates: `null-change`, or the first `null-change-<n>` the map does not
// declare yet. A repository a Null CR already ran on and merged into (the e2e stack's `sample-repo`
// across specs of one seed) declares `null-change` from then on, and a fixed id would collide with
// it (`map_proposal_collides`), failing the canned design's own gate.
function nullFunctionalAreaOf(known: readonly string[]): { id: string; dir: string } {
  const taken = new Set(known);
  let id = NULL_FUNCTIONAL_AREA;
  let n = 1;
  while (taken.has(id)) {
    n += 1;
    id = `${NULL_FUNCTIONAL_AREA}-${String(n)}`;
  }
  return { id, dir: id === NULL_FUNCTIONAL_AREA ? NULL_FUNCTIONAL_AREA_DIR : `src/${id}` };
}

export function nullDesignPayload(
  scenario: ContractScenario,
  requirementIds: readonly string[],
  list?: NullListContext | null,
): SubmitDesignInput {
  const payload = scenarioPayload(scenario, requirementIds);
  if (list === undefined || list === null) return payload;
  return withNullList(payload, list);
}

function scenarioPayload(
  scenario: ContractScenario,
  requirementIds: readonly string[],
): SubmitDesignInput {
  switch (scenario) {
    // `dispute` and `fix` are a reviewer's scenarios: a contract that does not declare one runs it
    // as `full` (`scenarioFor`).
    case 'dispute':
    case 'fix':
    case 'full': {
      return fullPayload(requirementIds);
    }
    case 'minimal': {
      return minimalPayload(requirementIds);
    }
  }
}

// The canned design on a CR with a list. With a map: the incoming entries kept (an `unmapped`
// one dropped, saying why), plus `null-change` (or the first free `null-change-<n>`) under the
// map's top-level functional area, and every component in it. With no map: the incoming list as it is, the components `unmapped`.
function withNullList(payload: SubmitDesignInput, list: NullListContext): SubmitDesignInput {
  const known = knownAreaIds(list.areaIndex);
  if (known === undefined) {
    return { ...payload, functionalAreas: [...list.incoming], droppedFunctionalAreas: [] };
  }
  const area = nullFunctionalAreaOf(known);
  const kept = list.incoming.filter((entry) => entry.functionalAreaId !== UNMAPPED_AREA);
  const parent = topLevelFunctionalArea(list.areaIndex);
  const created: CrFunctionalAreaEntry = {
    status: 'new',
    functionalAreaId: area.id,
    role: kept.some((entry) => entry.role === 'primary') ? 'touched' : 'primary',
    reason: 'The Null design puts its change in a functional area of its own.',
    name: 'Null change',
    purpose: 'Where the Null pipeline puts its change.',
    crossCutting: false,
    dir: area.dir,
    unusedReason: NULL_UNUSED,
    ...(parent !== null && { parent }),
  };
  // The parent is on the list too: the canned developer's files land under it (`src/` on
  // `sample-repo`), and its reach must be covered (`functional_area_reach_unlisted`).
  const parentEntry: CrFunctionalAreaEntry[] =
    parent === null || kept.some((entry) => entry.functionalAreaId === parent)
      ? []
      : [
          {
            status: 'existing',
            functionalAreaId: parent,
            role: 'touched',
            reason: 'The Null design changes code under the top-level functional area.',
            unusedReason: NULL_UNUSED,
          },
        ];
  return {
    ...payload,
    components: payload.components.map((component) => ({
      ...component,
      areas: [area.id],
    })),
    functionalAreas: [
      ...kept.map((entry) =>
        entry.unusedReason === undefined ? { ...entry, unusedReason: NULL_UNUSED } : entry,
      ),
      ...parentEntry,
      created,
    ],
    droppedFunctionalAreas: list.incoming
      .filter((entry) => entry.functionalAreaId === UNMAPPED_AREA)
      .map((entry) => ({
        functionalAreaId: entry.functionalAreaId,
        reason: 'The repository has a code map: the change lands in a functional area of it.',
      })),
  };
}

// Exercises everything the high-level design carries: two keyed components and a high-level
// design with a change map, three alternatives (one do-nothing), a one-way decision that derives
// D1, an accepted risk, one requirement explicitly not addressed, and an explicit assumption.
function fullPayload(requirementIds: readonly string[]): SubmitDesignInput {
  return {
    altitude: 'high',
    depth: 'full',
    context: [
      'The sample library exposes one arithmetic operation and prints a summary line.',
      'The request adds a second operation alongside it.',
    ],
    goals: ['Expose a second arithmetic operation', 'Keep the printed summary format stable'],
    nonGoals: ['Reworking the printing layer'],
    approach: {
      summary: ['Add the operation beside the existing one and reuse the current formatter.'],
      narrative:
        'The existing entry point already dispatches by operation name, so the new operation is registered next to the current one and reuses the same result formatter. Nothing about the printed shape changes, which keeps existing callers working.',
      diagrams: [],
    },
    components: [
      {
        key: 'P1',
        name: 'Arithmetic entry point',
        kind: 'api',
        change: 'modified',
        responsibility: ['Dispatch a named operation and hand the result to the formatter.'],
        satisfies: ['R1', 'D1'],
        // `unmapped` is the one placement every repository accepts — the
        // hermetic repos carry no map, and a canned design that named an
        // area would fail its own gate the day one of them grew one.
        areas: [UNMAPPED_AREA],
        // The high-level design cites no files; the detailed design does.
        citations: [],
      },
      {
        key: 'P2',
        name: 'Second operation',
        kind: 'service',
        change: 'new',
        responsibility: ['Compute the second operation and return its result unformatted.'],
        satisfies: ['R1'],
        areas: [UNMAPPED_AREA],
        // The high-level design cites no files; the detailed design does.
        citations: [],
      },
    ],
    // A `feature` with one change map: the entry point now dispatches to the
    // new operation. Both components are `unmapped`, so both draw under Other.
    highLevel: {
      profile: { shape: 'feature', scale: 'medium' },
      headline:
        'The library gains a second arithmetic operation, dispatched by the existing entry point and printed through the shared formatter.',
      views: [
        {
          kind: 'change_map',
          title: 'Where the second operation lands',
          why: 'The new operation sits behind the entry point callers already use.',
          components: [
            { key: 'P1', change: 'changed' },
            { key: 'P2', change: 'new' },
          ],
          links: [{ from: 'P1', to: 'P2', label: 'dispatches by name', change: 'new' }],
        },
      ],
    },
    mapProposal: [],
    droppedFunctionalAreas: [],
    // The one interface the change map draws: the entry point hands the new operation its input.
    interfaces: [
      {
        id: 'I1',
        from: 'P1',
        to: 'P2',
        carries: 'The operation name and its operands in, the unformatted result back.',
      },
    ],
    decisions: [
      {
        id: 'dd-1',
        slug: 'reuse-existing-formatter',
        title: 'Reuse the existing result formatter',
        context: 'A second formatter would let the two operations print differently over time.',
        decision: 'The new operation formats its result through the existing formatter.',
        consequences:
          'Both operations stay visually identical; a future per-operation format needs this decision revisited.',
        reversibility: 'one_way',
        areas: [],
        tags: [],
        derivedRequirements: [
          {
            id: 'D1',
            statement: ['Every arithmetic operation renders through the shared formatter.'],
            rationale: 'The decision to reuse the formatter only holds if nothing bypasses it.',
          },
        ],
      },
    ],
    derivedRequirements: [
      {
        id: 'D1',
        statement: ['Every arithmetic operation renders through the shared formatter.'],
        rationale: 'The decision to reuse the formatter only holds if nothing bypasses it.',
        fromDecisionId: 'dd-1',
      },
    ],
    alternatives: [
      {
        id: 'alt-0',
        title: 'Do nothing',
        isDoNothing: true,
        approach: [
          'Leave the library with a single operation.',
          'Callers compute the second one themselves, as they do today.',
        ],
        tradeoffs: {
          pros: ['No change to ship, no compatibility risk at all'],
          cons: ['Every caller repeats the same arithmetic and formats it differently'],
        },
        whyRejected: ['The duplication across callers is exactly what the request asks to remove.'],
      },
      {
        id: 'alt-1',
        title: 'Second operation beside the first',
        isDoNothing: false,
        approach: [
          'Register the new operation next to the existing one in the same entry point.',
          'Format both results through the shared formatter.',
        ],
        tradeoffs: {
          pros: ['One dispatch path to reason about', 'No change to the printed shape'],
          cons: ['The two operations are coupled to one formatter'],
        },
        whyRejected: ['Not rejected in substance — this is the recommended approach.'],
      },
      {
        id: 'alt-2',
        title: 'A separate module per operation',
        isDoNothing: false,
        approach: [
          'Give the new operation its own module with its own formatter.',
          'The existing entry point stays untouched.',
          'Callers import whichever module they need.',
        ],
        tradeoffs: {
          pros: ['The operations evolve independently'],
          cons: ['Two printing paths drift apart', 'Callers must know which module to import'],
        },
        whyRejected: [
          'Two printing paths is the drift the shared formatter decision exists to stop.',
        ],
      },
    ],
    risks: [
      {
        id: 'RISK-1',
        risk: 'A formatting error now surfaces from two operations rather than one.',
        severity: 'low',
        accepted: true,
        owner: 'design',
        trigger: 'A caller reports an unformatted result from either operation.',
      },
    ],
    assumptions: {
      none: false,
      items: [
        {
          assumption: 'The new operation appears in the printed summary like the existing one.',
          insteadOfAsking: 'Should the new operation appear in the printed summary?',
        },
      ],
    },
    openQuestions: [],
    notAddressed: notAddressed(
      requirementIds,
      'Out of scope for this change — the printed wording is unchanged.',
    ),
    // Verbatim echo of the triage's canned full-depth mustCover points.
    documentConformance: [],
    mustCoverEcho: [
      { item: 'How the new operation is exposed', where: 'design.md#components' },
      { item: 'How results are formatted for printing', where: 'design.md#approach' },
    ],
  };
}

// The reduced set: no alternatives, no analyses, one component, a high-level
// design with one before/after list, one two-way decision, and the coverage
// and open questions folded into design.md.
function minimalPayload(requirementIds: readonly string[]): SubmitDesignInput {
  return {
    altitude: 'high',
    depth: 'minimal',
    context: ['The printed arithmetic summary is reworded.', 'No behaviour changes.'],
    goals: ['Reword the printed summary line'],
    nonGoals: ['Changing any computed value'],
    approach: {
      summary: ['Change the summary string in place.'],
      narrative:
        'The summary line is produced in one place, so the rewording is a single string change with no call-site impact.',
      diagrams: [],
    },
    components: [
      {
        key: 'P1',
        name: 'Summary formatter',
        kind: 'service',
        change: 'modified',
        responsibility: ['Produce the printed summary line.'],
        satisfies: ['R1'],
        areas: [UNMAPPED_AREA],
        // The high-level design cites no files; the detailed design does.
        citations: [],
      },
    ],
    // A small `ui` change with one before/after list: the line people read.
    highLevel: {
      profile: { shape: 'ui', scale: 'small' },
      headline: 'The printed summary line is reworded; nothing it computes changes.',
      views: [
        {
          kind: 'before_after',
          title: 'The summary line',
          why: 'The wording is the whole change.',
          surface: 'The printed summary line',
          elements: [
            {
              element: 'Summary line wording',
              change: 'changed',
              before: 'The current wording',
              after: 'The requested wording',
            },
          ],
        },
      ],
    },
    mapProposal: [],
    droppedFunctionalAreas: [],
    // One component, talking to nothing new.
    interfaces: [],
    decisions: [
      {
        id: 'dd-1',
        slug: 'reword-in-place',
        title: 'Reword in place rather than templating the summary',
        context: 'A template would be configurable but nobody has asked to configure it.',
        decision: 'The summary string is edited in place.',
        consequences: 'A future per-caller wording needs this revisited.',
        reversibility: 'two_way',
        areas: [],
        tags: [],
        derivedRequirements: [],
      },
    ],
    derivedRequirements: [],
    alternatives: [],
    risks: [],
    assumptions: {
      none: true,
      reason: ['The requested wording was stated exactly.', 'Nothing had to be assumed.'],
    },
    openQuestions: [],
    notAddressed: notAddressed(requirementIds, 'Not touched by a wording change.'),
    // Verbatim echo of the triage's canned minimal-depth mustCover point.
    documentConformance: [],
    mustCoverEcho: [{ item: 'The exact wording of the summary line', where: 'design.md#approach' }],
  };
}
