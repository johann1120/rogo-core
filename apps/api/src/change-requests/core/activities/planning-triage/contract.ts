// The `planning_triage@1` structured contract — what this activity registers
// into the shared mechanism (design-stage machinery §1.3 is authoritative for
// the type; this file only fills it in).
//
// `buildGateContext` is where every read happens: the intake's requirement
// ids, the design's derived requirements and risk register, the review's
// planning conditions, and the one fact planning triage is TOLD rather than
// allowed to infer — whether a design ran at all (req §12). Doing it once, up
// front, is what lets the gate itself stay pure and synchronous.
//
// Nothing here is hoisted for the workflow to branch on: planning triage
// produces no routing verdict. What it does add to the output is the
// uncovered-requirement set, computed by CODE from the same gate context the
// gate saw — plan review's coverage check reads it (req §13).

import { submitPlanningTriageSchema } from '@rogo/api-schemas';

import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { stepOutputContract } from '../../doer-reviewer/contract.js';
import { writeStepOutput } from '../../doer-reviewer/delivery.js';
import type {
  ContractScenario,
  GateContextInput,
  RenderContext,
  StructuredContract,
  StructuredOutput,
} from '../../structured-contract/index.js';
import {
  designDerivedIds,
  designRiskIds,
  intakeRequirementIds,
  READ_ONLY_DISALLOWED_TOOLS,
  reviewConditions,
  toolWireName,
} from '../../structured-contract/index.js';
import type { PlanningTriageGateContext } from './gate.js';
import { planningTriageGateFindings, planningTriageGateReason } from './gate.js';
import { nullPlanningTriagePayload } from './null-payload.js';
import { renderPlanningTriageDocs } from './renderers.js';
import type { SubmitPlanningTriageInput } from './schema.js';
import { advertisedPlanningTriageSchema, normalisePlanningTriage } from './server-filled.js';
import {
  buildPlanningTriageTools,
  PLANNING_TRIAGE_CONTRACT_ID,
  PLANNING_TRIAGE_SERVER,
  SUBMIT_PLANNING_TRIAGE,
} from './tools.js';

const SUBMIT_WIRE = toolWireName(PLANNING_TRIAGE_SERVER, SUBMIT_PLANNING_TRIAGE);

// Its step output, as its declaration types it (plan-review-on-the-shared-doer-reviewer-base 2.6):
// no level's doer or reviewer, so the flat shape, every hoisted field declared once in
// `@rogo/api-schemas`.
const STEP_OUTPUT = stepOutputContract({
  contractId: PLANNING_TRIAGE_CONTRACT_ID,
  payloadSchema: submitPlanningTriageSchema,
});

export const planningTriageContract: StructuredContract<
  SubmitPlanningTriageInput,
  PlanningTriageGateContext
> = {
  id: PLANNING_TRIAGE_CONTRACT_ID,
  activityType: 'planning_triage',
  serverName: PLANNING_TRIAGE_SERVER,
  submitTool: SUBMIT_PLANNING_TRIAGE,
  schema: submitPlanningTriageSchema,
  // `designWasSkipped` (told by the workflow) and `thinnestSlice.phaseId`
  // (the first phase's id) are Rogo's to fill, so the model is not asked for
  // them (pipeline-efficiency #9b, `server-filled.ts`).
  advertisedSchema: advertisedPlanningTriageSchema,
  normalise: normalisePlanningTriage,
  buildTools: buildPlanningTriageTools,
  buildGateContext,
  gate: planningTriageGateReason,
  gateFindings: planningTriageGateFindings,
  render: renderDocs,
  scenarios: ['minimal', 'full'],
  nullPayload: (scenario: ContractScenario, ctx) => nullPlanningTriagePayload(scenario, ctx),
  toOutput,
  // Read-only: planning slices what the design and the requirements already
  // say. The document is rendered from the payload by code, so the model has
  // no reason to write.
  allowedTools: [SUBMIT_WIRE, 'Read', 'Grep', 'Glob'],
  disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
  // Run tools this step mounts (model-step-tools 1.1): its dry run (3.1).
  stepTools: ['check_submission', 'cr_record', 'document', 'obligations'],
};

// The seam is async because assembly generally reads ports; planning
// triage's facts all arrive on the input, so nothing is awaited here — but
// the function stays async so a wiring failure surfaces as a rejection
// rather than a synchronous throw out of a Promise-returning call.
// eslint-disable-next-line @typescript-eslint/require-await -- see above
async function buildGateContext(input: GateContextInput): Promise<PlanningTriageGateContext> {
  const designWasSkipped = readDesignWasSkipped(input.stepParameters);
  return {
    requirementIds: [
      ...intakeRequirementIds(input.priorOutputs),
      ...(designWasSkipped ? [] : designDerivedIds(input.priorOutputs)),
    ],
    designWasSkipped,
    riskIds: designWasSkipped ? [] : designRiskIds(input.priorOutputs),
    planningConditions: reviewConditions(input.priorOutputs, 'design_review_l1', 'planning'),
  };
}

// Told, never sniffed (req §12): the seeded planning step carries the flag
// and the executor threads it. An unset one is a wiring bug, and guessing
// would let gate P4 bless whatever the model claimed — so it fails loud.
function readDesignWasSkipped(stepParameters: Readonly<Record<string, unknown>>): boolean {
  const told = stepParameters['designWasSkipped'];
  if (typeof told !== 'boolean') {
    throw new TypeError(
      'planning_triage requires stepParameters.designWasSkipped (boolean) — the workflow tells ' +
        `planning whether a design ran; it is never inferred. Got: ${JSON.stringify(told)}`,
    );
  }
  return told;
}

function renderDocs(
  payload: SubmitPlanningTriageInput,
  ctx: RenderContext,
  gateCtx: PlanningTriageGateContext,
): AgentArtifact[] {
  return renderPlanningTriageDocs({
    crNumber: ctx.crNumber,
    crSlug: ctx.crSlug,
    crTitle: ctx.crTitle,
    payload,
    // The requirement universe lives upstream, not in the payload — which is
    // exactly why the renderer is handed this activity's gate context.
    uncoveredRequirementIds: uncovered(payload, gateCtx),
  });
}

function toOutput(
  payload: SubmitPlanningTriageInput,
  ctx: PlanningTriageGateContext,
): StructuredOutput {
  const uncoveredRequirementIds = uncovered(payload, ctx);
  const coverage =
    uncoveredRequirementIds.length === 0
      ? 'all requirements covered'
      : `uncovered: ${uncoveredRequirementIds.join(', ')}`;
  return writeStepOutput(STEP_OUTPUT, {
    shape: 'structured',
    summary: `Planning triage: ${String(payload.phases.length)} phase(s), thinnest slice ${payload.thinnestSlice.phaseId} — ${coverage}`,
    contractId: PLANNING_TRIAGE_CONTRACT_ID,
    payload,
    documents: [],
    // Computed by code, never by the model: what plan review's coverage gate
    // reads (req §13). Planning triage hoists no routing field — it produces
    // no verdict the workflow branches on.
    uncoveredRequirementIds,
  });
}

function uncovered(payload: SubmitPlanningTriageInput, ctx: PlanningTriageGateContext): string[] {
  const covered = new Set(payload.phases.flatMap((phase) => phase.satisfies));
  return ctx.requirementIds.filter((id) => !covered.has(id));
}
