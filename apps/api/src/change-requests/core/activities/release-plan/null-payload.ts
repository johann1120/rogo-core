// Canned payloads for the hermetic path: the depth scenarios an e2e run
// drives with no LLM at all.
//
// They are NOT stubs — the Null agent pushes them through the same schema,
// the same gate and the same renderer a real run uses, so an e2e at each
// depth exercises the rules end to end. A canned payload that would not
// survive its own gate is an LSP violation and the Null path throws on it.
//
// Everything structural is DERIVED from the gate context rather than written
// down: the files are the detailed design's, the work beyond code and the
// planning conditions are the listed ones, and the satisfied requirements are
// the ones the run actually recorded. A literal list could only agree with one
// world and would break the moment a real intake fed the pipeline.
//
// The canned plan is ONE phase holding every detailed-design file — it
// exercises file placement (_plans/mvp-rework/08-planner.md) — and one phase
// needs no `splitReason`. The plan's phases become the CR's phase rows, so a
// canned plan with N phases makes every hermetic e2e run N phases; one keeps
// the Null pipeline the single-phase shape the suite is written against. 07's
// canned detailed design pairs each `src/<key>.ts` with its `src/<key>.spec.ts`,
// so the phase names a test. With no design file on the list (a docs-only
// detail, or a bare unit test) it names `src/change.ts` and its spec, each with
// the reason it is off the list. Where no detailed design ran (a `minimal`
// triage, design-levels-adoption 9.2) there is no list: the phase names the
// same pair as its own choice, places every component of the high-level design,
// and its one step says its spec shows every requirement it satisfies (9.3).

import type { ContractScenario } from '../../structured-contract/index.js';

import type { ReleasePlanGateContext } from './gate.js';
import type { SubmitReleasePlanInput } from './schema.js';

// What a bare unit test with no world stands in with.
const PHASE_ID = 'P1';
const FALLBACK_REQUIREMENT_IDS = ['R1'];
const FALLBACK_FILES = ['src/change.ts', 'src/change.spec.ts'];
const FALLBACK_REASON =
  'The detailed design lists no file; the change and its test land here (hermetic plan).';

type NullContext = Pick<
  ReleasePlanGateContext,
  'requirementIds' | 'designFiles' | 'beyondCodeList' | 'planningConditions'
> &
  Partial<
    Pick<
      ReleasePlanGateContext,
      | 'functionalAreaList'
      | 'plannerMode'
      | 'designComponents'
      | 'decisionSpecs'
      | 'specsRunAfterDelivery'
    >
  >;

export function nullReleasePlanPayload(
  scenario: ContractScenario,
  ctx?: NullContext,
): SubmitReleasePlanInput {
  const highLevel = ctx?.plannerMode === 'solution_design';
  const files = withDecisionSpecs(phaseFiles(ctx, highLevel), ctx);
  const afterDelivery =
    ctx?.specsRunAfterDelivery === true ? (ctx.decisionSpecs ?? []).map((spec) => spec.path) : [];
  const conditions = (ctx?.planningConditions ?? []).map((condition) => condition.id);
  const components = (ctx?.designComponents ?? []).map((component) => component.key);
  return {
    summary:
      scenario === 'full'
        ? [
            'Add the operation end to end in one phase.',
            'Harden the input handling the design derived in the same phase.',
          ]
        : ['Change the summary wording at its single call site and pin it with a test.'],
    phases: [
      {
        id: PHASE_ID,
        title: 'Deliver the whole change in one phase',
        delivers: [
          'The whole path — entry point to printed output — with the riskiest work front-loaded.',
        ],
        files,
        after: [],
        // Every listed entry, as listed — the stored form the gate holds a plan
        // to (a canned payload is judged as written). The one phase owns all of
        // it; with none listed it stays empty, since a plan may carry nothing
        // else.
        beyondCode: (ctx?.beyondCodeList ?? []).map((entry) => entry.text),
        satisfies: satisfiedIds(ctx),
        ...(highLevel && { components }),
        ...(conditions.length > 0 && { addressesConditions: conditions }),
        // Its one phase creates every new and amended functional area on the list
        // (15-functional-domain-gates); the detailed design put their map files on its list, and so
        // in this phase.
        createsFunctionalAreas: (ctx?.functionalAreaList ?? [])
          .filter((entry) => entry.status !== 'existing')
          .map((entry) => entry.functionalAreaId),
        steps: [
          {
            id: 'S1',
            title: 'Deliver the whole change in one phase',
            does: ['Write the entry point to printed output, riskiest work first, with its test.'],
            // Every phase file is named by a step (`file_unstepped`).
            files: files.map((file) => file.path),
            doneMeans: ['The change compiles and its test shows the printed output.'],
            after: [],
            ...(highLevel && { verifies: satisfiedIds(ctx) }),
            ...(afterDelivery.length > 0 && { verifiedBy: { specs: afterDelivery } }),
          },
        ],
      },
    ],
    documentConformance: [],
    // The canned plan relies on nothing existing beyond its file list (whose statuses the file rule
    // checks), so it states no claim (verified-review-cycle 11.2).
    claims: [],
  };
}

// The detailed design's files as listed (a `removed` one is `existing` until the phase deletes
// it), or the fallback pair, each with its reason. Declared `new` on purpose: a `new` path is
// never checked against the worktree, and the hermetic repo's contents are not this contract's
// business.
function phaseFiles(
  ctx: NullContext | undefined,
  highLevel: boolean,
): SubmitReleasePlanInput['phases'][number]['files'] {
  const designed = ctx?.designFiles ?? [];
  if (designed.length > 0) {
    return designed.map((file) => ({ path: file.path, status: file.status }));
  }
  // No detailed design ran: no list to be off, so no reason.
  if (highLevel) return FALLBACK_FILES.map((path) => ({ path, status: 'new' as const }));
  return FALLBACK_FILES.map((path) => ({
    path,
    status: 'new' as const,
    notInDesignReason: FALLBACK_REASON,
  }));
}

type PlannedFiles = SubmitReleasePlanInput['phases'][number]['files'];

function withDecisionSpecs(files: PlannedFiles, ctx: NullContext | undefined): PlannedFiles {
  const placed = new Set(files.map((file) => file.path));
  return [
    ...files,
    ...(ctx?.decisionSpecs ?? [])
      .filter((spec) => !placed.has(spec.path))
      .map((spec) => ({ path: spec.path, status: spec.status })),
  ];
}

// The universe, when there is one — a phase may not claim an id nobody wrote.
function satisfiedIds(ctx?: NullContext): string[] {
  const known = ctx?.requirementIds ?? [];
  return known.length > 0 ? [...new Set(known)] : FALLBACK_REQUIREMENT_IDS;
}
