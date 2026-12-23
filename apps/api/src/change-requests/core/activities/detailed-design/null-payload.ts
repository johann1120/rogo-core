// The canned detailed design for the hermetic path (req §15), built from the high-level design
// on record — so the Null pipeline drives the detail and its gate with no model, and a canned
// detail can never name a component the canned high-level design does not have.
//
// Per high-level component, two `new` files: `src/<key>.ts` and its test `src/<key>.spec.ts` —
// neither exists in `sample-repo` or the throwaway repos the e2e spins up until a change request
// lands its spec (the canned developer writes the specs a design names), after which the next
// design on that repository names the next free `src/<key>.<n>.spec.ts`. The test file is there
// for the planner: a phase that names code and no test is refused (`phase_without_test`), and the
// canned plan places every design file in one phase — the developer's canned payload pairs
// `src/change.ts` with `src/change.spec.ts` the same way. One verification entry per requirement
// id the components satisfy, naming the spec and one case (`nullCaseTitle`). At `full`, the demanded analyses, every red cell
// mitigated and the capacity input cited where every hermetic repo has a file.

import type { AnalysisKind, CrFunctionalAreaEntry } from '@rogo/api-schemas';

import { CENTRAL_LIST_PATH, listMapFiles } from '../../domain/functional-area-list.js';

import type { ContractScenario } from '../../structured-contract/index.js';

import type { DetailedDesignGateContext, HighLevelComponent } from './gate.js';
import type { SubmitDetailedDesignInput } from './schema.js';
import { UNMAPPED_AREA } from './schema.js';

// The one file every hermetic repository has (`solution-design/null-payload.ts`).
const HERMETIC_CITED_PATH = 'README.md';

export function nullDetailedDesignPayload(
  scenario: ContractScenario,
  ctx: Pick<DetailedDesignGateContext, 'highLevel' | 'triage'> &
    Partial<Pick<DetailedDesignGateContext, 'incomingList' | 'areaIndex' | 'fileExists'>>,
): SubmitDetailedDesignInput {
  const components: HighLevelComponent[] = ctx.highLevel?.components ?? [
    { key: 'P1', name: 'The change', change: 'new', satisfies: [] },
  ];
  const specPath = freeSpecPaths(components, ctx.fileExists ?? null);
  const files = components.flatMap((component) => filesOf(component, specPath));
  const verification = [...new Set(components.flatMap((component) => component.satisfies))].map(
    (requirementId) => ({
      requirementId,
      method: 'test' as const,
      shape: 'example' as const,
      strategy: `A test of the components satisfying ${requirementId} asserts the requested behaviour.`,
      specs: components
        .filter((component) => component.satisfies.includes(requirementId))
        .map((component) => specPath(component.key)),
      cases: [nullCaseTitle(requirementId)],
    }),
  );
  const list = cannedList(ctx);
  const base = {
    ...list,
    summary: [
      `Each of the ${String(components.length)} high-level component(s) lands in a new source file and its test.`,
    ],
    narrative:
      'Each high-level component is carried by one new source file beside one new test file. No existing file changes, so nothing existing is cited.',
    diagrams: [],
    files: [...files, ...(list.files ?? [])],
    otherArtifacts: [],
    interfaceChanges: [],
    dataModelChanges: [],
    verification,
    openQuestions: [],
    documentConformance: [],
    // No existing file changes, so the canned detail states nothing about what exists.
    claims: [],
  };
  // `dispute` is a reviewer's scenario: a contract that does not declare it runs it as `full`.
  if (scenario === 'minimal') return { ...base, depth: 'minimal' };
  return { ...base, depth: 'full', analyses: cannedAnalyses(ctx.triage.requiredAnalyses) };
}

