// `request_intake@1` — the request intake as a structured contract
// (architecture-review Phase 12). Same schema, gate rules, dialogue tools and
// documents the live assessment session has always used; what changes is WHO
// composes them: the engine, once, for every host (the live session, the
// finalizer that reads the submitted draft, the Null agent, the conformance
// suite) instead of the intake carrying its own copy of each.

import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { compileAreaIndex } from '../../../../governance/core/code-map-driven-governance/area-map.js';
import { knownAreaIds } from '../../../../governance/core/code-map-driven-governance/labels.js';
import { stepOutputContract } from '../../doer-reviewer/contract.js';
import { writeStepOutput } from '../../doer-reviewer/delivery.js';
import { numberAcceptanceCriteria } from '../../intake/acceptance-criteria.js';
import type { AssessmentFactSheet } from '../../intake/assessment/facts.js';
import { advertisedAssessmentSchema } from '../../intake/assessment/server-filled.js';
import { AssessmentSessionState } from '../../intake/assessment/state.js';
import { ASK_OWNER_WIRE, RECORD_DECISION_WIRE } from '../../intake/assessment/tools.js';
import type {
  ContractScenario,
  DraftStateView,
  GateContextInput,
  RenderContext,
  StructuredContract,
  StructuredOutput,
} from '../../structured-contract/index.js';
import { READ_ONLY_DISALLOWED_TOOLS, toolWireName } from '../../structured-contract/index.js';
import { snapshotWorktree } from '../../structured-contract/worktree-snapshot.js';
import type { RequestIntakeGateContext } from './gate.js';
import { requestIntakeGateFindings, requestIntakeGateReason } from './gate.js';
import { nullRequestIntakePayload } from './null-payload.js';
import { renderRequestIntakeDocs } from './renderers.js';
import {
  REQUEST_INTAKE_CONTRACT_ID,
  type SubmitAssessmentInput,
  submitAssessmentSchema,
} from './schema.js';
import { buildRequestIntakeTools, REQUEST_INTAKE_SERVER, SUBMIT_REQUEST_INTAKE } from './tools.js';

const SUBMIT_WIRE = toolWireName(REQUEST_INTAKE_SERVER, SUBMIT_REQUEST_INTAKE);

// Its step output, as its declaration types it (plan-review-on-the-shared-doer-reviewer-base 2.6):
// no level's doer or reviewer, so the flat shape, every hoisted field declared once in
// `@rogo/api-schemas`.
const STEP_OUTPUT = stepOutputContract({
  contractId: REQUEST_INTAKE_CONTRACT_ID,
  payloadSchema: submitAssessmentSchema,
});

export const requestIntakeContract: StructuredContract<
  SubmitAssessmentInput,
  RequestIntakeGateContext
> = {
  id: REQUEST_INTAKE_CONTRACT_ID,
  activityType: 'request_intake',
  serverName: REQUEST_INTAKE_SERVER,
  submitTool: SUBMIT_REQUEST_INTAKE,
  schema: submitAssessmentSchema,
  // Acceptance-criterion ids are positional, so the server numbers them
  // (`R3-AC1`, `R3-AC2`, …) and the model is never asked for one
  // (pipeline-efficiency #1d, `server-filled.ts`).
  advertisedSchema: advertisedAssessmentSchema,
  normalise: (raw) => numberAcceptanceCriteria(raw),
  buildTools: buildRequestIntakeTools,
  buildGateContext,
  gate: requestIntakeGateReason,
  gateFindings: requestIntakeGateFindings,
  bindDraft,
  render: renderDocs,
  scenarios: ['minimal', 'full'],
  nullPayload: (scenario: ContractScenario) => nullRequestIntakePayload(scenario),
  toOutput,
  // The safe read set plus the structured channel. Rendering is code, not
  // the model (conformance convention): the write tools are off, as for
  // every contract. `cwd` is the CR's own worktree, which is the real boundary.
  allowedTools: [SUBMIT_WIRE, ASK_OWNER_WIRE, RECORD_DECISION_WIRE, 'Read', 'Grep', 'Glob'],
  disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
  // Run tools this step mounts (model-step-tools 1.1): its dry run (3.1).
  stepTools: ['check_submission', 'cr_record', 'document', 'obligations'],
};

