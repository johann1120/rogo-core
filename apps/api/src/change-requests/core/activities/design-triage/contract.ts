// The `design_triage@1` structured contract — what this activity registers
// into the shared mechanism (design-stage machinery §1.3 is authoritative for
// the type; this file only fills it in).
//
// `buildGateContext` is where every read happens: the compiled area map, the
// intake's classification and requirement ids, the accepted decisions. Doing
// it once, up front, is what lets the gate itself stay pure and synchronous —
// and therefore unit-testable with nothing but fixtures.

import { ANALYSIS_KINDS, submitDesignTriageSchema } from '@rogo/api-schemas';
import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { compileAreaIndex } from '../../../../governance/core/code-map-driven-governance/area-map.js';
import { renderDocumentsProfile } from '../../../../governance/core/document-driven-governance/profile.js';
import {
  diskRepoSource,
  resolveCrDocumentProfile,
} from '../../../../governance/core/document-driven-governance/resolve.js';
import { getDecisionMemory } from '../../../../governance/core/ports/DecisionMemory.port.js';
import { crDocumentsProfileRel } from '../../deliverables/index.js';
import { stepOutputContract } from '../../doer-reviewer/contract.js';
import { writeStepOutput } from '../../doer-reviewer/delivery.js';
import {
  ADOPTED_ASSUMPTIONS_KEY,
  adoptRequesterQuestions,
} from '../../domain/adopted-assumptions.js';
import { ASSURANCE_LEVEL_KEY, ASSURANCE_PINNED_KEY } from '../../domain/assurance-level.js';
import {
  crFunctionalAreasOf,
  currentFunctionalAreaList,
} from '../../domain/functional-area-list.js';
import { getAssurancePinResolver } from '../../ports/AssurancePinResolver.port.js';
import type {
  ContractScenario,
  GateContextInput,
  RenderContext,
  StructuredContract,
  StructuredOutput,
} from '../../structured-contract/index.js';
import {
  intakeRequirementIds,
  priorPayload,
  READ_ONLY_DISALLOWED_TOOLS,
  toolWireName,
} from '../../structured-contract/index.js';
import { triageFloorsOf } from './floors.js';
import type { DesignTriageGateContext } from './gate.js';
import { designTriageGateFindings, designTriageGateReason } from './gate.js';
import { nullDesignTriagePayload } from './null-payload.js';
import { renderDesignTriageDocs } from './renderers.js';
import { deriveAssuranceLevel, deriveRouting } from './routing.js';
import type { SubmitDesignTriageInput } from './schema.js';
import {
  advertisedDesignTriageSchema,
  filledRigor,
  normaliseDesignTriage,
} from './server-filled.js';
import {
  buildDesignTriageTools,
  DESIGN_TRIAGE_CONTRACT_ID,
  DESIGN_TRIAGE_SERVER,
  SUBMIT_DESIGN_TRIAGE,
} from './tools.js';

const SUBMIT_WIRE = toolWireName(DESIGN_TRIAGE_SERVER, SUBMIT_DESIGN_TRIAGE);

// Its step output, as its declaration types it (plan-review-on-the-shared-doer-reviewer-base 2.6):
// no level's doer or reviewer, so the flat shape, every hoisted field declared once in
// `@rogo/api-schemas`.
const STEP_OUTPUT = stepOutputContract({
  contractId: DESIGN_TRIAGE_CONTRACT_ID,
  payloadSchema: submitDesignTriageSchema,
});

export const designTriageContract: StructuredContract<
  SubmitDesignTriageInput,
  DesignTriageGateContext
> = {
  id: DESIGN_TRIAGE_CONTRACT_ID,
  activityType: 'design_triage',
  serverName: DESIGN_TRIAGE_SERVER,
  submitTool: SUBMIT_DESIGN_TRIAGE,
  schema: submitDesignTriageSchema,
  // `rigor` is Rogo's to fill — the classified areas' compiled classes, read
  // from the gate context — so the model is not asked for it
  // (pipeline-efficiency #9a, `server-filled.ts`).
  advertisedSchema: advertisedDesignTriageSchema,
  normalise: normaliseDesignTriage,
  buildTools: buildDesignTriageTools,
  buildGateContext,
  gate: designTriageGateReason,
  gateFindings: designTriageGateFindings,
  render: renderDocs,
  scenarios: ['minimal', 'full'],
  // `rigor` as a real submit gets it from `normalise` (the Null host does not normalise): the canned
  // readings are empty, which G4 accepted only while the Null intake classified nothing but
  // `unmapped`. Since 15 it names the map's top-level functional area on a mapped repository
  // (`sample-app` on `sample-repo`), whose reading G4 demands.
  nullPayload: (scenario: ContractScenario, ctx: DesignTriageGateContext) => ({
    ...nullDesignTriagePayload(scenario),
    rigor: filledRigor(ctx),
  }),
  toOutput,
  // Read-only: triage judges the code, it never changes it. The documents are
  // rendered from the payload by code, so the model has no reason to write.
  allowedTools: [SUBMIT_WIRE, 'Read', 'Grep', 'Glob'],
  disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
  // Run tools this step mounts (model-step-tools 1.1): its dry run (3.1); the code it reads (4.1);
  // its floors and its areas' files, asked for instead of read off the YAML and the prompt (9.5).
  stepTools: [
    'check_submission',
    'read_file',
    'cr_record',
    'document',
    'obligations',
    'code_map',
    'decisions',
    'triage_floors',
    'area_files',
  ],
  // `triage_floors` reads the gate's own floors off its context (9.5).
  stepFacts: (ctx) => ({
    triageFloors: (draft) => triageFloorsOf(ctx, draft),
  }),
};

