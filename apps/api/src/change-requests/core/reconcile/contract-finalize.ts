// The finalize host's entry point: a structured step resolved INTERACTIVELY
// finishes its contract from the COMMITTED payload (`result.json` at the step
// folder, as the reconciler read it — never a draft), through the same
// engine every other host runs: re-validated, rendered, persisted, routing
// hoisted, decisions promoted. Both interactive resolve paths call it right
// before they resolve the ticket, so the structured record is durable BEFORE
// the workflow is signalled.
//
// Best-effort in ONE direction only: a contract that never got a submitted
// payload returns null and the caller keeps the plain human-verdict envelope.
// A payload that fails its own schema or gate is a real defect and says so in
// the log rather than silently producing a half-record.

import { truncate } from '@rogo/api-schemas/primitives';
import type { InteractiveTicketRow } from '../../../agent-execution/core/domain/interactive-ticket.js';
import { documentProfileSchema } from '../../../governance/core/document-driven-governance/profile.js';
import { knownFactsEnginePorts } from '../../../governance/core/known-facts/engine-port.js';
import { getLogger } from '../../../logger.js';
import { getAuditEmitter } from '../../../platform/core/ports/AuditEmitter.port.js';
import { resolvePlanPhaseId } from '../activities/plan-phase-id.js';
import { bareSubmission, crDocsDirRel } from '../deliverables/index.js';
import { completionHandoffReason, completionParkOf } from '../doer-reviewer/completion-routing.js';
import {
  deliveryAmendmentPatch,
  deliverySideOf,
  inDeliveryLayout,
  readDelivery,
} from '../doer-reviewer/delivery.js';
import { isLevelRecord } from '../domain/activity-output.js';
import { completionRunContextFieldsOf } from '../domain/completion-input.js';
import { contextRequirementsSchema } from '../domain/context-requirement-schema.js';
import { activityOwner } from '../domain/run-owner.js';
import { getActivityCatalog } from '../ports/ActivityCatalog.port.js';
import { getArtifactPersister } from '../ports/ArtifactPersister.port.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { findCompletionWorkspaceFactory } from '../ports/CompletionWorkspaceFactory.port.js';
import { findCrStore } from '../ports/CrStore.port.js';
import { getPhaseService } from '../ports/PhaseService.port.js';
import { getPlanFileStore } from '../ports/PlanFileStore.port.js';
import { getStepCommentService } from '../ports/StepCommentService.port.js';
import { pinDeliveredTree } from '../review-protocol/delivered-tree.js';
import {
  collectPriorOutputForRun,
  functionalAreaListPorts,
  priorOutputsOfRun,
  reviewProtocolPorts,
  runFactsOf,
} from '../review-protocol/engine-ports.js';
import { DELIVERED_TREE_KEY } from '../review-protocol/revise-base.js';
import { runToolsPorts } from '../run-tools/registry.js';
import { runReadsPorts } from '../scope/run-reads.js';
import { completeAcceptedSubmission } from '../structured-contract/completion/revalidate-submission.js';
import type { StructuredOutput } from '../structured-contract/index.js';
import {
  contractForRun,
  createEngine,
  createFinalizeHost,
  getStructuredContract,
} from '../structured-contract/index.js';

export class ContractRejectedError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'ContractRejectedError';
  }
}

// The ticket carries the step folder key the executor chose when it opened
// the step (core/deliverables/layout.ts). A row without one predates
// git-derived done-ness and cannot be finalized into a step folder.
function stepKeyFor(ticket: InteractiveTicketRow): string {
  if (ticket.stepKey === null) {
    throw new Error(`ticket ${ticket.id} has no stepKey — cannot locate its step folder`);
  }
  return ticket.stepKey;
}