async function buildGateContext(input: GateContextInput): Promise<RequestIntakeGateContext> {
  // The map's tri-state (`knownAreaIds`; _plans/functional-areas/
  // functional-area-hierarchy.md, step 2.2): no ids only when the repository
  // has no map at all; a map that declares nothing, or is broken, knows no id
  // but `unmapped`. Former ids are known (step 2.4).
  const known = knownAreaIds(await compileAreaIndex(input.worktreePath));
  // The draft as the record holds it — a finalize or null host judges the
  // submission against what was asked and decided before it; a live session
  // rebinds this to its in-memory draft through `bindDraft`.
  const persisted = await input.persister.readOutputData(input.activityRecordId);
  const draft = new AssessmentSessionState();
  draft.hydrate(persisted);
  return {
    ...(known !== undefined && { knownAreaIds: known }),
    // The worktree's typed listing, that a currentBehavior citation is looked
    // up in (the citation reader's `lookup`); null when it could not be taken.
    listing: await snapshotWorktree(input.worktreePath),
    factSheet: factSheetOf(persisted),
    draft,
  };
}

// The fact sheet the FACTS stage computed, persisted on the record by the
// intake's persist activity (`factSheet`). A run that recorded none (a
// hermetic conformance run, a headless Null run) renders a facts document
// that says so rather than carrying invented counts — the contract reads the
// record, it does not reach for the CR ports itself.
function factSheetOf(persisted: Record<string, unknown> | null): AssessmentFactSheet | null {
  const raw = persisted?.['factSheet'];
  return raw !== null && typeof raw === 'object' ? (raw as AssessmentFactSheet) : null;
}

// The engine binds the session's LIVE draft right after buildTools: the
// stable-ID, decisions-superset and asked-accounted rules read what this
// very session asked and decided, not a snapshot taken before it started.
function bindDraft(
  gateContext: RequestIntakeGateContext,
  state: DraftStateView<SubmitAssessmentInput>,
): void {
  if (state instanceof AssessmentSessionState) gateContext.draft = state;
}

function renderDocs(
  payload: SubmitAssessmentInput,
  ctx: RenderContext,
  gateCtx: RequestIntakeGateContext,
): AgentArtifact[] {
  return renderRequestIntakeDocs(payload, ctx, gateCtx);
}

// What downstream steps read (the one intake reader in prior-outputs.ts):
// the requirement ids, the areas, the kind, the verdict — hoisted beside the
// payload so a gate never digs into the assessment's shape.
// Exported for the one other writer of this record: a CR that arrives with
// its intake result (`core/pipeline/intake-result-writer.ts`) is recorded in
// exactly the shape this contract leaves.
export function requestIntakeOutput(payload: SubmitAssessmentInput): StructuredOutput {
  return toOutput(payload);
}

function toOutput(payload: SubmitAssessmentInput): StructuredOutput {
  return writeStepOutput(STEP_OUTPUT, {
    shape: 'structured',
    summary: `Request intake: ${payload.verdict.outcome} — ${String(payload.requirements.length)} requirement(s), kind ${payload.request.kind}`,
    contractId: REQUEST_INTAKE_CONTRACT_ID,
    payload,
    documents: [],
    // The assessment under its draft key too: the review surface, the
    // similarity backfill and the intake readers all read `submitted` — the
    // shape a live session persists — and a headless or Null run must look
    // the same to them.
    submitted: payload,
    kind: payload.request.kind,
    verdict: payload.verdict.outcome,
    requirementIds: payload.requirements.map((r) => r.id),
    areas: payload.areas,
    openQuestions: payload.openQuestions.length,
  });
}