// The functional area list a canned detail leaves (15-functional-domain-gates), on a CR the list
// gates: the high-level design's list, each new functional area placed — its `folders` and its one
// code file — with that file and its map files on `files`. Nothing on a CR without a list.
function cannedList(
  ctx: Partial<Pick<DetailedDesignGateContext, 'highLevel' | 'incomingList' | 'areaIndex'>>,
): {
  functionalAreas?: CrFunctionalAreaEntry[];
  droppedFunctionalAreas: [];
  files?: SubmitDetailedDesignInput['files'];
} {
  const listed = ctx.highLevel?.functionalAreas ?? ctx.incomingList?.entries;
  if (ctx.incomingList?.gated !== true || listed === undefined) {
    return { droppedFunctionalAreas: [] };
  }
  const format = ctx.areaIndex?.format ?? 'none';
  const key = ctx.highLevel?.components[0]?.key ?? 'P1';
  const files: SubmitDetailedDesignInput['files'] = [];
  const entries = listed.map((entry): CrFunctionalAreaEntry => {
    if (entry.status !== 'new' || entry.dir === undefined) return entry;
    const codeFile = `${entry.dir}/index.ts`;
    files.push({
      path: codeFile,
      status: 'new',
      components: [key],
      areas: [entry.functionalAreaId],
      change: [`Holds the change in ${entry.name}.`],
      satisfies: [],
      citations: [],
    });
    for (const path of listMapFiles(entry, format)) {
      const there = path === CENTRAL_LIST_PATH && format === 'central';
      files.push({
        path,
        status: there ? 'existing' : 'new',
        components: [key],
        areas: [entry.functionalAreaId],
        change: [`Defines ${entry.functionalAreaId} in the code map.`],
        satisfies: [],
        citations: there
          ? [{ path, justification: 'The central list the new functional area joins.' }]
          : [],
      });
    }
    return { ...entry, folders: [entry.dir], files: [codeFile] };
  });
  return { functionalAreas: entries, droppedFunctionalAreas: [], files };
}

function filesOf(
  component: HighLevelComponent,
  specPath: (key: string) => string,
): SubmitDetailedDesignInput['files'] {
  const areas =
    component.areas === undefined || component.areas.length === 0
      ? [UNMAPPED_AREA]
      : component.areas;
  return [
    {
      path: `src/${component.key}.ts`,
      status: 'new',
      components: [component.key],
      areas,
      change: [`Implements ${component.name}.`],
      satisfies: component.satisfies,
      citations: [],
    },
    {
      path: specPath(component.key),
      status: 'new',
      components: [component.key],
      areas,
      change: [`Tests ${component.name}.`],
      satisfies: [],
      citations: [],
    },
  ];
}

/** The one test the canned detail names for a requirement, by the title the test carries. */
export function nullCaseTitle(requirementId: string): string {
  return `shows ${requirementId} holds`;
}

// Each component's spec, `src/<key>.spec.ts` — or, where the tree already has that file (the canned
// developer writes the specs a design names, so an earlier change request on the same repository
// may have landed it), the first `src/<key>.<n>.spec.ts` it does not have: the canned detail
// declares its files `new`, and the gate refuses a `new` file that is there.
export function freeSpecPaths(
  components: readonly Pick<HighLevelComponent, 'key'>[],
  fileExists: ((relPath: string) => boolean) | null,
): (key: string) => string {
  const byKey = new Map<string, string>();
  for (const { key } of components) {
    let n = 1;
    const pathOf = (): string =>
      n === 1 ? `src/${key}.spec.ts` : `src/${key}.${String(n)}.spec.ts`;
    while (fileExists?.(pathOf()) === true) n += 1;
    byKey.set(key, pathOf());
  }
  return (key) => byKey.get(key) ?? `src/${key}.spec.ts`;
}

// Every demanded analysis with one row of its real shape; every resolution a mitigation, so the
// canned detail resolves against whatever registers the high-level design kept.
function cannedAnalyses(
  demanded: readonly AnalysisKind[],
): NonNullable<SubmitDetailedDesignInput['analyses']> {
  const mitigation = (text: string) => ({ kind: 'mitigation' as const, text });
  return {
    ...(demanded.includes('threat_model') && {
      strideRows: [
        {
          element: 'The new source files',
          threat: 'tampering' as const,
          scenario: 'A caller passes input the new code does not expect.',
          resolution: mitigation('The new code validates its input before acting on it.'),
        },
      ],
    }),
    // One row per dependency whose failure behaviour the change affects (design-levels-adoption
    // 6.3): guidance for the developer, no mode owed.
    ...(demanded.includes('failure_modes') && {
      failureMatrix: [
        {
          dependency: 'the existing entry point',
          behavior: 'When it fails, the new code returns the failure to its caller unchanged.',
          resolution: mitigation('The failure propagates; nothing is half-written.'),
        },
      ],
    }),
    ...(demanded.includes('capacity') && {
      capacityMath: [
        {
          quantity: 'calls per request',
          formula: 'calls = requests × 1',
          inputs: [
            {
              name: 'requests',
              value: '1',
              source: {
                path: HERMETIC_CITED_PATH,
                justification: 'Each request makes exactly one call into the new code.',
              },
            },
          ],
          result: '1 call per request',
        },
      ],
    }),
  };
}