export async function finalizeContractOutput(
  ticket: InteractiveTicketRow,
  committed: unknown,
): Promise<StructuredOutput | null> {
  // The committed file is the bare submission; one that holds the delivery is finished from the
  // payload it carries (`deliverables/submission-file.ts`) — never from the record around it.
  const payload = bareSubmission(committed);
  const log = getLogger();
  const activity = await getActivityCatalog().findByType(ticket.activityType);
  const contractId = activity?.structuredContract ?? null;
  if (contractId === null) return null;
  // No committed payload → no deliverable to finish; the caller keeps the
  // plain human-verdict envelope.
  if (payload === null || payload === undefined) return null;

  // The contract as this run takes it (`contractForRun`): on a revise its revise variant (obligation-list-review-and-scoped-revision 3.2) —
  // the committed payload may be a revise envelope; the engine merges it onto the run's base.
  const runFacts = await runFactsOf(ticket.changeRequestId, ticket.activityRecordId);
  const contract = await contractForRun(
    contractId,
    ticket.changeRequestId,
    // No frozen caps: a committed payload is read with the stored schema, at the fixed ceiling
    // (decision 5) — the caps change only what a run is shown and how its submit tool parses.
    () => Promise.resolve(null),
    runFacts,
  );

  const cr = await getChangeRequestService().findById(ticket.changeRequestId);
  if (cr === null) return null;
  const savedRecord = await findCrStore()?.attempts.get(ticket.activityRecordId);
  const savedProfile = savedRecord?.documentsDelivered?.['roundProfile'];
  const documents = savedProfile == null ? null : documentProfileSchema.parse(savedProfile);

  // A level doer's prior output by the id the run persisted (its upstream, plan-review-on-the-
  // shared-doer-reviewer-base 3.2), the rest by recency — as the headless and hosted runs read it.
  const priorOutputs = await priorOutputsOfRun(ticket.changeRequestId, ticket.activityRecordId, {});
  for (const req of contextRequirementsSchema.parse(activity?.contextRequirements ?? [])) {
    if (req.kind !== 'prior_output') continue;
    await collectPriorOutputForRun(
      priorOutputs,
      req,
      ticket.activityType,
      ticket.changeRequestId,
      runFacts.upstreamReads,
    );
  }
  const persister = getArtifactPersister();
  // The workflow's facts come off the record, never from an empty object: a
  // contract that routes on `cycle` / `designWasSkipped` would otherwise
  // render against the wrong answer — or refuse outright.
  const stepParameters = await persister.readStepParameters(ticket.activityRecordId);

  const engine = createEngine({
    persister,
    comments: getStepCommentService(),
    audit: getAuditEmitter(),
    ...reviewProtocolPorts(),
    ...functionalAreaListPorts(),
    ...knownFactsEnginePorts(),
    ...runToolsPorts(),
    ...runReadsPorts(),
  });
  const outcome = await engine.runActivity(
    { contract, activityRole: activity?.role ?? 'reviewer' },
    createFinalizeHost(payload, (input, accepted) =>
      completeAcceptedSubmission(
        input,
        accepted,
        findCompletionWorkspaceFactory()?.forRun({
          repositoryId: ticket.repositoryId,
          changeRequestId: ticket.changeRequestId,
          activityRecordId: ticket.activityRecordId,
          worktreePath: ticket.worktreePath,
          crDocsDir: `${ticket.worktreePath}/${crDocsDirRel(ticket.crNumber, ticket.crSlug)}`,
        }),
        {
          fresh: true,
          persistValidation: (recordId, patch) => persister.mergeOutputData(recordId, patch),
        },
      ),
    ),
    {
      owner: activityOwner(ticket.activityRecordId, ticket.changeRequestId),
      ...(runFacts.designCorrection === undefined
        ? {}
        : { designCorrection: runFacts.designCorrection }),
      ...(runFacts.reviewedDeliveries === undefined
        ? {}
        : { reviewedDeliveries: runFacts.reviewedDeliveries }),
      ...(runFacts.upstream === undefined ? {} : { upstream: runFacts.upstream }),
      ...(runFacts.reviewed === undefined ? {} : { reviewed: runFacts.reviewed }),
      ...completionRunContextFieldsOf(runFacts),
      activityRecordId: ticket.activityRecordId,
      repositoryId: ticket.repositoryId,
      changeRequestId: ticket.changeRequestId,
      phaseId: ticket.phaseId,
      // D5 checks the committed payload against the same phase as a headless
      // submission; a person's own editor does not bypass the final-step gate.
      planPhaseId: await resolvePlanPhaseId(
        {
          phaseId: ticket.phaseId,
          worktreePath: ticket.worktreePath,
          crDocsDir: `${ticket.worktreePath}/${crDocsDirRel(ticket.crNumber, ticket.crSlug)}`,
        },
        {
          readPhase: (id) => getPhaseService().findById(id),
          readLegacyPlan: (worktree, docs) =>
            getPlanFileStore().read(worktree, docs, ticket.changeRequestId),
          onError: (error) => {
            log.warn(
              { changeRequestId: ticket.changeRequestId, phaseId: ticket.phaseId, error },
              'contract_run.plan_phase_id.unresolved',
            );
          },
        },
        runFacts,
      ),
      activityType: ticket.activityType,
      crNumber: ticket.crNumber,
      crSlug: ticket.crSlug,
      crTitle: cr.title,
      worktreePath: ticket.worktreePath,
      crDocsDir: `${ticket.worktreePath}/${crDocsDirRel(ticket.crNumber, ticket.crSlug)}`,
      stepKey: stepKeyFor(ticket),
      priorOutputs,
      stepParameters,
      documents,
      today: new Date().toISOString().slice(0, 10),
      // A person committed this verdict; the reconciler projects their
      // comments in their name.
      agentId: null,
      // …and it is theirs to make: the obligation ledger's verdict and blocking-finding rules
      // hold an agent's submission only (design-review-convergence 7.5).
      submittedBy: 'person',
    },
  );
  if (!outcome.delivered) {
    // The contract's refusal, not a caught error.
    const refusal = outcome.message;
    log.warn(
      {
        ticketId: ticket.id,
        activityType: ticket.activityType,
        contractId,
        reason: refusal,
      },
      'contract_finalize.payload_rejected',
    );
    // The committed payload exists but fails its contract — its schema or
    // its gate. That is the reconciler's `invalid` deliverable, exactly as a
    // hand-written result.json that fails the spec: the ticket stays pending
    // with the reason on the record, and the person delivers again. A verdict on a delivery other
    // than the one under review (`stale_review`, plan-review-on-the-shared-doer-reviewer-base 4.3)
    // is refused the same way: never the plain human-verdict envelope, which would carry it past
    // the gate — the person judges the delivery under review and delivers again.
    if (outcome.reason === 'invalid' || outcome.reason === 'stale_review')
      throw new ContractRejectedError(outcome.message);
    return null;
  }
  await stampDeliveredTree(ticket, contractId, outcome.output);
  log.info(
    {
      ticketId: ticket.id,
      activityType: ticket.activityType,
      contractId,
      documents: documentsOf(outcome.output).length,
    },
    'contract_finalize.persisted',
  );
  return outcome.output;
}