async function buildGateContext(input: GateContextInput): Promise<DesignTriageGateContext> {
  // Both intake facts come through the shared readers — they are the one
  // place that knows which key request_intake stores its payload under.
  const assessment = priorPayload<{ areas: { area: string; role: 'primary' | 'touched' }[] }>(
    input.priorOutputs,
    'request_intake',
  );
  // The CR's functional area list when it has one (15-functional-domain-gates): its existing
  // entries are what the rigor floor reads — a new one has no folder and no floor yet.
  const list = await currentFunctionalAreaList(input.changeRequestId);
  const assessmentAreas =
    list === null
      ? (assessment.areas ?? [])
      : list.entries
          .filter((entry) => entry.status !== 'new')
          .map((entry) => ({ area: entry.functionalAreaId, role: entry.role }));
  return {
    areaIndex: await compileAreaIndex(input.worktreePath),
    // The operator's level pin for this CR, resolved CR → repository →
    // none, with the same most-specific-wins precedence as `activity_agents`.
    assuranceLevelPin: await getAssurancePinResolver().resolve(input.changeRequestId),
    assessmentAreas,
    requirementIds: intakeRequirementIds(input.priorOutputs),
    acceptedDecisionIds: await getDecisionMemory().allIds(input),
    knownAnalysisKinds: [...ANALYSIS_KINDS],
    // Resolved FRESH — design triage writes `documents-profile.json`, so it
    // must never pin to a stale one (doc-catalog Phase 3).
    documentProfile: await resolveCrDocumentProfile({
      source: await diskRepoSource(input.worktreePath),
      worktreePath: input.worktreePath,
      mode: 'resolve',
      areas: crFunctionalAreasOf(list, input.priorOutputs),
    }),
  };
}

function renderDocs(
  payload: SubmitDesignTriageInput,
  ctx: RenderContext,
  gateCtx: DesignTriageGateContext,
): AgentArtifact[] {
  return [
    ...renderDesignTriageDocs({
      crNumber: ctx.crNumber,
      crSlug: ctx.crSlug,
      crTitle: ctx.crTitle,
      payload,
      routing: deriveRouting(payload),
      today: ctx.today,
    }),
    // The CR-wide document profile, committed on the deliverable path so a
    // missing write fails loudly (doc-catalog Phase 3). Computed in code at
    // gate-context time — the model never authors it.
    {
      relativePath: crDocumentsProfileRel(ctx.crNumber, ctx.crSlug),
      content: renderDocumentsProfile(gateCtx.documentProfile),
      artifactType: 'documents_profile',
    },
  ];
}

function toOutput(
  payload: SubmitDesignTriageInput,
  gateCtx: DesignTriageGateContext,
): StructuredOutput {
  const routing = deriveRouting(payload);
  // req §31 — a one-way door escalates the REVIEW, and the workflow reads it
  // off the top level (`oneWayDoorSeen`, shared-steps). The solution design
  // hoists exactly this from exactly this field; the triage collected it one
  // step earlier and dropped it on the floor, so a door the triage already
  // knew about only counted once the design restated it. Same derivation,
  // same key, one step sooner.
  const oneWayDoor = payload.decisions.some((decision) => decision.reversibility === 'one_way');
  // The operator's pin wins outright when there is one — an override anything
  // could raise is not an override. Otherwise the rule decides, and every
  // gate downstream may only raise it (`resolveAssurance`).
  const pinned = gateCtx.assuranceLevelPin !== null;
  const assuranceLevel =
    gateCtx.assuranceLevelPin ?? deriveAssuranceLevel(payload, gateCtx.areaIndex);
  return writeStepOutput(STEP_OUTPUT, {
    shape: 'structured',
    summary: `Design triage: ${routing.depth} design (${payload.verdict.confidence} confidence), L${String(assuranceLevel)}${oneWayDoor ? ', one-way door' : ''}`,
    contractId: DESIGN_TRIAGE_CONTRACT_ID,
    payload,
    documents: [],
    // Hoisted to the TOP LEVEL: `runBranch` matches `out[whenField]` and
    // nothing else, so these can never live under a sub-object. The gates
    // read `assuranceLevel` the same way, out of plain JSON.
    ...routing,
    oneWayDoor,
    [ASSURANCE_LEVEL_KEY]: assuranceLevel,
    [ASSURANCE_PINNED_KEY]: pinned,
    // Rogo's answer to every non-blocking requester question: the assumption
    // the triage stated with it, adopted once, here (pipeline-efficiency #13).
    // The design lists them, the reviewers see them as answered, and the final
    // review and the pull request list them for the requester.
    [ADOPTED_ASSUMPTIONS_KEY]: adoptRequesterQuestions(payload.questions.forRequester),
  });
}