// What a worktree-writing doer delivered, as a tree (`deliveredTree`,
// obligation-list-review-and-scoped-revision 3.5): the base a revise of this delivery is diffed
// against, pinned so no `gc` prunes it while the CR lives. The headless executor stamps it before
// it closes the record (`withDeliveredTree`); a person's or a `user_session` `result.json`, and a
// hosted session's submit (which commits one and reconciles it), reach the record here instead —
// so the stamp is taken here, from the CR worktree the reconciler just read the delivery off, and
// merged beside the persisted output. Kept off the returned output: everything on it is hoisted
// as routing. Taken with the delivery-only exclusion set and marked with it (`treeExclusion`,
// plan-review-on-the-shared-doer-reviewer-base 4.3), as the executor's. A snapshot that fails is
// logged and left off — the scope rule then reads the self-reported files only, as before.
async function stampDeliveredTree(
  ticket: InteractiveTicketRow,
  contractId: string,
  output: StructuredOutput,
): Promise<void> {
  // The registered contract, as the executor reads it: a run's variant is built from it.
  if (getStructuredContract(contractId).writesWorktree !== true) return;
  try {
    const pinned = await pinDeliveredTree(
      {
        changeRequestId: ticket.changeRequestId,
        worktreePath: ticket.worktreePath,
        crDocsDir: `${ticket.worktreePath}/${crDocsDirRel(ticket.crNumber, ticket.crSlug)}`,
        repositoryId: ticket.repositoryId,
      },
      ticket.activityRecordId,
    );
    // A level's record takes it under `delivered` with its marker, through its writer: the part
    // is merged whole, as the engine just persisted it, with the tree beside its documents.
    await getArtifactPersister().mergeOutputData(
      ticket.activityRecordId,
      inDeliveryLayout(output)
        ? deliveryAmendmentPatch(output, { delivered: pinned })
        : { [DELIVERED_TREE_KEY]: pinned.deliveredTree },
    );
  } catch (error) {
    getLogger().warn(
      {
        ticketId: ticket.id,
        activityRecordId: ticket.activityRecordId,
        err: error,
      },
      'contract_finalize.delivered_tree.failed',
    );
  }
}

// The documents a delivery wrote: a level record's under `delivered`, a step output's at the top.
function documentsOf(output: StructuredOutput): readonly string[] {
  if (isLevelRecord(output)) return readDelivery(output).delivered.documents;
  return output.documents;
}

// The routing fields a contract hoists — everything on its record that is not persistence trivia.
// These ride the `submitHumanVerdict` signal so `runBranch` can match on them: the workflow's step
// result for a human step is built from the signal payload and nothing else, so a routing field
// that stays on the database record is invisible to the interpreter.
//
// A level's record (the delivery layout, plan-review-on-the-shared-doer-reviewer-base 2.6) rides
// with its parts as they are — `forWorkflow` nested, which `projectStepOutput` reads — less what
// it delivered (`delivered`: the documents, a designer's rendered sections) and its payload. A
// reviewer's payload rides under `structuredVerdict` on the signal, and only there: transport, so
// the workflow's `hasMustFix` and `personFailedEntries` read a hosted verdict as they always did.
const PERSISTENCE_KEYS = new Set([
  'shape',
  'summary',
  'contractId',
  'payload',
  'documents',
  'completion',
]);
const DELIVERY_PERSISTENCE_KEYS = new Set([...PERSISTENCE_KEYS, 'delivered']);

export function hoistedRouting(output: StructuredOutput): Record<string, unknown> {
  const handoff = readDelivery(output).completion?.handoff;
  const completion =
    handoff === undefined
      ? {}
      : {
          completionPark: {
            parkOutcome: completionParkOf(handoff),
            reason: truncate(completionHandoffReason(handoff), 2000),
            assessmentDigest: handoff.assessment.inputDigest,
          },
        };
  if (!inDeliveryLayout(output)) {
    return {
      ...Object.fromEntries(Object.entries(output).filter(([key]) => !PERSISTENCE_KEYS.has(key))),
      ...completion,
    };
  }
  const routing = Object.fromEntries(
    Object.entries(output).filter(([key]) => !DELIVERY_PERSISTENCE_KEYS.has(key)),
  );
  return deliverySideOf(output) === 'reviewer'
    ? { ...routing, ...completion, structuredVerdict: output.payload }
    : { ...routing, ...completion };
}
