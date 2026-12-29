import { settledEvidence } from '../review-protocol/finding-relevance.js';
// The ONE activity engine (architecture-review Phase 12).
//
// Before this file, "same contract, both hosts" was a promise kept by hand in
// four places: the headless runner (`structured-run.ts`), the interactive
// session (`AgentSessionService.contractExtras`), the finalizer
// (`contract-finalize.ts`) and the Null agent — each assembling the gate
// context, composing the session, validating, rendering and persisting in
// its own order, with its own omissions. The finalizer had no promotion, the
// headless path had no verdict hoisting, the Null agent wrote nothing.
//
// Now there is one code path. A HOST is a capability, not a kind: it knows
// how to OBTAIN a submission (spawn an agent, read an already-submitted draft,
// return a canned payload) and, when an owner can be asked, how to relay a
// question. The engine never inspects which host it holds — every host
// honours the same method, so `runActivity(spec, headless)` ≡
// `runActivity(spec, finalize)` is a claim about one function, checked by the
// conformance suite, not five.
//
// Ports arrive explicitly (`createEngine(ports)`): nothing under
// `structured-contract/` reaches a `get*()` registry getter — enforced by
// dependency-cruiser (`structured-contract-not-to-port-getters`).

import {
  type CompletionDeclaration,
  type CompletionHandoff,
  type CompletionPart,
  type CrViewPlanAmendment,
  type DeliveryIdentityRecord,
  deliveryExtensionOf,
  type Experiment,
  type FailedEntryRecord,
  type ReviewedPart,
  type RunPart,
  renderSavedCompletion,
  savedCompletionOf,
  schemaIssuesOf,
  type UpstreamRef,
} from '@rogo/api-schemas';
import {
  type AuditClaimNotDelivered,
  type AuditDocumentConformance,
  type AuditEventInput,
  type AuditSubject,
  type AuditUpstreamConformance,
  auditClaimNotDeliveredSchema,
  auditDocumentConformanceSchema,
  auditUpstreamConformanceSchema,
} from '@rogo/audit-events';
import { z } from 'zod';
import type { AgentArtifact, AskPersonRun } from '../../../agent-execution/core/domain/agent.js';
import type {
  BudgetContinuationContext,
  BudgetContinuationRef,
  BudgetContinuationSnapshot,
  BudgetContinuationStop,
} from '../../../agent-execution/core/ports/BudgetContinuations.port.js';
import { responseLimitOf } from '../../../agent-execution/core/ports/session-tool-pager.js';
import type {
  SessionToolContext,
  SessionToolDefinition,
  SessionToolResponseLimit,
} from '../../../agent-execution/core/ports/session-tools.js';
import type { IRunTools } from '../../../agent-execution/core/run-tools/RunTools.port.js';
import {
  compileAreaIndex,
  listRepoFiles,
} from '../../../governance/core/code-map-driven-governance/area-map.js';
import { lazyCodeMapRepository } from '../../../governance/core/code-map-driven-governance/code-map-read.js';
import { knownAreaIds } from '../../../governance/core/code-map-driven-governance/labels.js';
import { promoteMapOnApproval } from '../../../governance/core/code-map-driven-governance/on-approval.js';
import { areaFilesOf } from '../../../governance/core/code-map-driven-governance/read-scope.js';
import {
  approvedDesignReview,
  promoteOnApproval,
} from '../../../governance/core/design-decision-driven-governance/on-approval.js';
import type { DocumentProfile } from '../../../governance/core/document-driven-governance/profile.js';
import type { KnownFactsEnginePort } from '../../../governance/core/known-facts/engine-port.js';
import {
  isDocumentEvidenced,
  type Refutation,
} from '../../../governance/core/known-facts/proposal.js';
import { getLogger } from '../../../logger.js';
import { auditPanelOf } from '../../../platform/core/audit/panel.js';
import { systemText } from '../../../platform/core/audit/text.js';
import { defaultHeadlessRunCaps } from '../../../platform/core/domain/settings/headless-limits.js';
import type { IAuditEmitter } from '../../../platform/core/ports/AuditEmitter.port.js';
import type { RunQuestions } from '../../../run-insights/core/ports/RunQuestions.port.js';
import type { KnownFactText } from '../../../shared/core/domain/citation/index.js';
import { failureEvidence } from '../../../shared/core/domain/failure-evidence.js';
import type { RunScope } from '../../../shared/core/ports/run-git.js';
import type { CrPart } from '../deliverables/cr-part-names.js';
import { crDocsDirRel, parsePhaseStepId, parseStepKey } from '../deliverables/layout.js';
import {
  amendDelivery,
  amendStepOutput,
  deliverySideOf,
  inDeliveryLayout,
  type JudgedDelivery,
  readDelivery,
  readDeliveryRunPart,
  readDoerDelivery,
  readReviewerVerdict,
  recordCompletion,
  reviewedPartOf,
  reviewStalenessOf,
  runReferencesAmendment,
  type TreeUnderReview,
} from '../doer-reviewer/delivery.js';
import { isLevelRecord, type StepOutputRecord } from '../domain/activity-output.js';
import type { PanelRunContext } from '../domain/activity-panel.js';
import { toldAssuranceLevel } from '../domain/assurance-level.js';
import { completionRunContextFieldsOf } from '../domain/completion-input.js';
import type { CrAreas } from '../domain/cr-areas.js';
import type { DefinitionSnapshot } from '../domain/definition-snapshot.js';
import { DELIVERY_TREE_EXCLUSION } from '../domain/delivery-only-paths.js';
import type { CorrectionDelivery, DesignCorrectionExecution } from '../domain/design-correction.js';
import {
  crFunctionalAreasOf,
  FUNCTIONAL_AREA_LIST_DOC,
  renderFunctionalAreaList,
  reviseFunctionalAreaList,
} from '../domain/functional-area-list.js';
import {
  phaseScopedKey,
  priorOutputsByUpstream,
  priorOutputTypeOf,
} from '../domain/prior-output.js';
import { type ActivityRunOwner, activityOwner, type FeatureRunOwner } from '../domain/run-owner.js';
import { describeSubmits, NO_SUBMITS, type SubmitEvidence } from '../domain/submit-evidence.js';
import { verificationLimitsOf } from '../domain/verification-policy.js';
import {
  ASK_PERSON_TOOL,
  type AskJudgedFact,
  createPersonAskLatch,
  type PersonAskMode,
  personAskTool,
} from '../human-loop/asks/tool.js';
import type { IActivityRecordRepository } from '../ports/ActivityRecordRepository.port.js';
import type { ArtifactWriteTarget, IArtifactPersister } from '../ports/ArtifactPersister.port.js';
import type { IAskJudge } from '../ports/AskJudge.port.js';
import type { IClaimDisputes } from '../ports/ClaimDisputes.port.js';
import type { DocumentSink } from '../ports/DocumentSink.port.js';
import type { IFunctionalAreaListStore } from '../ports/FunctionalAreaListStore.port.js';
import type { IPersonAskStore } from '../ports/PersonAsks.port.js';
import type { IReviewFollowUps } from '../ports/ReviewFollowUps.port.js';
import type { IStepCommentService } from '../ports/StepCommentService.port.js';
import type { ISubmissionWaivers } from '../ports/SubmissionWaivers.port.js';
import { claimsOf, type ReviewedDelivery } from '../review-protocol/adapter.js';
import { aggregateStalenessOf } from '../review-protocol/aggregate-review.js';
import { acceptedCompletionsForRun } from '../review-protocol/completion-acceptance.js';
import type { DeliveredTreePort } from '../review-protocol/delivered-tree.js';
import { protocolPositionOf } from '../review-protocol/deliveries.js';
import { DesignCorrectionRefusedError } from '../review-protocol/design-correction.js';
import {
  exactDesignReviseBase,
  exactDesignRunReferences,
} from '../review-protocol/exact-design-delivery.js';
import { boundDeliveryOf, findingPartsOf } from '../review-protocol/finding-target.js';
import { followUpsOfFindings } from '../review-protocol/follow-ups.js';
import { type ProtocolRunState, protocolRunState } from '../review-protocol/history.js';
import type { ReviseBase } from '../review-protocol/revise-base.js';
import { reviseForDocuments, reviseOf } from '../review-protocol/revise-base.js';
import { failedListOfRecord, reviseBaseOf } from '../review-protocol/revise-run.js';
import {
  type RunUpstream,
  runUpstreamOf,
  toldUpstream,
} from '../review-protocol/upstream-reads.js';
import type { RogoToolsEnginePort } from '../run-tools/registry.js';
import type { CrRunFacts } from '../run-tools/run-facts.js';
import type { RunReads, RunReadsFactory } from '../scope/run-reads-port.js';
import { workingReadsOf } from '../scope/working-reads.js';
import type { FileEdit } from '../scope/worktree-edits.js';
import { closeRunChecks, openRunChecks } from '../verification/check-runs.js';
import { EXPERIMENTS_KEY, ExperimentLog, experimentsOf } from '../verification/experiment-log.js';
import type { Screens } from '../verification/experiment-workspace.js';
import type { WorkTreeReader } from '../verification/work-tree-port.js';
import { withRunQuestions } from './ask-about-runs.js';
import {
  BUDGET_CONTINUATION_CHECKPOINT_KEY,
  BudgetContinuationStateError,
  budgetContinuationCheckpointSchema,
  parsedBudgetContinuation,
} from './budget-continuation-state.js';
import type { ComposedContractSession, SubmissionEvaluation } from './build-config.js';
import {
  composeContractSession,
  composeFeatureSession,
  evaluateSubmission,
} from './build-config.js';
import { withKnownFactTexts } from './claim-facts.js';
import type { CheckedClaim } from './claim-rule.js';
import { claimDisputeHeld, recordClaimDispute } from './completion/claim-verifier-check.js';
import { readyQuestionsFor, stepQuestionsOpen } from './completion/ready-for-review.js';
import {
  boundStateOf,
  unreportedWorkMessage,
  withWorkBinding,
  workChangedSinceAccepted,
} from './completion/self-review.js';
import type {
  ContractScenario,
  ContractToolsInput,
  DraftStateView,
  DraftWriter,
  FeatureContract,
  FeatureRenderContext,
  FeatureToolsInput,
  GateContextInput,
  RenderContext,
  RunWorkspace,
  StructuredContract,
  StructuredOutput,
} from './contract.js';
import { toolWireName } from './contract.js';
import { runObligationsOf } from './ledger-capable.js';
import { findingHandoffRefusal, outputOf, withUpstreamClaims } from './obligations.js';
import {
  CONSOLIDATOR_RUN_TOOLS,
  type Consolidation,
  cannedDisposition,
  consolidationOf,
  type Disposition,
  dispositionRefusal,
  panelItemsOf,
  parseDisposition,
  withDispositionProperty,
} from './panel/disposition.js';
import { memberArtifacts } from './panel/member-artifacts.js';
import { priorPayload } from './prior-outputs.js';
import { protocolContractLookup } from './protocol-lookup.js';
import { withReadinessBinding } from './readiness.js';
import type { RecheckRun } from './recheck-run.js';
import { withCarriedOfRun, withRecheckStampsOfRun } from './recheck-run.js';
import {
  preparedRecordedCompletion,
  withRecordedCompletionOfRun,
  withRecordedCompletionOutput,
} from './recorded-completion.js';
import { reviewRevisionOf, reviewRevisionRecord } from './review-revision.js';
import type { ReviseMerge } from './revise-merge.js';
import { rogoToolsOf, withRunTools } from './run-tools.js';
import { withSettledUpstreamOfRun } from './settled-upstream-run.js';
import {
  completionCheckIdsOf,
  diagnoseDisposition,
  diagnoseSubmission,
  draftClaimsCheckOf,
  previewSubmission,
} from './submission-diagnostic.js';
import {
  attestationCountsOf,
  obligationJudgedOf,
  readyCheckCompletedOf,
  rejectionFactsOf,
} from './validation-audit.js';
import {
  closeUnfinishedRounds,
  createValidationRecordStore,
  judgedAnswersOf,
  seedReviseValidation,
  VALIDATION_RECORD_KEY,
  type ValidationRecord,
} from './validation-record.js';
import { workspaceFileReader } from './worktree-read.js';

// ── The spec: data ───────────────────────────────────────────────────────────

export interface ActivitySpec<TPayload = unknown, TGateCtx = unknown> {
  reviewAndDo?: true;
  contract: StructuredContract<TPayload, TGateCtx>;
  // From the Activity row. `reviewer` is the one role the engine treats
  // specially: its payload is hoisted to `structuredVerdict` and an approval
  // promotes the design's proposed decisions.
  activityRole: string;
}

// A feature's run of its own contract (chunk 4b). `activityRole` is the
// Activity row's role, as for a CR: a host selects the role's completion
// checks by it. What the engine does for a CR's reviewer — the hoisted
// verdict, the promoted decisions — is a CR's and does not happen here.
export interface FeatureSpec<TPayload = unknown, TGateCtx = unknown> {
  contract: FeatureContract<TPayload, TGateCtx>;
  activityRole: string;
}

export type RunSpec<TPayload = unknown, TGateCtx = unknown> =
  | ActivitySpec<TPayload, TGateCtx>
  | FeatureSpec<TPayload, TGateCtx>;

// What every host runs against for a change request's activity — the CR
// facts and the record, nothing about who is asking. The executor builds it
// from its `AgentContext`, the finalizer from the ticket row, the conformance
// suite by hand.
export interface CrRunContext
  extends Omit<
    import('../domain/completion-input.js').CompletionExecutionFacts,
    'completionGeneration'
  > {
  generation?: number;
  completionPolicy?: CompletionDeclaration;
  // The limits the run's repository-check tools hold each command to, from its frozen settings
  // (`ContractToolsInput.verificationLimits`). Absent: the settings' defaults.
  verificationLimits?: import('../domain/verification-limits.js').VerificationLimits;
  // The ceiling one tool result is held to on the run's harness (`HarnessCapabilities.
  // toolResultChars`, model-step-tools 1.2), told by the agent that runs it. Absent: the default.
  toolResponseLimit?: SessionToolResponseLimit;
  designCorrection?: DesignCorrectionExecution;
  reviewedDeliveries?: CorrectionDelivery[];
  // The run's upstream and, for a reviewer, its producer, by id (plan-review-on-the-shared-doer-
  // reviewer-base 3.2): read by id into `priorOutputs` before the gate context is built, and the
  // ancestors recorded on the delivery (a doer's `upstream`, a reviewer's `reviewed.upstream`).
  upstream?: UpstreamRef[];
  reviewed?: UpstreamRef;
  // The run's upstream as the engine read it (`upstream-reads.ts`): set by the engine before the
  // gate context is built, from what the run was told; never by a host.
  upstreamRead?: RunUpstream;
  // Whose run this is (`core/domain/run-owner.ts`). Absent means the activity
  // run its ids name: the three builders set it, a context built by hand (a
  // spec) need not. The engine reads the ids below either way.
  owner?: ActivityRunOwner;
  activityRecordId: string;
  changeRequestId: string;
  // The implementation_phase row this run belongs to, and the id that phase
  // carries in `plan.yaml`. Both null at CR level. The host resolves the
  // second (row `phaseNumber` → `plan.phases[phaseNumber - 1].id`), because
  // reading the file is I/O and a tool handler is handed facts, not a reader.
  phaseId: string | null;
  planPhaseId: string | null;
  activityType: string;
  crNumber: number;
  crSlug: string;
  crTitle: string;
  worktreePath: string;
  crDocsDir: string;
  stepKey: string;
  priorOutputs: Readonly<Record<string, Record<string, unknown>>>;
  stepParameters: Readonly<Record<string, unknown>>;
  documents: DocumentProfile | null;
  // ISO date the renderers stamp; supplied, never read from the clock here.
  today: string;
  // Who authored the deliverable: the agent id, or null for code-rendered /
  // human-committed results. It is the artifact writer's attribution and it
  // decides whether a reject comment is the engine's to file — a person's
  // committed verdict is projected by the reconciler in their name.
  agentId: string | null;
  // The panel this run belongs to (_plans/review-panels.md 3.4). A
  // consolidator's run is handed its members' deliveries: its submit carries a
  // disposition of their items, judged by the disposition rule after the
  // contract's own gate and persisted as `output.panel`. Absent for a single
  // agent's run, which runs exactly as it always has.
  panel?: PanelRunContext;
  // Who delivered the submission (design-review-convergence 7.5): `person` for a committed
  // verdict a person wrote (`reconcile/contract-finalize.ts`), exempt from the obligation
  // ledger's verdict and blocking-finding rules. Absent: an agent.
  submittedBy?: 'agent' | 'person';
  // The run may ask the person (_plans/mvp-rework/05-asking-the-person.md): the frozen cap, the
  // step key's asks so far, what the person already answered in this step and the judge's
  // deadline. Absent: no `ask_person` (the type is not listed, a panel member's seat, a feature).
  askPerson?: AskPersonRun;
  // The step's session key (`step:<id>`) the ask's chat opens on; absent with no seat.
  sessionKey?: string;
  // Where `ask_judge` is resolved.
  repositoryId?: string;
  // The record whose draft this run picks up when its own has none: the run that asked, for the
  // re-run that carries the person's answers (05). Absent: the run's own record.
  hydrateFrom?: string;
  budgetContinuations?: BudgetContinuationContext;
  loadContinuationHandoff?: (
    sourceRecordId: string,
    ref: BudgetContinuationRef,
  ) => Promise<BudgetContinuationSnapshot>;
}

// The CR's context under the name every caller and spec built it by. It stays
// the CR's alone: a union under this name would stop a spec's
// `Partial<EngineRunContext>` builder from type-checking. Either run is
// `RunContext`.
export type EngineRunContext = CrRunContext;

// What a feature's run runs against (chunk 4b): its owner in place of the CR,
// its workspace in place of the worktree, and its `DocumentSink` in place of
// the activity record and the CR's docs folder.
export interface FeatureRunContext {
  owner: FeatureRunOwner;
  workspace: RunWorkspace;
  // Where the run's draft and documents are kept — the feature's own store.
  documents: DocumentSink;
  stepKey: string;
  activityType: string;
  // As for a CR: the agent id, or null for a code-rendered result.
  agentId: string | null;
  today: string;
  stepParameters: Readonly<Record<string, unknown>>;
  priorOutputs: Readonly<Record<string, Record<string, unknown>>>;
  // As for a CR's run (model-step-tools 1.2).
  toolResponseLimit?: SessionToolResponseLimit;
  // The run facts only its owner knows, for the step tools its contract names (model-step-tools
  // 9.1): a merge resolution's conflicts, its change request's reads and checks. Merged over the
  // facts every feature run has.
  stepFacts?: Partial<CrRunFacts>;
}

export type RunContext = CrRunContext | FeatureRunContext;

function bindReadiness<TPayload, TGateCtx>(
  composed: ComposedContractSession<TPayload>,
  contract: ActivitySpec<TPayload, TGateCtx>['contract'],
  ports: EnginePorts,
  context: CrRunContext,
) {
  const { workTree } = ports;
  return withReadinessBinding(
    composed,
    contract.submitTool,
    workTree === undefined
      ? undefined
      : () => workTree.treeOf(context.worktreePath, context.crDocsDir),
    contract.selfReview === undefined
      ? undefined
      : (binding) =>
          createValidationRecordStore({
            activityRecordId: context.activityRecordId,
            state: composed.state,
            persist: (patch) => ports.persister.mergeOutputData(context.activityRecordId, patch),
          }).update((record) => withWorkBinding(record, binding, new Date().toISOString())),
  );
}

// A change request's run's run tools (model-step-tools Phase 3): the facts each needs, the live
// dry run, preview and claim check among them, bound to the session the submit judges in.
async function withStepTools<TPayload, TGateCtx>(
  composed: ComposedContractSession<TPayload>,
  run: {
    spec: ActivitySpec<TPayload, TGateCtx>;
    context: CrRunContext;
    gateContext: TGateCtx;
    consolidation: Consolidation | undefined;
    definition: DefinitionSnapshot | null | undefined;
    experiments: ExperimentLog | undefined;
    ports: EnginePorts;
    canAskPerson: boolean;
  },
): Promise<ComposedContractSession<TPayload>> {
  const { spec, context, gateContext, consolidation, definition, experiments, ports } = run;
  const { contract } = spec;
  // The ready-for-review turn may be answered alone (model-step-tools 3.4), bound to the accepted
  // payload and the tree it was accepted on.
  const readiness = bindReadiness(composed, contract, ports, context);
  const reads = ports.runReads?.({
    changeRequestId: context.changeRequestId,
    activityRecordId: context.activityRecordId,
    activityType: context.activityType,
    ...(context.upstreamRead !== undefined && { upstream: context.upstreamRead }),
    worktreePath: context.worktreePath,
    crDocsDir: context.crDocsDir,
    writesWorktree: contract.writesWorktree === true,
    verificationLimits: context.verificationLimits ?? verificationLimitsOf(),
    phaseId: context.phaseId,
    planPhaseId: context.planPhaseId,
    ...(experiments !== undefined && {
      experiments: { seat: experimentSeatOf(context), log: experiments },
    }),
    gateContext,
  });
  const screens = await screensFor(contract, reads);
  const repository = lazyCodeMapRepository('repository', () =>
    compileAreaIndex(context.worktreePath),
  );
  const crAreas = () => crAreasOfRun(ports.functionalAreaLists, context);
  const listWorking = workingFiles(context.worktreePath);
  // What the submit judges a candidate with: the live gate context and session state (3.1).
  const judging = {
    contract,
    gateContext,
    judgement: {
      recordId: context.activityRecordId,
      changeRequestId: context.changeRequestId,
      worktreeRoot: context.worktreePath,
      recordedScripts: () => composed.state.validationRecord?.()?.documentChecks ?? [],
      validationRecord: () => composed.state.validationRecord?.(),
    },
    ...(ports.submissionWaivers !== undefined && {
      submissionWaivers: ports.submissionWaivers,
    }),
    completionCheckIds: completionCheckIdsOf(contract),
  };
  // A consolidator with members to merge mounts its panel's tools beside the contract's (9.2),
  // where the engine was handed the run tool table (a spec's bare engine is not).
  const mounted =
    consolidation === undefined || ports.runTools === undefined
      ? contract
      : { ...contract, stepTools: [...(contract.stepTools ?? []), ...CONSOLIDATOR_RUN_TOOLS] };
  // A reviewer whose findings bind to a part answers `parts` on every run (9.3).
  const protocol = contract.reviewProtocol;
  const targetsFindings = protocol?.side === 'reviewer' && protocol.findingTargets === true;
  return withRunTools(readiness.session, mounted, ports.runTools, {
    answerReadiness: readiness.answer,
    // What the step's own tools read off its gate context (the triage's floors, 9.5).
    ...contract.stepFacts?.(gateContext),
    ...(consolidation !== undefined && {
      panelItems: () => panelItemsOf(consolidation),
      checkDisposition: (candidate: Record<string, unknown>) =>
        diagnoseDisposition({ ...judging, candidate, consolidation }),
    }),
    ...(targetsFindings && {
      findingParts: (text?: string) => findingPartsOf(boundDeliveryOf(protocol, gateContext), text),
    }),
    // An area's files, asked for instead of the inline read scope (9.5).
    areaFiles: async (query) =>
      areaFilesOf(await repository.index(), await crAreas(), await listWorking(), query),
    ...crRunFactsOf(context),
    ...rogoToolsOf(ports.rogoTools, crRunFactsOf(context).owner),
    // Its reads of its own work (model-step-tools Phase 4).
    ...(reads !== undefined && {
      git: reads.git,
      ...workingReadsOf(contract, reads, listWorking),
      resolveScope: (scope: RunScope) => reads.resolveScope(scope),
      changes: (scope: RunScope) => reads.changes(scope),
      restoreFile: (path: string) => reads.restoreFile(path),
      editFiles: (edits: readonly FileEdit[]) => reads.editFiles(edits),
      crRecord: (part: CrPart, id?: string) => reads.crPart(part, id),
      specPatterns: () => reads.specPatterns(),
      verificationFacts: () => reads.verificationFacts(),
      doneMeansFacts: () => reads.doneMeansFacts(),
      phaseSteps: () => reads.phaseSteps(),
      // The checks Rogo runs for it on its worktree (Phase 6).
      checks: reads.checks,
      ...(reads.experiments !== undefined && { experiments: reads.experiments }),
      ...(screens !== null && { screens }),
      // Each phase's changes, the seams between them, the requirements' proof (9.4).
      phaseChanges: () => reads.phaseChanges(),
      phaseFileDiff: (phaseId: string, path: string) => reads.phaseFileDiff(phaseId, path),
      seams: () => reads.seams(),
      requirementTrace: () => reads.requirementTrace(),
    }),
    // What it owes, as its gate holds it (5.3).
    obligations: runObligationsOf(contract, gateContext),
    // Its repository's code map and the change request's areas (5.4).
    codeMap: { repositories: [repository], crAreas },
    // The decision store as the change request sees it (5.5).
    ...(reads !== undefined && {
      decisions: { store: reads.decisions, crAreas, areaIndex: repository.index },
    }),
    // The documents it owes and the change request's pinned superset (5.2).
    documents: {
      owed: context.documents,
      pinned: reads === undefined ? () => Promise.resolve(null) : () => reads.pinnedDocuments(),
    },
    // The run's own dry run (model-step-tools 3.1): the live gate context and session state, as
    // its submit judges with them; waivers read, never consumed.
    checkSubmission: (candidate) =>
      diagnoseSubmission({
        ...judging,
        candidate,
        consolidation,
        // The ready-for-review turn this candidate would be asked (3.4), as the host would ask it.
        readyQuestions: (payload, judged) =>
          readyQuestionsFor(contract, {
            activityType: context.activityType,
            submitTool: toolWireName(contract.serverName, contract.submitTool),
            submitted: payload,
            gateContext: judged,
            limits: defaultHeadlessRunCaps(),
            run: {
              canAskPerson: run.canAskPerson,
              stepParameters: context.stepParameters,
              priorOutputs: context.priorOutputs,
              activityRecordId: context.activityRecordId,
              changeRequestId: context.changeRequestId,
              phaseId: context.phaseId,
              stepKey: context.stepKey,
              ...(definition !== undefined && { definition }),
            },
          }),
      }),
    // What its renderer writes for a draft (model-step-tools 3.2), as the submit would render it.
    previewDocument: (candidate) =>
      previewSubmission({
        contract,
        gateContext,
        candidate,
        render: (payload, judged) =>
          contract.render(payload, renderContextOf(context, false, experiments), judged),
        judgement: {
          recordId: context.activityRecordId,
          changeRequestId: context.changeRequestId,
          worktreeRoot: context.worktreePath,
        },
      }),
    // The claims a draft states, checked as the gate checks them (model-step-tools 3.3).
    checkClaims: draftClaimsCheckOf(context.worktreePath, gateContext, context.changeRequestId),
  });
}

async function screensFor(
  contract: Pick<StructuredContract, 'stepTools'>,
  reads: RunReads | undefined,
): Promise<Screens | null> {
  if (reads === undefined || contract.stepTools?.includes('view_screen') !== true) return null;
  return await reads.screens();
}

// What a change request's run tells the run tools its step mounts (model-step-tools 1.1).
function crRunFactsOf(context: CrRunContext): CrRunFacts {
  return {
    owner: context.owner ?? activityOwner(context.activityRecordId, context.changeRequestId),
    activityType: context.activityType,
    changeRequestId: context.changeRequestId,
    activityRecordId: context.activityRecordId,
    worktreePath: context.worktreePath,
    crDocsDir: context.crDocsDir,
    ...(context.phaseId !== null && { phaseId: context.phaseId }),
    ...(context.planPhaseId !== null && { planPhaseId: context.planPhaseId }),
    verificationLimits: context.verificationLimits ?? verificationLimitsOf(),
    responseLimit: context.toolResponseLimit ?? responseLimitOf(null),
  };
}

// A panel member experiments in a workspace of its own seat.
function experimentSeatOf(context: CrRunContext): string {
  return context.panel?.role === 'member'
    ? `member-${context.stepKey.replaceAll(/[^A-Za-z0-9]+/g, '-')}`.slice(0, 120)
    : 'main';
}

// The run's experiments: what its own record kept, else what the asking run or the delivery it
// revises did.
async function experimentLogOf<TPayload, TGateCtx>(
  ports: EnginePorts,
  contract: StructuredContract<TPayload, TGateCtx>,
  context: CrRunContext,
  revise: ReviseBase | undefined,
): Promise<ExperimentLog | undefined> {
  if (contract.stepTools?.includes('write_experiment') !== true) return undefined;
  const earlier: Experiment[] = [];
  for (const recordId of [context.activityRecordId, context.hydrateFrom, revise?.baseRecordId]) {
    if (recordId === undefined) continue;
    earlier.push(...experimentsOf(await ports.persister.readOutputData(recordId)));
    if (earlier.length > 0) break;
  }
  return new ExperimentLog({
    earlier,
    save: (patch) =>
      ports.inspection === true
        ? Promise.resolve()
        : ports.persister.mergeOutputData(context.activityRecordId, patch),
  });
}

function withExperiments(
  output: StructuredOutput,
  experiments: ExperimentLog | undefined,
): StructuredOutput {
  const tried = experiments?.list() ?? [];
  if (tried.length === 0 || !inDeliveryLayout(output)) return output;
  return amendDelivery(output, { extensions: { [EXPERIMENTS_KEY]: tried } });
}

// A run's checks opened with it (model-step-tools 6.2); an inspection opens nothing.
function openChecksOfRun(ports: EnginePorts, runId: string): void {
  if (ports.inspection !== true) openRunChecks(runId);
}

export function isFeatureRun(context: RunContext): context is FeatureRunContext {
  return context.owner?.kind === 'feature';
}

// A contract given the other kind of run: a CR's contract with a feature's
// context, or the reverse. Always a wiring bug — the two are typed apart, so
// only a cast or an untyped caller reaches it — and refused before anything
// runs.
export class RunKindMismatchError extends Error {
  constructor(
    readonly contractId: string,
    readonly contractRuns: 'activity' | 'feature',
    readonly contextRuns: 'activity' | 'feature',
  ) {
    super(
      `Contract "${contractId}" runs as ${runKindWords(contractRuns)} and was given ` +
        `${runKindWords(contextRuns)}.`,
    );
    this.name = 'RunKindMismatchError';
  }
}

function runKindWords(kind: 'activity' | 'feature'): string {
  return kind === 'feature' ? "a feature's run" : "a change request's activity";
}

// ── The host: capabilities ───────────────────────────────────────────────────

// Why a run produced no submission. Named because it travels: the host sets
// it, the engine words it, and `EngineOutcome` carries it out.
// `stepped_in`: a person stepped into the run and it stopped at a boundary
// (04-join-any-session) — no completion check, no judge, no follow-up was asked.
export type NoSubmitReason =
  | 'no_submit'
  | 'max_turns'
  | 'budget'
  | 'rejected_submits'
  | 'gate_defect'
  | 'stepped_in'
  // The run asked the person (05-asking-the-person) and ended its attempt there: the step waits for
  // the answer in the workflow, then resumes the session with it.
  | 'asked'
  // The host stopped the run for making no progress (one-citation-reader-and-shared-helpers 1.4):
  // its accepted payload kept drawing the same finding. That payload is discarded — the one reason
  // given with a submit accepted — and the step fails on it, the doer's failure, as on a ceiling.
  | 'no_progress'
  // A reviewer's verdict on a delivery other than the one under review (plan-review-on-the-shared-
  // doer-reviewer-base 4.3, contract rule 3): the delivery under review is another record, or the
  // tree the reviewer was dispatched on is not its doer's delivered tree. Its accepted payload is
  // not delivered; the gate parks on the reviewer's missing verdict, the message naming both.
  | 'stale_review';

export interface Submission {
  completionHandoff?: CompletionHandoff;
  completionRevalidated?: true;
  // `undefined` when nothing was submitted — the host says why — or when the host discarded what
  // was (`no_progress`).
  payload: unknown;
  // True when the host knows the run fell short of its own bar (a session
  // capped mid-dialogue). Renderers stamp it; nothing hides it.
  degraded: boolean;
  reason?: NoSubmitReason;
  diagnostics?: string;
  // What the run's submits actually did. The engine has no access to the
  // captured turns — they live in the host's run result — so the host that
  // ran the model hands the counts over rather than the engine querying for
  // them. Absent from a host that runs no model (finalize, null).
  submits?: SubmitEvidence;
  // How many times the host told the run, on the same session, what was still
  // missing before it gave up (headless-completion-checks). Absent from a host
  // that runs no model.
  followUps?: number;
  // The run ended on its ask of the person (05): the ask it opened, with `reason: 'asked'`.
  asked?: { askId: string };
  budgetContinuationStop?: BudgetContinuationStop;
}

// `TToolsInput`: what the contract's tools were built from — a CR's
// `ContractToolsInput`, or a feature's `FeatureToolsInput`.
export interface PreparedRun<
  TPayload = unknown,
  TGateCtx = unknown,
  TToolsInput = ContractToolsInput,
> {
  completion?: CompletionPart;
  definition?: DefinitionSnapshot | null;
  runContext?: CrRunContext;
  gateContext: TGateCtx;
  session: ComposedContractSession<TPayload, TToolsInput>;
  // The `## Output schema` block every prompt carries (schema advertising is
  // the engine's, not the prompt author's).
  outputSchema: string;
  // A panel consolidator's run (_plans/review-panels.md 3.5): its members'
  // items, bound once, which the disposition is judged against. Absent for
  // every other run.
  consolidation?: Consolidation;
  // The review protocol's view of the run (design-review-convergence 8.1–8.3): where it sits in
  // its gate and the gate's history before it. Absent for a contract without the capability, and
  // for a feature's run.
  protocol?: ProtocolRunState;
  // A reviewer's: the tree it was dispatched on (plan-review-on-the-shared-doer-reviewer-base 4.3),
  // taken before its gate context and its first turn, when the delivery it reviews delivered a
  // tree marked with the exclusion set. Absent: none taken.
  treeUnderReview?: TreeUnderReview;
  // What the run tries in its experiment workspace.
  experiments?: ExperimentLog | undefined;
}

// A host is handed either run. What it reads — the contract's submit tool and
// completion checks, the session, `activityType` — both have.
export interface ObtainInput<TPayload = unknown, TGateCtx = unknown>
  extends PreparedRun<TPayload, TGateCtx, ContractToolsInput | FeatureToolsInput> {
  spec: RunSpec<TPayload, TGateCtx>;
  context: RunContext;
}

type AwaitOwnerAnswer = NonNullable<SessionToolContext['awaitOwnerAnswer']>;

// Relays an owner question through the live channel the tool was invoked on.
export type OwnerDialogue = (
  ctx: SessionToolContext,
  ...args: Parameters<AwaitOwnerAnswer>
) => ReturnType<AwaitOwnerAnswer>;

export interface AcceptedCompletionInput {
  readonly payload: unknown;
  readonly gateContext: unknown;
}

export type CompletionSubmissionResult = Pick<
  Submission,
  'completionHandoff' | 'completionRevalidated'
>;

export interface ActivityHost {
  // headless spawns an agent; finalize returns the committed payload; null
  // returns the contract's canned payload; interactive reads the live draft.
  obtainSubmission(input: ObtainInput): Promise<Submission>;
  // Recover durable host reporting even when a saved final payload skips another model drive.
  beforeSubmission?(input: ObtainInput): Promise<void>;
  // Revalidate retained incomplete work after the owning recovery; no model drive is required.
  revalidateSubmission?(input: ObtainInput, payload: unknown): Promise<Submission>;
  completeAcceptedSubmission?(
    input: ObtainInput,
    accepted: AcceptedCompletionInput,
  ): Promise<CompletionSubmissionResult>;
  // Present only where an owner can be asked. The engine offers the owner
  // dialogue tool iff this exists — it never asks which host it holds.
  ownerDialogue?: OwnerDialogue;
  // How this host delivers a run's ask of the person (05-asking-the-person): a headless run ends
  // its attempt (`end_attempt`), a hosted session asks in the session (`in_session`). "May ask" is
  // its own capability, never `ownerDialogue` — a headless run's audit still says `headless`.
  // Absent: no `ask_person`.
  personAsk?: PersonAskMode;
}

// The one hosted tool whose availability depends on the host: a question to
// the owner needs someone to answer it. Contracts name their tool with this
// constant; the engine strips it when the host has no owner dialogue.
export const OWNER_DIALOGUE_TOOL = 'ask_owner';

// ── The engine ───────────────────────────────────────────────────────────────

export interface EnginePorts {
  submissionWaivers?: ISubmissionWaivers;
  // Diagnosis prepares the same facts, but cannot mutate a draft, start a run or retire facts.
  inspection?: boolean;
  persister: IArtifactPersister;
  comments: IStepCommentService;
  // audit-pipeline Phase 2 — every validation outcome is a `gate.decided`
  // fact: what the step CLAIMED and what was CHECKED. Explicit, like the
  // other two: the engine reaches no registry.
  audit: IAuditEmitter;
  // A step's questions about earlier runs (run-analysis-service 8.2): absent while
  // `RUN_ASK_TOOL` is off, and then no contract is offered `ask_about_runs`.
  runQuestions?: RunQuestions;
  // The change request's functional area list (15-functional-domain-gates): an accepted submit's
  // list is its next revision. Absent (a unit test's process): nothing is revised.
  functionalAreaLists?: IFunctionalAreaListStore;
  // The review protocol's I/O (design-review-convergence 8.1, 8.5): the change request's
  // activity records the gate's history is read from, and the follow-up list out-of-scope findings
  // are filed on. Absent: the protocol rule judges each submission alone, and nothing is filed.
  reviewProtocol?: ReviewProtocolPorts;
  // A run's asks of the person (05-asking-the-person): where they are kept, and their judge.
  // Absent: no contract is offered `ask_person`.
  personAsks?: PersonAskPorts;
  // The known facts (verified-review-cycle 10): the accepted facts a run's `doc_fact` claims are
  // checked against, the refuted claims a judged submission proposes as facts, and an approved
  // design review's write of `_rogo/facts/`. Absent (a unit test's process): none of it.
  knownFacts?: KnownFactsEnginePort;
  // The run tool table (model-step-tools 1.1): the tools a contract names in `stepTools`, bound per
  // run. Absent (a unit test's process): a contract that names one is refused before its run.
  runTools?: IRunTools<CrRunFacts>;
  rogoTools?: RogoToolsEnginePort;
  // The work's tree (model-step-tools 3.4), what a readiness answer is bound to. Absent: a
  // readiness answer is bound to the accepted payload alone.
  workTree?: WorkTreeReader;
  // A run's reads of its own work (model-step-tools Phase 4): git by refs, its scopes, what it
  // changed, its restore. Absent: the tools that need them are refused on the run.
  runReads?: RunReadsFactory;
}

export interface PersonAskPorts {
  store: IPersonAskStore;
  // Absent: every ask goes through "not checked".
  judge?: IAskJudge;
  // Where an ask on a claim dispute is kept for the review bench (verified-review-cycle 3.4).
  // Absent: it is logged only.
  disputes?: IClaimDisputes;
}

export interface ReviewProtocolPorts {
  history: Pick<IActivityRecordRepository, 'listForChangeRequest'>;
  // Production resolves the CR's verified recorded definition. Pure callers may omit this.
  definitionOf?: (changeRequestId: string) => Promise<DefinitionSnapshot | null>;
  followUps?: IReviewFollowUps;
  // A worktree-writing doer's trees (plan-review-on-the-shared-doer-reviewer-base 4.3): the tree a
  // reviewer is dispatched on, and the delivery-only paths a revise's tree now leaves out. Absent:
  // no tree is taken — a reviewer's tree is `not_checked`, a revise's tree now is taken whole.
  deliveredTrees?: DeliveredTreePort;
  // The change request's person-approved plan amendments (_plans/plan-amend-step.md), laid over
  // the accepted plan its reads carry. Absent: none.
  planAmendmentsOf?: (changeRequestId: string) => Promise<readonly CrViewPlanAmendment[]>;
}

export type EngineOutcome =
  | {
      delivered: true;
      output: StructuredOutput;
      artifacts: AgentArtifact[];
      degraded: boolean;
      completionHandoff?: CompletionHandoff;
    }
  | {
      delivered: false;
      reason: NoSubmitReason;
      message: string;
      diagnostics: string;
      // Set with `reason: 'asked'`: the ask the run opened (05).
      asked?: { askId: string };
      budgetContinuationStop?: BudgetContinuationStop;
    }
  // The payload existed and failed validation — its schema, or the
  // contract's own gate. Named so a caller can say which without parsing.
  | {
      delivered: false;
      reason: 'invalid';
      cause: 'schema' | 'gate';
      message: string;
      diagnostics: string;
    };

// Each method takes one of two pairings: a CR's contract with a CR's
// context, or a feature's contract with a feature's context. Any other
// pairing is refused (`RunKindMismatchError`).
export interface ActivityEngine {
  // Gate context + composed session + hydrated draft: what a live session
  // needs to start, and the first half of `runActivity`.
  prepare<TPayload, TGateCtx>(
    spec: ActivitySpec<TPayload, TGateCtx>,
    host: ActivityHost,
    context: CrRunContext,
  ): Promise<PreparedRun<TPayload, TGateCtx>>;
  prepare<TPayload, TGateCtx>(
    spec: FeatureSpec<TPayload, TGateCtx>,
    host: ActivityHost,
    context: FeatureRunContext,
  ): Promise<PreparedRun<TPayload, TGateCtx, FeatureToolsInput>>;
  runActivity<TPayload, TGateCtx>(
    spec: ActivitySpec<TPayload, TGateCtx>,
    host: ActivityHost,
    context: CrRunContext,
  ): Promise<EngineOutcome>;
  runActivity<TPayload, TGateCtx>(
    spec: FeatureSpec<TPayload, TGateCtx>,
    host: ActivityHost,
    context: FeatureRunContext,
  ): Promise<EngineOutcome>;
}

export function createEngine(ports: EnginePorts): ActivityEngine {
  function prepare<TPayload, TGateCtx>(
    spec: ActivitySpec<TPayload, TGateCtx>,
    host: ActivityHost,
    context: CrRunContext,
  ): Promise<PreparedRun<TPayload, TGateCtx>>;
  function prepare<TPayload, TGateCtx>(
    spec: FeatureSpec<TPayload, TGateCtx>,
    host: ActivityHost,
    context: FeatureRunContext,
  ): Promise<PreparedRun<TPayload, TGateCtx, FeatureToolsInput>>;
  async function prepare<TPayload, TGateCtx>(
    spec: RunSpec<TPayload, TGateCtx>,
    host: ActivityHost,
    context: RunContext,
  ): Promise<PreparedRun<TPayload, TGateCtx> | PreparedRun<TPayload, TGateCtx, FeatureToolsInput>> {
    const run = pairRun(spec, context);
    if (run.kind === 'feature') return await prepareFeature(run.spec, host, run.context);
    return await prepareActivity(run.spec, host, run.context);
  }

  function runActivity<TPayload, TGateCtx>(
    spec: ActivitySpec<TPayload, TGateCtx>,
    host: ActivityHost,
    context: CrRunContext,
  ): Promise<EngineOutcome>;
  function runActivity<TPayload, TGateCtx>(
    spec: FeatureSpec<TPayload, TGateCtx>,
    host: ActivityHost,
    context: FeatureRunContext,
  ): Promise<EngineOutcome>;
  async function runActivity<TPayload, TGateCtx>(
    spec: RunSpec<TPayload, TGateCtx>,
    host: ActivityHost,
    context: RunContext,
  ): Promise<EngineOutcome> {
    const run = pairRun(spec, context);
    if (run.kind === 'feature') return await runFeature(run.spec, host, run.context);
    return await runCrActivity(run.spec, host, run.context);
  }

  // ── A change request's activity ────────────────────────────────────────────

  async function initializeSessionDraft<P, C>(
    contract: StructuredContract<P, C>,
    context: CrRunContext,
    session: ComposedContractSession<P>,
    toolsInput: ContractToolsInput,
    revise: ReviseBase | undefined,
  ): Promise<CompletionPart | undefined> {
    // Crash-proof rule: the draft is rebuilt from what is persisted, never
    // from memory alone — a retried execution resumes where the last died. A re-run carrying the
    // person's answers (05) picks up the asking run's draft while its own record has none.
    const hydratedDraft = await draftOf(ports.persister, context);
    const saved = readDelivery(hydratedDraft);
    if (saved.read.problems.some((problem) => problem.part === 'completion'))
      throw new Error('The saved completion assessment is unreadable');
    const completion = saved.completion ?? undefined;
    if (completion?.handoff !== undefined && saved.contractId !== contract.id)
      throw new Error('Retained completion belongs to a different delivery contract');
    const draft =
      completion?.handoff === undefined
        ? hydratedDraft
        : {
            ...hydratedDraft,
            shape: 'structured_draft',
            contractId: contract.id,
            submitted: saved.payload,
          };
    session.state.hydrate(draft);
    if (ports.inspection !== true && hydratedDraft?.['budgetContinuation'] !== undefined) {
      // Clear the raw-close indirection explicitly: future shallow draft writes must not cause
      // a retry to reload an older checkpoint instead of the current active segment.
      await ports.persister.mergeOutputData(context.activityRecordId, {
        ...hydratedDraft,
        [BUDGET_CONTINUATION_CHECKPOINT_KEY]: null,
      });
    }
    // A revise's validation record starts from its base's judgements (obligation-list-review-and-
    // scoped-revision 3.3), so an answer it carries unchanged keeps its call — only when the draft
    // kept no record of its own: a retry keeps what its run wrote.
    seedReviseValidation(session.state, revise, context.activityRecordId);
    // AFTER hydration, so the contract can tell a new run from a retry.
    if (ports.inspection !== true && revise?.failedList.some((entry) => entry.source === 'plan'))
      await ports.persister.mergeOutputData(
        context.activityRecordId,
        reviseInputOf(contract.id, revise.failedList),
      );
    if (ports.inspection !== true) await contract.onRunStart?.(toolsInput, session.state);
    return completion;
  }

  async function evaluateFinalSubmission<P, C>(
    contract: StructuredContract<P, C> | FeatureContract<P, C>,
    context: RunContext,
    gateContext: C,
    submitted: unknown,
    state: DraftStateView<P>,
    waivers: EnginePorts['submissionWaivers'],
  ) {
    return evaluateSubmission<P, C>(
      { ...contract, schema: contract.storedSchema ?? contract.schema },
      gateContext,
      submitted,
      {
        mode: 'finalize',
        ...(waivers !== undefined && {
          submissionWaivers: waivers,
        }),
        ...(!isFeatureRun(context) && { recordId: context.activityRecordId }),
        ...(isFeatureRun(context)
          ? {}
          : { changeRequestId: context.changeRequestId, worktreeRoot: context.worktreePath }),
        recordedScripts: () => state.validationRecord?.()?.documentChecks ?? [],
        validationRecord: () => state.validationRecord?.(),
      },
    );
  }

  async function prepareActivity<TPayload, TGateCtx>(
    spec: ActivitySpec<TPayload, TGateCtx>,
    host: ActivityHost,
    context: CrRunContext,
  ): Promise<PreparedRun<TPayload, TGateCtx>> {
    const { contract } = spec;
    // The run's checks (model-step-tools 6.2): opened with the run — a run of this record before
    // it (a retry, a stepped-in session) has its checks closed — and closed when it ends. An
    // inspection reads a live run and opens nothing.
    openChecksOfRun(ports, context.activityRecordId);
    // A consolidator's members, read once (review-panels 3.5); undefined for
    // every other run, which composes exactly as it did.
    const knownAreaIds = await readKnownAreaIds(context.worktreePath);
    // The gate's history before this run — read before the gate context, which carries the
    // run's place in it (8.3).
    const definition =
      contract.reviewProtocol === undefined
        ? undefined
        : await protocolDefinitionOf(ports.reviewProtocol, context);
    const history = await gateHistoryOf(ports.reviewProtocol, contract, context, definition);
    context = exactProtocolContext(
      context,
      history,
      definition ?? null,
      contract,
      (await ports.reviewProtocol?.planAmendmentsOf?.(context.changeRequestId)) ?? [],
    );
    const consolidation = consolidationOf(contract, context.panel);
    const protocol = protocolStateOf(contract, context, history, definition);
    // The tree a reviewer is dispatched on (plan-review-on-the-shared-doer-reviewer-base 4.3):
    // taken here, before its gate context is built and before any turn of it writes anything.
    const treeUnderReview = await treeUnderReviewOfRun(
      ports.reviewProtocol?.deliveredTrees,
      contract,
      context,
      protocol,
    );
    // A doer's revise (obligation-list-review-and-scoped-revision 3.2): the gate's last delivery
    // of this doer and the run's failed list — the base its envelope merges onto. Its tree now is
    // taken without the delivery-only paths, as its base's delivered tree was (4.3).
    const previous = reviseForDocuments(
      reviseOfRun(contract, context, protocol, history, definition ?? null),
      context.documents?.entries ?? null,
    );
    const revise = await withTreeExclusion(
      ports.reviewProtocol?.deliveredTrees,
      contract,
      context,
      await preparedReviseOf(contract, context, previous),
    );
    const completionFields = await completionGateFieldsOf(context);
    const rawContext = await contract.buildGateContext({
      treeUnderReview,
      ...completionFields,
      worktreePath: context.worktreePath,
      crDocsDir: context.crDocsDir,
      changeRequestId: context.changeRequestId,
      phaseId: context.phaseId,
      planPhaseId: context.planPhaseId,
      activityRecordId: context.activityRecordId,
      priorOutputs: context.priorOutputs,
      stepParameters: context.stepParameters,
      persister: ports.persister,
      ...(knownAreaIds !== undefined && { knownAreaIds }),
      ...(context.documents !== null && { documentProfile: context.documents }),
      ...(context.submittedBy !== undefined && { submittedBy: context.submittedBy }),
      ...(protocol !== null && { reviewProtocol: protocol.gate }),
      ...(revise !== undefined && { revise }),
      ...upstreamOfGate(context),
    });
    const builtContext = await withRecordedCompletionOfRun(
      contract,
      context,
      rawContext,
      completionFields.acceptedCompletions,
    );
    // A reviewer that re-checks only what failed (obligation-list-review-and-scoped-revision 4.3)
    // carries its earlier confirms in this gate run — only its missing-attestation rule owes less.
    // The claims the change request's earlier deliveries state (verified-review-cycle 1.4): what a
    // `claim:<producer>/<id>` citation resolves against, put on once with the context.
    // The accepted known facts its `doc_fact` claims are checked against (verified-review-cycle
    // 10.2), on the context both judgements read — the submit tool's and the delivery's.
    const gateContext = withKnownFactTexts(
      withUpstreamClaims(
        contract,
        // A reviewer at a later gate reads the upstream gates' verdict record
        // (verified-review-cycle 7.1): what they settled is owed no row and not disputed here.
        await withSettledUpstreamOfRun(
          contract,
          recheckRunOf(context),
          history,
          definition,
          await withCarriedOfRun(contract, recheckRunOf(context), protocol, builtContext),
        ),
        context.priorOutputs,
        protocolContractLookup,
      ),
      await knownFactsOfRun(ports.knownFacts, contract, context, ports.inspection === true),
    );
    const experiments = await experimentLogOf(ports, contract, context, revise);
    const composed = composeContractSession({
      ...(ports.submissionWaivers !== undefined && { submissionWaivers: ports.submissionWaivers }),
      contract,
      // Every ENGINE-layer rejection, as it happens — the one seam both hosts
      // share, so an interactive session's rejections are recorded too.
      onRejection: (rejection, attempt, reason) => {
        recordSubmitRejected(ports.audit, context, contract, {
          layer: 'engine',
          kind: rejection.kind,
          attempt,
          issues: rejection.issues,
          ...rejectionFactsOf(rejection),
          reason,
        });
      },
      worktreePath: context.worktreePath,
      crDocsDir: context.crDocsDir,
      activityRecordId: context.activityRecordId,
      changeRequestId: context.changeRequestId,
      phaseId: context.phaseId,
      planPhaseId: context.planPhaseId,
      priorOutputs: context.priorOutputs,
      gateContext,
      persister: ports.persister,
      ...(knownAreaIds !== undefined && { knownAreaIds }),
      ...(context.verificationLimits !== undefined && {
        verificationLimits: context.verificationLimits,
      }),
      responseLimit: context.toolResponseLimit ?? responseLimitOf(null),
      // `degraded` is false at submit time: the projection cannot claim a
      // degradation the host has not reported yet. The authored render at the
      // end of `runActivity` is the one that stamps it.
      renderContext: renderContextOf(context, false, experiments),
      ...(consolidation !== undefined && { consolidation }),
      // A claim a document refuted, proposed as a known fact (verified-review-cycle 10.1) — a
      // panel member's included: the refutation is the same whoever stated the claim.
      ...knownFactsObserverOf(ports, context),
    });
    const withTools = await withStepTools(composed, {
      spec,
      context,
      gateContext,
      consolidation,
      definition,
      experiments,
      ports,
      canAskPerson: canAskNow(host, context, ports.personAsks),
    });
    const session = withPersonAsk(
      withRunQuestions(withOwnerDialogue(withTools, contract, host), contract, ports.runQuestions, {
        changeRequestId: context.changeRequestId,
        activityRecordId: context.activityRecordId,
      }),
      contract,
      host,
      context,
      { ports: ports.personAsks, audit: ports.audit },
    );
    const completion = await initializeSessionDraft(
      contract,
      context,
      session,
      composed.toolsInput,
      revise,
    );
    const protocolField = {
      ...(completion !== undefined && { completion }),
      runContext: context,
      experiments,
      ...(protocol === null ? {} : { protocol }),
      ...(definition !== undefined && { definition }),
      ...(treeUnderReview !== null && { treeUnderReview }),
    };
    const preparedCompletion = preparedCompletionText(contract, gateContext);
    if (consolidation === undefined) {
      return {
        gateContext,
        session,
        outputSchema: outputSchemaSection(contract) + preparedCompletion,
        ...protocolField,
      };
    }
    return {
      gateContext,
      session,
      outputSchema:
        outputSchemaSection(contract, 'tool', { disposition: true }) + preparedCompletion,
      consolidation,
      ...protocolField,
    };
  }

  async function runCrActivity<TPayload, TGateCtx>(
    spec: ActivitySpec<TPayload, TGateCtx>,
    host: ActivityHost,
    context: CrRunContext,
  ): Promise<EngineOutcome> {
    try {
      return await runPreparedCrActivity(spec, host, context);
    } finally {
      // Its running check is aborted, and a later result discarded (6.2).
      if (ports.inspection !== true) closeRunChecks(context.activityRecordId);
    }
  }

  async function runPreparedCrActivity<TPayload, TGateCtx>(
    spec: ActivitySpec<TPayload, TGateCtx>,
    host: ActivityHost,
    context: CrRunContext,
  ): Promise<EngineOutcome> {
    const { contract } = spec;
    const prepared = await prepareActivity(spec, host, context);
    context = prepared.runContext ?? context;
    const { gateContext } = prepared;
    const judged = await judgeSubmission(spec, host, context, prepared);
    if (!judged.accepted) return judged.outcome;
    const { payload, hoisted, degraded, completionHandoff } = judged;
    // A reviewer's verdict is on the delivery under review, or it is not delivered (4.3, contract
    // rule 3) — decided before anything of it is written.
    const judgedDelivery = judgedDeliveryOf(prepared.protocol?.gate.reviewed);
    const stale = await staleReviewOf(ports.reviewProtocol, contract, context, {
      judged: judgedDelivery,
      definition: prepared.definition,
      treeUnderReview: prepared.treeUnderReview ?? null,
    });
    if (stale !== null) return stale;

    const revisedFailures = reviseOf(gateContext)?.failedList;
    let output = deliveredOutput(hoisted, {
      written: [],
      degraded,
      revised:
        prepared.protocol?.gate.findingProtocol === 2 ||
        revisedFailures?.some((entry) => entry.source === 'plan')
          ? (revisedFailures ?? [])
          : [],
      ...(prepared.protocol?.gate.findingProtocol === 2 && { findingProtocol: 2 as const }),
      identity: identityOfRun(context),
      upstream: context.upstreamRead?.recorded ?? [],
      reviewed: reviewedPartOf(
        judgedDelivery,
        context.upstreamRead?.recorded ?? [],
        aggregateTreeOf(contract, prepared.treeUnderReview),
      ),
      reviewerPayload: spec.activityRole === 'reviewer' ? payload : undefined,
    });
    output = await withRecordedCompletionOutput(contract, context, gateContext, output);

    const completionView = savedCompletionOf(output);
    const rendered = contract.render(
      payload,
      {
        ...renderContextOf(context, degraded, prepared.experiments),
        ...(completionView.state === 'absent' ? {} : { completion: completionView }),
      },
      gateContext,
    );
    // A panel member writes its own step folder and nothing CR-wide
    // (review-panels 3.7): its documents move there BEFORE they are written,
    // so the record's `documents`, the commit's paths and the produced
    // document all name the moved path.
    const member = context.panel?.role === 'member';
    const artifacts = member
      ? memberArtifacts(rendered, {
          crNumber: context.crNumber,
          crSlug: context.crSlug,
          stepKey: context.stepKey,
        })
      : rendered;
    const written = await writeArtifacts(ports.persister, context, artifacts);

    // Preserve the single saved assessment while adding the paths actually written.
    output = inDeliveryLayout(output)
      ? amendDelivery(output, { delivered: { documents: written } })
      : (amendStepOutput(output, { written, degraded, revised: [] }) as StructuredOutput);
    output = withExperiments(output, prepared.experiments);
    // On the run's own record, a member's included: its reject comment is
    // that member's, never the step's.
    await fileRejectComment(ports.comments, context, output);
    // A reviewer's out-of-scope findings, filed as follow-ups (design-review-convergence 8.5).
    // A member's run files none — its consolidator's output is the step's.
    if (!member) {
      await fileFollowUps(ports.reviewProtocol, contract, context, prepared.protocol, payload);
    }
    // What an approval promoted rides in the outcome's artifacts, so the host
    // commits it as the step that approved it delivers — the decision files and
    // the policy files are a code commit of their own (`commitKeptRecords`), not
    // whatever whole-tree commit happens to come next; the verdict itself is a
    // store delivery, never a commit (cr-lands-as-one-commit). A panel member's approval
    // promotes nothing (review-panels 3.7): only the step's one output — the
    // consolidator's — makes a decision or a policy file real.
    const promoted = member
      ? []
      : [
          ...(await promoteProposals(ports.persister, spec, context, output)),
          ...(await handOffKnownFacts(ports, spec, context, output)),
        ];
    // The CR functional area list this submit leaves (15-functional-domain-gates): its next
    // revision, and `assessment/areas.md` re-rendered — a panel member's run revises nothing.
    const listed = member
      ? []
      : await reviseFunctionalAreas(ports, spec, context, payload, gateContext);
    logReviewAssessment(context, spec, output);
    recordReviewDecided(ports.audit, context, spec, output, host, {
      payload,
      consolidation: prepared.consolidation,
    });

    if (!member) await contract.onAccepted?.(prepared.session.toolsInput, payload);
    await ports.persister.mergeOutputData(context.activityRecordId, output);
    return {
      delivered: true,
      output,
      artifacts: [...artifacts, ...promoted, ...listed],
      degraded,
      ...(completionHandoff !== undefined && { completionHandoff }),
    };
  }

  // ── A feature's run ────────────────────────────────────────────────────────
  //
  // The same steps as a CR's, against the owner: the gate context, the
  // composed session with its submit gate, the draft hydrated from the sink,
  // and after the submission the schema, the gate, `toOutput`, the render and
  // the writes — every write through the run's `DocumentSink`. What only a
  // change request has is not done: no step comment, no decision or code-map
  // promotion, no reviewer's verdict hoisting or evidence log line.

  async function prepareFeature<TPayload, TGateCtx>(
    spec: FeatureSpec<TPayload, TGateCtx>,
    host: ActivityHost,
    context: FeatureRunContext,
  ): Promise<PreparedRun<TPayload, TGateCtx, FeatureToolsInput>> {
    const { contract } = spec;
    const sink = context.documents;
    const mergeDraft: DraftWriter = (patch) => sink.mergeDraft(patch);
    const knownAreaIds = await readKnownAreaIds(context.workspace.cwd);
    const gateContext = await contract.buildGateContext({
      owner: context.owner,
      workspace: context.workspace,
      mergeDraft,
      readDraft: () => sink.readDraft(),
      priorOutputs: context.priorOutputs,
      stepParameters: context.stepParameters,
      ...(knownAreaIds !== undefined && { knownAreaIds }),
    });
    const composed = composeFeatureSession({
      contract,
      onRejection: (rejection, attempt, reason) => {
        recordSubmitRejected(ports.audit, context, contract, {
          layer: 'engine',
          kind: rejection.kind,
          attempt,
          issues: rejection.issues,
          ...rejectionFactsOf(rejection),
          reason,
        });
      },
      owner: context.owner,
      workspace: context.workspace,
      mergeDraft,
      priorOutputs: context.priorOutputs,
      stepParameters: context.stepParameters,
      gateContext,
      ...(knownAreaIds !== undefined && { knownAreaIds }),
      ...(context.toolResponseLimit !== undefined && { responseLimit: context.toolResponseLimit }),
      renderContext: featureRenderContextOf(context, false),
    });
    const withTools = withOwnerDialogue(
      withRunTools(composed, contract, ports.runTools, {
        owner: context.owner,
        ...rogoToolsOf(ports.rogoTools, context.owner),
        activityType: context.activityType,
        workspace: context.workspace,
        responseLimit: context.toolResponseLimit ?? responseLimitOf(null),
        // Its workspace's files (model-step-tools 4.1): an intake's checkouts, read-only.
        readWorking: workspaceFileReader(context.workspace.cwd),
        listWorking: workingFiles(context.workspace.cwd),
        // What it owes, as its gate holds it (5.3).
        obligations: runObligationsOf(contract, gateContext),
        // Its workspace's code map (5.4); a feature's run has no change-request areas.
        codeMap: {
          repositories: [
            lazyCodeMapRepository('workspace', () => compileAreaIndex(context.workspace.cwd)),
          ],
          crAreas: () => Promise.resolve(null),
        },
        // As for a change request's run (3.1): a feature's run reads nothing from a worktree.
        checkSubmission: (candidate) =>
          diagnoseSubmission({
            contract,
            gateContext,
            candidate,
            completionCheckIds: completionCheckIdsOf(contract),
          }),
        // What its owner knows of it (9.1); last, so the owner's reads stand.
        ...context.stepFacts,
      }),
      contract,
      host,
    );
    const session = withRunQuestions(withTools, contract, ports.runQuestions, {
      feature: context.activityType,
      customerId: context.owner.customerId,
    });
    session.state.hydrate(await sink.readDraft());
    await contract.onRunStart?.(composed.toolsInput, session.state);
    return { gateContext, session, outputSchema: outputSchemaSection(contract) };
  }

  async function runFeature<TPayload, TGateCtx>(
    spec: FeatureSpec<TPayload, TGateCtx>,
    host: ActivityHost,
    context: FeatureRunContext,
  ): Promise<EngineOutcome> {
    const { contract } = spec;
    const prepared = await prepareFeature(spec, host, context);
    const judged = await judgeSubmission(spec, host, context, prepared);
    if (!judged.accepted) return judged.outcome;
    const { payload, hoisted, degraded } = judged;

    const artifacts = contract.render(
      payload,
      featureRenderContextOf(context, degraded),
      prepared.gateContext,
    );
    const written = await writeToSink(context, artifacts);
    const output = deliveredOutput(hoisted, { written, degraded, revised: [] });
    await context.documents.mergeDraft(output);
    return { delivered: true, output, artifacts, degraded };
  }

  // ── Both runs: obtain the submission and judge it ──────────────────────────

  // Everything from asking the host to recording the gate's decision, the
  // same for either run: the result is a refusal to return as it is, or the
  // accepted payload with what `toOutput` hoisted from it.
  async function judgeSubmission<TPayload, TGateCtx>(
    spec: RunSpec<TPayload, TGateCtx>,
    host: ActivityHost,
    context: RunContext,
    prepared: PreparedRun<TPayload, TGateCtx, ContractToolsInput | FeatureToolsInput>,
  ): Promise<
    | { accepted: false; outcome: EngineOutcome }
    | {
        accepted: true;
        payload: TPayload;
        hoisted: StructuredOutput;
        degraded: boolean;
        completionHandoff?: CompletionHandoff;
      }
  > {
    const { contract } = spec;
    const { gateContext, session } = prepared;

    // Already submitted ⇒ no run. A previous attempt recorded the deliverable
    // before it died (a post-run failure, a worker restart, a live session
    // that submitted and was then resolved): the host is not asked again.
    await host.beforeSubmission?.({ spec, context, ...prepared });
    const recorded = finalSubmission(session.state);
    const engineRejectionsBefore = session.state.rejections().length;
    const workChanged = () =>
      workChangedOf(ports.workTree, context, session.state, boundWorkOf(contract, session.state));
    const submission = await obtainOrRecover(
      host,
      { spec, context, ...prepared },
      recorded,
      workChanged,
    );
    // HOST-layer rejections: the harness SDK refused the call before any
    // handler ran, so nothing above saw it. The run's own tool calls counted
    // every refusal; the ones the engine recorded are the difference. Emitted
    // here so the rejection rate is ONE number across both layers rather than
    // a count split between a recorded half and an invisible one.
    recordHostRejections(ports.audit, context, contract, {
      rejectedTotal: submission.submits?.rejected ?? 0,
      engineRejections: session.state.rejections().length - engineRejectionsBefore,
      lastRejection: submission.submits?.lastRejection,
    });
    // A tool-driven host recorded the submission into the draft; a host that
    // hands the payload over directly (finalize, null) did not.
    const submitted = deliverableOf(session.state, submission);

    if (submitted === undefined) {
      // A host that reports no reason simply saw no submit call.
      const reason = submission.reason ?? 'no_submit';
      return {
        accepted: false,
        outcome: {
          delivered: false,
          reason,
          ...noSubmissionReferences(submission),
          message: noSubmitMessage(
            context.activityType,
            contract,
            reason,
            submission.submits ?? NO_SUBMITS,
            submission.followUps ?? 0,
          ),
          diagnostics: submission.diagnostics ?? '',
        },
      };
    }

    const revision = await submittedRevision(spec, submitted, submission.degraded, {
      state: session.state,
      workChanged,
    });
    if (revision !== null) return { accepted: false, outcome: revision };
    // Validate — schema, then the contract's own coherence gate. Every host
    // goes through it: a finalize host re-validates a committed file rather
    // than trusting it, a null host proves its canned payload survives its
    // own gate. Read through the STORED schema: a live submission already
    // passed the strict one in its submit tool, so the only payloads the
    // upgrade can change are stored ones — a committed `result.json`, or a
    // draft recorded before a deploy changed the shape.
    //
    // A doer's revise envelope (obligation-list-review-and-scoped-revision 3.2) is merged onto
    // the gate context's base first — the Null host's, a finalized `result.json`, a file-mode
    // author's — the one merge the submit tool runs too. A whole payload passes unchanged; a
    // tool-driven host's draft already holds the merged one.
    const evaluated = await evaluateFinalSubmission(
      contract,
      context,
      gateContext,
      submitted,
      session.state,
      ports.submissionWaivers,
    );
    if (evaluated.kind !== 'accepted') {
      return {
        accepted: false,
        outcome: rejectedSubmission(ports.audit, context, contract, evaluated),
      };
    }
    const parsed = { data: evaluated.payload };
    const judgedContext = evaluated.context;
    const outputRun = {
      activityType: context.activityType,
      ...reviewOriginOf(prepared.protocol),
      deliveryRecordIds: producerDeliveriesOf(prepared.protocol, upstreamReadOfRun(context)),
    };
    const handoffError = findingHandoffRefusal(contract, parsed.data, judgedContext, outputRun);
    if (handoffError !== null) return { accepted: false, outcome: invalid('gate', handoffError) };
    if (await workChanged())
      return {
        accepted: false,
        outcome: invalid('gate', unreportedWorkMessage(contract.submitTool)),
      };
    const completed = await host.completeAcceptedSubmission?.(
      { spec, context, ...prepared },
      { payload: parsed.data, gateContext: judgedContext },
    );

    // The run's validation record (in-session-doer-validation 5.6), any judge
    // round it never finished closed `not_checked` — a draft recorded before
    // a restart is delivered with its unfinished exchange so, never left open.
    const validation = closedValidationOf(session.state);
    // `toOutput`, with the obligation ledger's stamps (7.2) — from the context
    // the payload was judged with, so what it stamps as checked is what the
    // gate read (in-session-doer-validation 1.6) — and the validation
    // summary of the answers it delivers.
    // A reviewer's failed list (obligation-list-review-and-scoped-revision 2.1) names the run's
    // own activity type and the producer delivery its gate's history holds.
    const ledgerOutput = outputOf(
      contract,
      parsed.data,
      judgedContext,
      validation?.record,
      outputRun,
    );
    // Under a narrowed re-check (4.3), each confirm row stamped with what the next round compares.
    const toOutput = isFeatureRun(context)
      ? ledgerOutput
      : await withRecheckStampsOfRun(
          contract,
          recheckRunOf(context),
          parsed.data,
          judgedContext,
          ledgerOutput,
        );
    // A panel consolidator's disposition, after the contract's own gate as at
    // submit — re-judged from what the draft kept, so a submission that
    // outlived a restart is held to the rule again, never trusted unread.
    const disposition =
      prepared.consolidation === undefined
        ? null
        : judgeDisposition(prepared.consolidation, session.state, parsed.data, toOutput);
    if (disposition !== null && !disposition.ok) {
      recordDecision(ports.audit, context, contract, {
        decision: 'deny',
        denyKind: disposition.cause,
        reason: disposition.reason,
      });
      return {
        accepted: false,
        outcome: invalid(disposition.cause, `${contract.id}: ${disposition.message}`),
      };
    }
    // What a consolidator delivers carries its disposition as `panel`, so the
    // record reads `outputData.panel.disposition`; every other output is
    // exactly `toOutput`'s.
    // The validation record is delivered with the output, as this delivery closed it: the
    // completed record's output replaces the draft's, so a record left only on the draft is lost.
    const continuation = finalContinuationFields(session.state, contract.id, parsed.data);
    const withState = withRunState(
      toOutput,
      {
        ...(disposition !== null && { panel: disposition.panel }),
        ...(validation !== undefined && { [VALIDATION_RECORD_KEY]: validation.record }),
        ...(continuation !== null && { budgetContinuation: continuation.budgetContinuation }),
      },
      continuation?.record,
    );
    const completion = completionAfterSubmission(
      session.state.completionPart?.() ?? prepared.completion,
      submission,
      completed,
    );
    const hoisted = completion === undefined ? withState : withCompletion(withState, completion);
    // The allow is recorded HERE, before anything is written: the decision
    // is a fact on its own, and a persistence failure after it shows up as
    // `activity.finished: failed`, not as a missing decision. The rows the
    // contract hoists carry `verified`, stamped by the conformance rule.
    recordDecision(ports.audit, context, contract, {
      decision: 'allow',
      documentConformance: conformanceRowsOf(hoisted),
      upstreamConformance: attestationRowsOf(hoisted),
      claimsNotDelivered: claimsNotDeliveredOf(hoisted),
      ...ledgerDigestsOf(hoisted),
    });
    // The checks inside the run, from its validation record — final here, its
    // unfinished rounds closed above (in-session-doer-validation 10.1).
    if (validation !== undefined) {
      recordValidation(ports.audit, context, contract, {
        record: validation.record,
        payload: parsed.data,
        judgedContext,
      });
    }
    return {
      accepted: true,
      payload: parsed.data,
      hoisted,
      degraded: submission.degraded,
      ...(completion?.handoff !== undefined && { completionHandoff: completion.handoff }),
    };
  }

  return { prepare, runActivity };
}

function rejectedSubmission<P, C>(
  audit: IAuditEmitter,
  context: RunContext,
  contract: Pick<StructuredContract<P, C>, 'id' | 'activityType' | 'submitTool'>,
  evaluated: Exclude<SubmissionEvaluation<P, C>, { kind: 'accepted' }>,
): EngineOutcome {
  if (evaluated.kind === 'merge_refused')
    return reviseRefused(audit, context, contract, { ...evaluated, kind: 'refused' });
  if (evaluated.kind === 'schema' && evaluated.mergeFailure)
    return reviseRefused(audit, context, contract, { ...evaluated, kind: 'invalid' });
  const cause = evaluated.kind === 'schema' ? 'schema' : 'gate';
  let reason: string;
  let message: string;
  switch (evaluated.kind) {
    case 'schema': {
      reason = `${contract.id}: payload fails its schema — ${JSON.stringify(evaluated.issues)}`;
      message = reason;
      break;
    }
    case 'gate': {
      reason = evaluated.refusal.reason;
      message = `${contract.id}: payload fails its gate — ${reason}`;
      break;
    }
    default: {
      return evaluated satisfies never;
    }
  }
  recordDecision(audit, context, contract, { decision: 'deny', denyKind: cause, reason });
  return invalid(cause, message);
}

function reviseRefused(
  audit: IAuditEmitter,
  context: RunContext,
  contract: Pick<StructuredContract, 'id' | 'activityType' | 'submitTool'>,
  merge: Extract<ReviseMerge, { kind: 'refused' | 'invalid' }>,
): EngineOutcome {
  const reason =
    merge.kind === 'refused' ? merge.reason : schemaIssuesOf(merge.issues, REFUSED_ISSUES);
  const cause = merge.kind === 'refused' ? 'gate' : 'schema';
  recordDecision(audit, context, contract, { decision: 'deny', denyKind: cause, reason });
  return invalid(cause, `${contract.id}: the revise could not be merged — ${reason}`);
}

// A schema refusal's issues, in `reviseRefused` and `judgeDisposition`: every one, `path: message`,
// the root's path empty.
const REFUSED_ISSUES = { separator: '; ', root: '' } as const;

// The draft's validation record with every unfinished judge round closed
// (`closeUnfinishedRounds`), put back on the state when that changed it;
// undefined when the run kept none.
function closedValidationOf(
  state: DraftStateView,
): { record: ValidationRecord; changed: boolean } | undefined {
  const record = state.validationRecord?.();
  if (record === undefined) return undefined;
  const closed = closeUnfinishedRounds(record, new Date().toISOString());
  if (closed.changed) state.recordValidationRecord?.(closed.record);
  return closed;
}

// ── The review protocol ─────────────────────────────────────────────────────

function exactProtocolContext(
  context: CrRunContext,
  records: Awaited<ReturnType<IActivityRecordRepository['listForChangeRequest']>> | null,
  definition: DefinitionSnapshot | null,
  contract: Pick<StructuredContract, 'reviewProtocol'>,
  planAmendments: readonly CrViewPlanAmendment[],
): CrRunContext {
  const references = exactDesignRunReferences(
    {
      ...context,
      ...(context.completionInput === undefined || context.generation === undefined
        ? {}
        : { completionGeneration: context.generation }),
    },
    records,
  );
  const { designCorrection, reviewedDeliveries, memberKey } = references;
  const told = toldUpstream(references);
  if (designCorrection === undefined && !told) return context;
  // The run's upstream by id (plan-review-on-the-shared-doer-reviewer-base 3.2): what it was told
  // — its ids, or a legacy `reviewedDeliveries` through the one converter — read off the current
  // run's records, ownership checked. Every level doer's prior output is that accepted delivery.
  const upstreamRead = told
    ? runUpstreamOf(references, {
        changeRequestId: context.changeRequestId,
        planAmendments,
        records: records ?? [],
        definition,
        activityType: context.activityType,
      })
    : undefined;
  return {
    ...context,
    ...(designCorrection === undefined ? {} : { designCorrection }),
    ...(reviewedDeliveries === undefined ? {} : { reviewedDeliveries }),
    ...(references.upstream === undefined ? {} : { upstream: references.upstream }),
    ...(references.reviewed === undefined ? {} : { reviewed: references.reviewed }),
    ...completionRunContextFieldsOf(references),
    ...(upstreamRead === undefined
      ? {}
      : { upstreamRead: recordedFor(upstreamRead, references, contract) }),
    ...(context.panel === undefined && memberKey !== null
      ? { panel: { role: 'member' as const, key: memberKey } }
      : {}),
    priorOutputs:
      upstreamRead === undefined
        ? context.priorOutputs
        : priorOutputsByUpstream(context.priorOutputs, upstreamRead.reads),
  };
}

// The ancestors a delivery records: as told on the patched path. A legacy input (an unpatched
// plan review's captured deliveries) names its producer beside the ancestors, so only a doer's
// converted references are recorded; a reviewer's `reviewed.upstream` stays empty there.
function recordedFor(
  read: RunUpstream,
  references: { upstream?: readonly UpstreamRef[]; reviewed?: UpstreamRef },
  contract: Pick<StructuredContract, 'reviewProtocol'>,
): RunUpstream {
  const patched = references.upstream !== undefined || references.reviewed !== undefined;
  return patched || contract.reviewProtocol?.side === 'doer' ? read : { ...read, recorded: [] };
}

// The gate producer's latest delivery before this run, by the keys a reviewer's attestation rows
// name it under: its activity type, and in a phase gate its phase-scoped key
// (`developer@phase-2`). Empty outside a gate that cycles, or before the producer delivered. A run
// whose upstream is read by id (`upstreamRead`) names each producer's accepted delivery instead —
// under its activity type and the phase-scoped key alike — never the gate's latest.
function producerDeliveriesOf(
  state: ProtocolRunState | undefined,
  upstream?: RunUpstream,
): Record<string, string> {
  const latest = latestProducerDeliveriesOf(state);
  if (upstream === undefined) return latest;
  const byId = new Map(
    [...upstream.reads.deliveries].map(([activityType, delivery]) => [
      activityType,
      delivery.recordId,
    ]),
  );
  const named = Object.entries(latest).map(
    ([key, recordId]) => [key, byId.get(priorOutputTypeOf(key)) ?? recordId] as const,
  );
  return Object.fromEntries([...named, ...byId]);
}

function latestProducerDeliveriesOf(state: ProtocolRunState | undefined): Record<string, string> {
  const position = state?.position ?? null;
  if (state === undefined || position === null) return {};
  const latest = state.deliveries.findLast(
    (delivery) => delivery.record.activityType === position.producer,
  );
  if (latest === undefined) return {};
  const phase = parsePhaseStepId(position.gateStepId);
  return {
    [position.producer]: latest.record.id,
    ...(phase !== null && {
      [phaseScopedKey(position.producer, phase.phaseNumber)]: latest.record.id,
    }),
  };
}

// The change request's records, for a contract that declares the protocol and a run in a gate
// that cycles; null otherwise, and when they could not be read (logged).
async function gateHistoryOf<TPayload, TGateCtx>(
  ports: ReviewProtocolPorts | undefined,
  contract: StructuredContract<TPayload, TGateCtx>,
  context: CrRunContext,
  definition: DefinitionSnapshot | null | undefined,
): Promise<Awaited<ReturnType<IActivityRecordRepository['listForChangeRequest']>> | null> {
  if (ports === undefined) return null;
  const explicit =
    context.designCorrection !== undefined ||
    context.reviewedDeliveries !== undefined ||
    context.upstream !== undefined ||
    context.reviewed !== undefined;
  if (contract.reviewProtocol === undefined)
    return explicit ? await readHistory(ports, context) : null;
  if (
    !explicit &&
    contract.revise === undefined &&
    protocolPositionOf(context.stepKey, context.activityType, definition) === null
  )
    return null;
  return await readHistory(ports, context);
}

async function protocolDefinitionOf(
  ports: ReviewProtocolPorts | undefined,
  context: CrRunContext,
): Promise<DefinitionSnapshot | null | undefined> {
  if (ports?.definitionOf === undefined) return undefined;
  try {
    return await ports.definitionOf(context.changeRequestId);
  } catch (error) {
    getLogger().warn(
      { activityRecordId: context.activityRecordId, error },
      'review_protocol.definition_unavailable',
    );
    return null;
  }
}

// A doer's revise base (`revise-run.ts`): the run's failed list off its own record, and the
// gate's last delivery of this doer — at a change-request-scope gate that holds none yet, the
// change request's last of any phase (`ProtocolRunState.reviseDeliveries`). Undefined when it is
// not a revise — and then a contract built as its revise variant still takes a whole payload
// (logged: its prompt asked for edits).
function reviseOfRun<TPayload, TGateCtx>(
  contract: StructuredContract<TPayload, TGateCtx>,
  context: CrRunContext,
  protocol: ProtocolRunState | null,
  records: Awaited<ReturnType<IActivityRecordRepository['listForChangeRequest']>> | null,
  definition: DefinitionSnapshot | null,
): ReviseBase | undefined {
  if (context.designCorrection !== undefined) {
    if (contract.reviewProtocol?.side !== 'doer' || records === null)
      throw new DesignCorrectionRefusedError('required correction has no readable doer history');
    const base = exactDesignReviseBase(
      context.designCorrection,
      failedListOfRecord(records, context.activityRecordId),
      {
        changeRequestId: context.changeRequestId,
        definition,
        records,
        activityType: context.activityType,
        stepKey: context.stepKey,
        ...(context.panel === undefined ? {} : { panelRole: context.panel.role }),
      },
    );
    return context.panel?.role === 'member' ? undefined : base;
  }
  if (contract.reviewProtocol?.side !== 'doer' || protocol === null || records === null) {
    if (contract.revise !== undefined) warnReviseWithoutBase(context);
    return undefined;
  }
  const revise = reviseBaseOf({
    activityType: context.activityType,
    activityRecordId: context.activityRecordId,
    records,
    deliveries: protocol.reviseDeliveries,
  });
  if (revise === undefined && contract.revise !== undefined) warnReviseWithoutBase(context);
  return revise;
}

// The run's upstream read by id, for its gate context (`GateContextInput.upstream`); none when the
// run was told none.
async function completionGateFieldsOf(
  context: CrRunContext,
): Promise<
  Pick<
    GateContextInput,
    'completionInput' | 'completionPolicy' | 'generation' | 'acceptedCompletions'
  >
> {
  return {
    ...(context.completionInput === undefined ? {} : { completionInput: context.completionInput }),
    ...(context.generation === undefined ? {} : { generation: context.generation }),
    ...(context.completionPolicy === undefined
      ? {}
      : {
          completionPolicy: context.completionPolicy,
          acceptedCompletions: await acceptedCompletionsForRun(
            context.changeRequestId,
            context.generation,
            context.upstreamRead?.reads,
          ),
        }),
  };
}

function upstreamOfGate(context: CrRunContext): Pick<GateContextInput, 'upstream'> {
  return context.upstreamRead === undefined ? {} : { upstream: context.upstreamRead.reads };
}

// What a narrowed re-check (4.3) reads of a change request's run.
function recheckRunOf(context: CrRunContext): RecheckRun {
  return {
    activityType: context.activityType,
    stepKey: context.stepKey,
    worktreePath: context.worktreePath,
    ...(context.submittedBy !== undefined && { submittedBy: context.submittedBy }),
    // A tick bound to its obligation carries at its own level only (design-levels-adoption 2.3).
    assuranceLevel: toldAssuranceLevel(context.stepParameters),
    ...(context.upstreamRead !== undefined && { upstream: context.upstreamRead.reads }),
  };
}

function warnReviseWithoutBase(context: CrRunContext): void {
  getLogger().warn(
    { activityRecordId: context.activityRecordId, stepKey: context.stepKey },
    'revise.no_base — the run was built as a revise but the gate holds no previous delivery; it takes a whole payload',
  );
}

// The protocol's view of a run, for a contract that declares it: where the run sits in its gate
// and the deliveries before it, from the history read for a gate that cycles (`gateHistoryOf`); a
// history that could not be read leaves it none (the finding rules still hold).
function reviewOriginOf(protocol: ProtocolRunState | null | undefined) {
  const id = protocol?.gate.findingReviewId;
  return id === undefined ? {} : { findingReviewId: id };
}

function protocolStateOf<TPayload, TGateCtx>(
  contract: StructuredContract<TPayload, TGateCtx>,
  context: CrRunContext,
  records: Awaited<ReturnType<IActivityRecordRepository['listForChangeRequest']>> | null,
  definition: DefinitionSnapshot | null | undefined,
): ProtocolRunState | null {
  const adapter = contract.reviewProtocol;
  if (adapter === undefined) return null;
  const told = toldReviewedOf(context);
  const state = protocolRunState({
    ...(definition !== undefined && { definition }),
    changeRequestId: context.changeRequestId,
    stepKey: context.stepKey,
    activityType: context.activityType,
    activityRecordId: context.activityRecordId,
    side: adapter.side,
    submittedBy: context.submittedBy ?? 'agent',
    records,
    lookup: protocolContractLookup,
    // The delivery the run was told it reviews (3.1), over the gate's latest (4.3) — for an
    // aggregate (5.5), the change-request-scope fix it was handed, once there is one.
    ...(adapter.side === 'reviewer' && told !== undefined && { reviewedRecordId: told }),
  });
  if (context.stepParameters['findingProtocol'] === 2) {
    state.gate.findingProtocol = 2;
    if (adapter.side === 'reviewer') {
      state.gate.findingReviewId = context.activityRecordId;
      state.gate.settledFindings = settledEvidence(state.deliveries, context.activityType);
    }
  }
  // First-round ownership (5.5): an aggregate handed its upstream with no CR-scope fix judges the
  // phase deliveries alone — no one delivery, whatever the gate holds by now.
  if (context.upstreamRead?.reads.aggregate?.fix !== null) return state;
  const gate = { ...state.gate };
  delete gate.reviewed;
  return { ...state, gate };
}

// The record a reviewer was told it reviews: its `reviewed` id, else an aggregate's fix (5.5).
function toldReviewedOf(context: CrRunContext): string | undefined {
  return context.reviewed?.recordId ?? context.upstreamRead?.reads.aggregate?.fix?.recordId;
}

async function readHistory(
  ports: ReviewProtocolPorts,
  context: CrRunContext,
): Promise<Awaited<ReturnType<IActivityRecordRepository['listForChangeRequest']>> | null> {
  try {
    return await ports.history.listForChangeRequest(context.changeRequestId);
  } catch (error) {
    getLogger().warn(
      { activityRecordId: context.activityRecordId, error },
      'review_protocol.history_unavailable',
    );
    return null;
  }
}

// ── A verdict on the delivery under review (plan-review-on-the-shared-doer-reviewer-base 4.3) ──

// The delivery a reviewer's run judges, as the Staleness service names it; null when it judges
// none (a doer's run, a run outside a gate, the final review's first round).
function judgedDeliveryOf(reviewed: ReviewedDelivery | undefined): JudgedDelivery | null {
  if (reviewed === undefined) return null;
  return {
    recordId: reviewed.recordId,
    activityType: reviewed.activityType,
    delivered: reviewed.delivered ?? { digest: null, tree: null, treeExclusion: null },
  };
}

// The tree a reviewer is dispatched on: taken only when the delivery it reviews delivered a tree
// marked with the exclusion set now named — a legacy tree is compared with nothing, so none is
// taken for it — and always for an aggregating reviewer (5.5): the whole change request's tree
// identity, which its verdict names. Null for every other run, and with no tree port (nothing
// taken).
async function treeUnderReviewOfRun<TPayload, TGateCtx>(
  trees: DeliveredTreePort | undefined,
  contract: StructuredContract<TPayload, TGateCtx>,
  context: CrRunContext,
  protocol: ProtocolRunState | null,
): Promise<TreeUnderReview> {
  const adapter = contract.reviewProtocol;
  if (trees === undefined || adapter?.side !== 'reviewer') return null;
  if (adapter.aggregates !== undefined) return await trees.underReview(treeTargetOf(context));
  const delivered = protocol?.gate.reviewed?.delivered;
  if (delivered?.tree == null || delivered.treeExclusion !== DELIVERY_TREE_EXCLUSION) return null;
  return await trees.underReview(treeTargetOf(context));
}

// An aggregating reviewer's whole-CR tree identity (5.5): the tree it was dispatched on, when one
// was taken; undefined for every other run.
function aggregateTreeOf<TPayload, TGateCtx>(
  contract: StructuredContract<TPayload, TGateCtx>,
  tree: TreeUnderReview | undefined,
): string | undefined {
  const adapter = contract.reviewProtocol;
  if (adapter?.side !== 'reviewer' || adapter.aggregates === undefined) return undefined;
  return tree != null && 'tree' in tree ? tree.tree : undefined;
}

// A doer's revise base as its contract prepares it (`prepareRevise`), or as read.
async function preparedReviseOf<TPayload, TGateCtx>(
  contract: StructuredContract<TPayload, TGateCtx>,
  context: CrRunContext,
  previous: ReviseBase | undefined,
): Promise<ReviseBase | undefined> {
  if (previous === undefined || contract.prepareRevise === undefined) return previous;
  return await contract.prepareRevise({
    ...upstreamOfGate(context),
    ...(context.completionPolicy === undefined
      ? {}
      : { completionPolicy: context.completionPolicy }),
    revise: previous,
    changeRequestId: context.changeRequestId,
    worktreePath: context.worktreePath,
    crDocsDir: context.crDocsDir,
    phaseId: context.phaseId,
    planPhaseId: context.planPhaseId,
  });
}

// A doer's revise base with the delivery-only paths its tree now leaves out — when it has a base
// tree to diff against and the port can name them; the base as it is otherwise.
async function withTreeExclusion<TPayload, TGateCtx>(
  trees: DeliveredTreePort | undefined,
  contract: StructuredContract<TPayload, TGateCtx>,
  context: CrRunContext,
  revise: ReviseBase | undefined,
): Promise<ReviseBase | undefined> {
  if (trees === undefined || revise?.baseTree == null || contract.writesWorktree !== true)
    return revise;
  try {
    return { ...revise, treeExclude: await trees.exclusionOf(treeTargetOf(context)) };
  } catch (error) {
    getLogger().warn(
      { activityRecordId: context.activityRecordId, err: error },
      'review_protocol.delivery_exclusion_unavailable',
    );
    return revise;
  }
}

function treeTargetOf(context: CrRunContext) {
  return {
    changeRequestId: context.changeRequestId,
    worktreePath: context.worktreePath,
    crDocsDir: context.crDocsDir,
    ...(context.repositoryId !== undefined && { repositoryId: context.repositoryId }),
  };
}

// A reviewer's accepted verdict refused as stale (contract rule 3): the delivery it judged is not
// the delivery under review now — the gate's latest delivery of its producer, read again at the
// verdict — or the tree it was dispatched on is not that delivery's tree (`reviewStalenessOf`).
// Null when it is current, or what it judged could not be compared (`not_checked`, logged). The
// outcome is the reviewer's missing verdict, which the gate parks on, naming both.
async function staleReviewOf<TPayload, TGateCtx>(
  ports: ReviewProtocolPorts | undefined,
  contract: StructuredContract<TPayload, TGateCtx>,
  context: CrRunContext,
  run: {
    judged: JudgedDelivery | null;
    definition: DefinitionSnapshot | null | undefined;
    treeUnderReview: TreeUnderReview;
  },
): Promise<EngineOutcome | null> {
  const adapter = contract.reviewProtocol;
  if (adapter?.side !== 'reviewer') return null;
  // An aggregate's first round judges no one delivery (5.5); any other reviewer judging none is
  // outside a gate.
  const aggregate = adapter.aggregates !== undefined;
  if (run.judged === null && !aggregate) return null;
  // The gate's latest, never the delivery the run was told it reviews.
  const latest: CrRunContext = { ...context };
  delete latest.reviewed;
  delete latest.upstreamRead;
  const now =
    ports === undefined
      ? null
      : protocolStateOf(contract, latest, await readHistory(ports, context), run.definition);
  const underReview = judgedDeliveryOf(now?.gate.reviewed);
  const currentTree =
    (context.completionInput === undefined && contract.writesWorktree !== true) ||
    ports?.deliveredTrees === undefined
      ? run.treeUnderReview
      : await ports.deliveredTrees.underReview(context);
  const aggregateTrees =
    context.completionInput === undefined
      ? undefined
      : { captured: run.treeUnderReview, current: currentTree };
  const staleness =
    run.judged === null
      ? aggregateStalenessOf(context.upstreamRead?.reads.aggregate, underReview, aggregateTrees)
      : reviewStalenessOf({
          judged: run.judged,
          underReview,
          treeUnderReview: currentTree,
        });
  const log = getLogger();
  const facts = {
    contractId: contract.id,
    activityRecordId: context.activityRecordId,
    judged: run.judged?.recordId ?? null,
    delivered: run.judged?.delivered.digest ?? null,
    underReview: now?.gate.reviewed?.recordId ?? null,
  };
  if (staleness.status === 'not_checked') {
    log.info({ ...facts, reason: staleness.reason }, 'review_protocol.staleness_not_checked');
    return null;
  }
  if (staleness.status === 'current') return null;
  log.warn(
    { ...facts, evidence: failureEvidence(staleness.message) },
    'review_protocol.stale_review',
  );
  return {
    delivered: false,
    reason: 'stale_review',
    message: `${context.activityType}: ${staleness.message}`,
    diagnostics: '',
  };
}

// After an accepted submit, a reviewer's out-of-scope findings on the follow-up list (decision 5):
// at every gate, a cycling one's under its gate step and round, a concern an earlier round of the
// gate already raised filed once (`followUpsOfFindings`). Best-effort like the step comment: a
// list that could not be written never fails a submission that was just accepted.
async function fileFollowUps<TPayload, TGateCtx>(
  ports: ReviewProtocolPorts | undefined,
  contract: StructuredContract<TPayload, TGateCtx>,
  context: CrRunContext,
  state: ProtocolRunState | undefined,
  payload: TPayload,
): Promise<void> {
  const adapter = contract.reviewProtocol;
  if (ports?.followUps === undefined || adapter?.side !== 'reviewer' || state === undefined) return;
  const followUps = followUpsOfFindings(
    {
      changeRequestId: context.changeRequestId,
      stepId:
        state.position?.gateStepId ?? parseStepKey(context.stepKey)?.stepId ?? context.stepKey,
      raisedBy: context.activityType,
      round: state.gate.round,
    },
    adapter.findingsOf(payload),
    state.entries,
  );
  if (followUps.length === 0) return;
  try {
    await ports.followUps.file(followUps);
  } catch (error) {
    getLogger().error(
      { activityRecordId: context.activityRecordId, error },
      'review_protocol.follow_ups_failed',
    );
  }
}

// Which run a spec and a context make, or the refusal when they disagree.
type PairedRun<TPayload, TGateCtx> =
  | { kind: 'activity'; spec: ActivitySpec<TPayload, TGateCtx>; context: CrRunContext }
  | { kind: 'feature'; spec: FeatureSpec<TPayload, TGateCtx>; context: FeatureRunContext };

function pairRun<TPayload, TGateCtx>(
  spec: RunSpec<TPayload, TGateCtx>,
  context: RunContext,
): PairedRun<TPayload, TGateCtx> {
  if (isFeatureSpec(spec)) {
    if (isFeatureRun(context)) return { kind: 'feature', spec, context };
    throw new RunKindMismatchError(spec.contract.id, 'feature', 'activity');
  }
  if (isFeatureRun(context)) {
    throw new RunKindMismatchError(spec.contract.id, 'activity', 'feature');
  }
  return { kind: 'activity', spec, context };
}

function isFeatureSpec<TPayload, TGateCtx>(
  spec: RunSpec<TPayload, TGateCtx>,
): spec is FeatureSpec<TPayload, TGateCtx> {
  return spec.contract.runs === 'feature';
}

// ── Hosts that need no infrastructure ────────────────────────────────────────

// The committed payload IS the submission (`result.json` at the step folder,
// as the reconciler read it). Never a draft.
export function createFinalizeHost(
  payload: unknown,
  completeAcceptedSubmission?: ActivityHost['completeAcceptedSubmission'],
): ActivityHost {
  return {
    obtainSubmission: () => Promise.resolve({ payload, degraded: false }),
    ...(completeAcceptedSubmission === undefined ? {} : { completeAcceptedSubmission }),
  };
}

// The contract's canned payload for a depth scenario — the hermetic path
// (req §15): the Null agent, the conformance suite.
export function createNullHost(scenario: ContractScenario): ActivityHost {
  return {
    obtainSubmission: async (input) => {
      const { spec, context, gateContext, session, consolidation } = input;
      // What the canned run does in the worktree first (`nullPrepare`, 15-functional-domain-
      // gates): the Null developer writes the functional areas its phase creates. A CR's run only.
      const { contract } = spec;
      if ('changeRequestId' in context && 'nullPrepare' in contract) {
        await contract.nullPrepare(scenario, gateContext, {
          worktreePath: context.worktreePath,
          changeRequestId: context.changeRequestId,
          crNumber: context.crNumber,
          activityRecordId: context.activityRecordId,
        });
      }
      // The tool calls the canned run "made" (`nullToolCalls`), recorded into
      // the draft BEFORE the payload is judged — a gate that reads the tool log
      // sees the same evidence a real run would leave. Most contracts declare
      // none and this loop does nothing.
      for (const call of spec.contract.nullToolCalls?.(scenario, gateContext) ?? []) {
        session.state.recordToolCall(call.tool, call.input);
      }
      if (await submitsCannedRevision(scenario, input))
        return { payload: session.state.submitted(), degraded: false };
      // On a revise, a canned doer edits only the part its failed list names
      // (obligation-list-review-and-scoped-revision 3.2) — where its contract says how.
      const payload =
        nullReviseOf(spec.contract, scenario, gateContext) ??
        spec.contract.nullPayload(scenario, gateContext);
      // A canned consolidator read no member: it drops every item the
      // disposition rule asks about, saying so (review-panels 3.5) — kept on
      // the draft, where a real run's submit gate keeps it.
      if (consolidation !== undefined) {
        const rejected =
          readReviewerVerdict(spec.contract.toOutput(payload, gateContext)).decision === 'rejected';
        session.state.recordPanelDisposition?.(cannedDisposition(consolidation, rejected));
      }
      return { payload, degraded: false };
    },
  };
}

async function submitsCannedRevision(
  scenario: ContractScenario,
  { spec, context, gateContext, session }: ObtainInput,
): Promise<boolean> {
  const { contract } = spec;
  if (!('changeRequestId' in context) || !('nullRevision' in contract)) return false;
  if (!('revises' in contract)) return false;
  const revision = await contract.nullRevision(scenario, gateContext, {
    worktreePath: context.worktreePath,
    changeRequestId: context.changeRequestId,
    crNumber: context.crNumber,
    activityRecordId: context.activityRecordId,
    priorOutputs: context.priorOutputs,
  });
  if (revision === null) return false;
  const submit = session.sessionTools.tools.find((tool) => tool.name === contract.submitTool);
  if (submit === undefined) throw new Error(`the canned run has no ${contract.submitTool}`);
  await submit.handler({ revision }, CANNED_CALL);
  return true;
}

const CANNED_CALL: SessionToolContext = {
  callId: 'canned-revision',
  emitEvent: () => {
    /* a canned run has no viewer */
  },
  awaitOwnerAnswer: () => Promise.reject(new Error('a canned run has no owner to ask')),
};

// A canned doer's revise envelope, where its contract has one (`nullRevise`); null otherwise.
function nullReviseOf(
  contract: StructuredContract | FeatureContract,
  scenario: ContractScenario,
  gateContext: unknown,
): Record<string, unknown> | null {
  if (!('nullRevise' in contract) || typeof contract.nullRevise !== 'function') return null;
  return contract.nullRevise(scenario, gateContext);
}

// ── Schema advertising ───────────────────────────────────────────────────────

// How the payload is DELIVERED, which is the only thing that differs between
// the two readers of this block:
//
//   'tool' — a hosted contract session: the payload rides in a submit tool
//            call, and the submit gate denies a bad one in-session.
//   'file' — an `instructions.md` in a step folder: the payload is a JSON
//            file someone commits, and the reconciler validates it when it
//            reads the commit. Telling THAT reader their deliverable is
//            "exactly one tool call" contradicts the sentence above it,
//            which just told them to write a file — and they have no tool.
export type SchemaSectionMode = 'tool' | 'file';

// The `## Output schema` block every contract prompt carries. Generated from
// the zod schema the submit gate enforces, so the model reads the exact
// shape it will be held to — no per-contract prose restating field lists.
// A tool call shows the ADVERTISED schema (what `normalise` fills is not
// asked for); a file is read without `normalise`, so it shows the whole one —
// the contract's `fileSchema` when it has one (the whole schema with fields
// stored as optional shown required).
//
// Tool mode prints it COMPACT (pipeline-efficiency #11): the architect's was
// 77.5 KB pretty-printed, 29 KB compact, on every one of its requests. It is
// kept at all, beside the submit tool's own definition — which Rogo publishes
// byte-for-byte the same (`advertised-shape.ts`) — because the system prompt
// is the one copy every provider route delivers verbatim; a route that
// re-encodes tool parameters (an OpenAI-compatible endpoint parsing them into
// its own struct) may drop the caps and `const`s a refused submit turns on.
// File mode stays indented: a person reads it.
//
// A panel consolidator's run (`disposition: true`, review-panels 3.5) shows one
// more property, `disposition`, beside the payload's — the same field its
// submit tool advertises. Every other run's section is exactly what it was.
//
// A doer's revise variant (obligation-list-review-and-scoped-revision 3.2) shows its envelope,
// then the whole payload's schema as the shape each edited part's value takes.
export function outputSchemaSection(
  contract: Pick<
    StructuredContract,
    'schema' | 'submitTool' | 'serverName' | 'advertisedSchema' | 'fileSchema' | 'revise'
  >,
  mode: SchemaSectionMode = 'tool',
  options: { disposition?: boolean } = {},
): string {
  const section = schemaSection(contract, mode, options);
  const revise = contract.revise;
  if (revise === undefined) return section;
  const whole = z.toJSONSchema(
    mode === 'tool' ? revise.wholeAdvertisedSchema : revise.wholeFileSchema,
    {
      io: 'input',
      unrepresentable: 'any',
    },
  );
  return [
    section,
    '',
    '### The whole payload — the shape of each part',
    '',
    mode === 'tool'
      ? "Each edit's `value` takes the shape its part has in this schema of the whole payload — the one your previous work was delivered in, and the one the merged result is judged by:"
      : "Each edit's `value` takes the shape its part has in this schema of the whole payload. A file may also hold the whole payload itself, in this shape, instead of the edits:",
    '',
    '```json',
    mode === 'tool' ? JSON.stringify(whole) : JSON.stringify(whole, null, 2),
    '```',
  ].join('\n');
}

function schemaSection(
  contract: Pick<
    StructuredContract,
    'schema' | 'submitTool' | 'serverName' | 'advertisedSchema' | 'fileSchema'
  >,
  mode: SchemaSectionMode,
  options: { disposition?: boolean },
): string {
  const shown =
    mode === 'tool'
      ? (contract.advertisedSchema ?? contract.schema)
      : (contract.fileSchema ?? contract.schema);
  const payloadSchema = z.toJSONSchema(shown, {
    io: 'input',
    unrepresentable: 'any',
  });
  const jsonSchema =
    options.disposition === true ? withDispositionProperty(payloadSchema) : payloadSchema;
  const lede =
    mode === 'tool'
      ? `Your deliverable is exactly one \`${toolWireName(contract.serverName, contract.submitTool)}\` tool call. Its input must satisfy this JSON schema (the submit gate enforces it and denies with the exact violation):`
      : `The file's contents must satisfy this JSON schema (Rogo enforces it when it reads your commit and records the exact violation):`;
  return [
    '## Output schema',
    '',
    lede,
    '',
    '```json',
    mode === 'tool' ? JSON.stringify(jsonSchema) : JSON.stringify(jsonSchema, null, 2),
    '```',
  ].join('\n');
}

// ── Internals ────────────────────────────────────────────────────────────────

function withOwnerDialogue<TPayload, TToolsInput>(
  session: ComposedContractSession<TPayload, TToolsInput>,
  contract: Pick<StructuredContract, 'serverName'>,
  host: ActivityHost,
): ComposedContractSession<TPayload, TToolsInput> {
  const dialogue = host.ownerDialogue;
  const wire = toolWireName(contract.serverName, OWNER_DIALOGUE_TOOL);
  if (dialogue === undefined) {
    return {
      ...session,
      sessionTools: {
        ...session.sessionTools,
        tools: session.sessionTools.tools.filter((tool) => tool.name !== OWNER_DIALOGUE_TOOL),
      },
      allowedTools: session.allowedTools.filter((name) => name !== wire),
    };
  }
  return {
    ...session,
    sessionTools: {
      ...session.sessionTools,
      tools: session.sessionTools.tools.map((tool) =>
        tool.name === OWNER_DIALOGUE_TOOL ? relayThrough(tool, dialogue) : tool,
      ),
    },
  };
}

// `ask_person` on the contract's own server (05-asking-the-person), iff the run may ask
// (`context.askPerson`, never a panel member's seat) and the host can deliver an ask; the run's
// latch rides on the session for the host. The session as it was otherwise.
//
// A claim dispute (verified-review-cycle 3.4): while the claim verifier's refutation stands on a
// claim after the doer's counter-evidence and its finding offered the ask (`claimDisputeHeld`), the
// accepted submission is held — the run may ask though it submitted. Every ask made then is a
// verifier dispute: logged (`claim_verifier.dispute_asked`) and kept for the review bench
// (`PersonAskPorts.disputes`).
function withPersonAsk<TPayload, TToolsInput>(
  session: ComposedContractSession<TPayload, TToolsInput>,
  contract: Pick<
    StructuredContract<TPayload>,
    'serverName' | 'reviewProtocol' | 'readyQuestionsOf'
  >,
  host: ActivityHost,
  context: CrRunContext,
  with_: { ports: PersonAskPorts | undefined; audit: IAuditEmitter },
): ComposedContractSession<TPayload, TToolsInput> {
  const { ports, audit } = with_;
  const ask = context.askPerson;
  const mode = host.personAsk;
  if (ask === undefined || mode === undefined || ports === undefined) return session;
  if (!personAskBound(host, context, ports)) return session;
  const latch = createPersonAskLatch(ports.store);
  const disputed = () => {
    const submitted = finalSubmission(session.state);
    if (submitted === undefined) return [];
    return claimDisputeHeld(
      session.state.validationRecord?.(),
      claimsOf(contract.reviewProtocol, submitted as TPayload),
    );
  };
  const openQuestions = priorPayload(context.priorOutputs, 'detailed_design')['openQuestions'];
  const tool = personAskTool({
    mode,
    run: {
      ...(Array.isArray(openQuestions) && openQuestions.length > 0 && { openQuestions }),
      changeRequestId: context.changeRequestId,
      ...(context.repositoryId !== undefined && { repositoryId: context.repositoryId }),
      phaseId: context.phaseId,
      activityType: context.activityType,
      stepKey: context.stepKey,
      activityRecordId: context.activityRecordId,
      sessionKey: context.sessionKey ?? null,
    },
    ask,
    store: ports.store,
    judge: ports.judge,
    latch,
    submitted: () => finalSubmission(session.state) !== undefined,
    held: () =>
      safely(
        () =>
          disputed().length > 0 ||
          stepQuestionsOpen(
            contract,
            finalSubmission(session.state),
            session.state.validationRecord?.()?.readyCheck ?? [],
          ),
        false,
      ),
    judged: (fact) => {
      recordAskJudged(audit, context, fact);
      if (fact.askId !== undefined) {
        const held = safely(() => disputed(), []);
        if (held.length > 0) void recordClaimDispute(ports.disputes, context, fact.askId, held);
      }
    },
  });
  return {
    ...session,
    sessionTools: { ...session.sessionTools, tools: [...session.sessionTools.tools, tool] },
    allowedTools: [...session.allowedTools, toolWireName(contract.serverName, ASK_PERSON_TOOL)],
    personAsk: latch,
  };
}

function personAskBound(
  host: Pick<ActivityHost, 'personAsk'>,
  context: Pick<CrRunContext, 'askPerson' | 'panel'>,
  ports: PersonAskPorts | undefined,
): boolean {
  return (
    context.askPerson !== undefined &&
    host.personAsk !== undefined &&
    ports !== undefined &&
    context.panel?.role !== 'member'
  );
}

function canAskNow(
  host: Pick<ActivityHost, 'personAsk'>,
  context: Pick<CrRunContext, 'askPerson' | 'panel'>,
  ports: PersonAskPorts | undefined,
): boolean {
  const ask = context.askPerson;
  if (ask === undefined || !personAskBound(host, context, ports)) return false;
  return ask.askedSoFar < ask.maxPerStep;
}

// What a check over the run's own state says, or `fallback` when it throws (logged): a witness or a
// predicate that fails never fails the ask.
function safely<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch (error) {
    getLogger().warn({ err: error }, 'engine.claim_dispute.unread');
    return fallback;
  }
}

// `ask.judged`, best-effort: the record is a witness, never part of the ask.
function recordAskJudged(audit: IAuditEmitter, context: CrRunContext, fact: AskJudgedFact): void {
  try {
    audit.emit({ type: 'ask.judged', subject: auditSubjectOf(context), payload: fact });
  } catch (error) {
    // never fails the call; a fact that could not be filed is a line (failure-logging 4.6)
    getLogger().warn(
      {
        err: error,
        fact: 'ask.judged',
        changeRequestId: context.changeRequestId,
        activityRecordId: context.activityRecordId,
      },
      'engine.audit.emit_failed',
    );
  }
}

// The draft a run starts from: its own record's, or — when it has none — the record it picks up
// from (`hydrateFrom`).
async function draftOf(
  persister: IArtifactPersister,
  context: CrRunContext,
): Promise<Record<string, unknown> | null> {
  const own = await persister.readOutputData(context.activityRecordId);
  if (own !== null) return await continuationDraft(own, context);
  if (context.hydrateFrom === undefined) return null;
  const inherited = await persister.readOutputData(context.hydrateFrom);
  if (inherited === null) return null;
  const checkpoint = inherited['budgetContinuationCheckpoint'];
  if (checkpoint !== undefined && checkpoint !== null) {
    if (context.loadContinuationHandoff === undefined)
      throw new BudgetContinuationStateError('Continuation progress handoff is not authorized');
    const { ref } = budgetContinuationCheckpointSchema.parse(checkpoint);
    const snapshot = await context.loadContinuationHandoff(context.hydrateFrom, ref);
    return progressOnly(snapshot.draft);
  }
  // The record's budget continuation, in either layout: its `run` part, a legacy or draft
  // record's top-level key read into it by the reader.
  if (readDeliveryRunPart(inherited).budgetContinuation !== undefined) {
    // Inline progress still requires authorization through an immutable checkpoint.
    throw new BudgetContinuationStateError(
      'Continuation progress handoff requires an authorized checkpoint',
    );
  }
  return inherited;
}

function relayThrough(tool: SessionToolDefinition, dialogue: OwnerDialogue): SessionToolDefinition {
  return {
    ...tool,
    handler: (raw, ctx) =>
      tool.handler(raw, {
        ...ctx,
        awaitOwnerAnswer: (...args) => dialogue(ctx, ...args),
      }),
  };
}

function renderContextOf(
  context: CrRunContext,
  degraded: boolean,
  experiments?: ExperimentLog,
): RenderContext {
  return {
    ...(experiments !== undefined && { experiments: () => experiments.list() }),
    crNumber: context.crNumber,
    crSlug: context.crSlug,
    crTitle: context.crTitle,
    degraded,
    today: context.today,
  };
}

function featureRenderContextOf(
  context: FeatureRunContext,
  degraded: boolean,
): FeatureRenderContext {
  return { owner: context.owner, degraded, today: context.today };
}

async function writeArtifacts(
  persister: IArtifactPersister,
  context: CrRunContext,
  artifacts: AgentArtifact[],
): Promise<string[]> {
  const target: ArtifactWriteTarget = {
    changeRequestId: context.changeRequestId,
    worktreePath: context.worktreePath,
    crDocsDir: context.crDocsDir,
  };
  const written: string[] = [];
  for (const artifact of artifacts) {
    // Per-document best-effort: a write hiccup must not cost the structured
    // record (and with it the routing) that is already computed and correct.
    try {
      await persister.writeArtifact(
        context.activityRecordId,
        context.stepKey,
        context.agentId,
        target,
        artifact,
      );
      written.push(artifact.relativePath);
    } catch (error) {
      getLogger().warn(
        { activityRecordId: context.activityRecordId, path: artifact.relativePath, error },
        'engine.artifact_write_failed',
      );
    }
  }
  return written;
}

// A feature's documents go through its sink, per document best-effort as a
// CR's do: the output is already computed and correct.
async function writeToSink(
  context: FeatureRunContext,
  artifacts: AgentArtifact[],
): Promise<string[]> {
  const written: string[] = [];
  for (const artifact of artifacts) {
    try {
      await context.documents.writeArtifact(artifact, {
        stepKey: context.stepKey,
        agentId: context.agentId,
      });
      written.push(artifact.relativePath);
    } catch (error) {
      getLogger().warn(
        {
          ownerFeature: context.owner.feature,
          ownerId: context.owner.id,
          path: artifact.relativePath,
          error,
        },
        'engine.artifact_write_failed',
      );
    }
  }
  return written;
}

// A reviewer's reject with text is a StepComment — the audit trail the next
// producer cycle reads as `priorComments`. Only an AGENT's verdict is filed
// here; a person's committed verdict is projected by the reconciler in their
// name, and filing it twice would show the owner their own words as Rogo's.
async function fileRejectComment(
  comments: IStepCommentService,
  context: CrRunContext,
  output: StructuredOutput,
): Promise<void> {
  if (context.agentId === null) return;
  // The decision part, in either layout (a step output's top-level keys read as its own).
  const verdict = readReviewerVerdict(output);
  if (verdict.decision !== 'rejected') return;
  const text = verdict.comments;
  if (text === null || text.trim() === '') return;
  try {
    await comments.create({
      activityRecordId: context.activityRecordId,
      changeRequestId: context.changeRequestId,
      authorType: 'agent',
      authorId: context.agentId,
      commentText: text,
    });
  } catch (error) {
    getLogger().error(
      { activityRecordId: context.activityRecordId, error },
      'engine.stepcomment.write_failed',
    );
  }
}

// An approved design review is the moment the design's proposals become
// real: its decisions become precedent (design-stage req §24) and its map
// proposal becomes policy files on the branch (architect-grooms-the-code-map
// Phase 4). Best-effort: a store that could not be written must never fail a
// review that was just approved. Returns what was written, for the host to
// commit alongside the verdict.
async function promoteProposals(
  persister: IArtifactPersister,
  spec: ActivitySpec,
  context: CrRunContext,
  output: StructuredOutput,
): Promise<AgentArtifact[]> {
  const trigger = {
    changeRequestId: context.changeRequestId,
    crNumber: context.crNumber,
    worktreePath: context.worktreePath,
    activityType: context.activityType,
    activityRole: spec.activityRole,
    outputData: output,
    date: context.today,
  };
  const written: AgentArtifact[] = [];
  try {
    const outcome = await promoteOnApproval(trigger);
    if (outcome.ran) {
      written.push(...outcome.artifacts);
      await writeArtifacts(persister, context, outcome.artifacts);
      getLogger().info(
        {
          activityRecordId: context.activityRecordId,
          accepted: outcome.acceptedIds,
          superseded: outcome.supersededIds,
          warnings: outcome.warnings,
        },
        'engine.decisions.promoted',
      );
    }
  } catch (error) {
    getLogger().warn(
      { activityRecordId: context.activityRecordId, error },
      'engine.decisions.promote_failed',
    );
  }
  try {
    const outcome = await promoteMapOnApproval(trigger);
    if (outcome.ran) {
      written.push(...outcome.artifacts);
      await writeArtifacts(persister, context, outcome.artifacts);
      getLogger().info(
        {
          activityRecordId: context.activityRecordId,
          added: outcome.addedIds,
          amended: outcome.amendedIds,
          warnings: outcome.warnings,
        },
        'engine.code_map.promoted',
      );
    }
  } catch (error) {
    getLogger().warn(
      { activityRecordId: context.activityRecordId, error },
      'engine.code_map.promote_failed',
    );
  }
  return written;
}

// ── Known facts (verified-review-cycle 10) ──────────────────────────────────

// The accepted facts a run is handed for its `doc_fact` claims: only a run whose contract states
// claims (a doer's adapter) needs them. Undefined: none, or no store.
async function knownFactsOfRun(
  port: KnownFactsEnginePort | undefined,
  contract: Pick<StructuredContract, 'reviewProtocol'>,
  context: CrRunContext,
  readOnly = false,
): Promise<ReadonlyMap<string, readonly KnownFactText[]> | undefined> {
  if (port === undefined || contract.reviewProtocol?.side !== 'doer') return undefined;
  return await port.forRun({
    readOnly,
    changeRequestId: context.changeRequestId,
    ...(context.repositoryId !== undefined && { repositoryId: context.repositoryId }),
    worktreePath: context.worktreePath,
  });
}

// The submit gate's observer of checked claims, when a known-fact store is wired.
function knownFactsObserverOf(
  ports: Pick<EnginePorts, 'knownFacts' | 'functionalAreaLists'>,
  context: CrRunContext,
): { onClaimsChecked?: (checked: readonly CheckedClaim[]) => Promise<void> } {
  if (ports.knownFacts === undefined) return {};
  return {
    onClaimsChecked: proposeRefutedFacts(ports.knownFacts, ports.functionalAreaLists, context),
  };
}

// A judged submission's refuted claims whose evidence is in a document (`isDocumentEvidenced`),
// proposed as known facts (10.1), the change request's areas the fallback for one the code map
// does not place. The port never throws.
function proposeRefutedFacts(
  port: KnownFactsEnginePort,
  lists: IFunctionalAreaListStore | undefined,
  context: CrRunContext,
): (checked: readonly CheckedClaim[]) => Promise<void> {
  return async (checked) => {
    const refutations: Refutation[] = checked.flatMap(({ claim, check }) =>
      check.outcome === 'refuted' ? [{ claim, evidence: check.evidence }] : [],
    );
    if (!refutations.some((refutation) => isDocumentEvidenced(refutation))) return;
    await port.propose({
      changeRequestId: context.changeRequestId,
      ...(context.repositoryId !== undefined && { repositoryId: context.repositoryId }),
      activityRecordId: context.activityRecordId,
      activityType: context.activityType,
      worktreePath: context.worktreePath,
      areas: await crAreasOfRun(lists, context),
      refutations: refutations.filter((refutation) => isDocumentEvidenced(refutation)),
    });
  };
}

// An approved design review hands the accepted known facts of the areas this change request
// touches to it (10.0): their `_rogo/facts/<area>.md` written on its branch in the approval's
// commit, the way a decision and a map proposal are. The port never throws.
async function handOffKnownFacts(
  ports: Pick<EnginePorts, 'persister' | 'knownFacts' | 'functionalAreaLists'>,
  spec: ActivitySpec,
  context: CrRunContext,
  output: StructuredOutput,
): Promise<AgentArtifact[]> {
  if (ports.knownFacts === undefined) return [];
  const trigger = {
    changeRequestId: context.changeRequestId,
    crNumber: context.crNumber,
    worktreePath: context.worktreePath,
    activityType: context.activityType,
    activityRole: spec.activityRole,
    outputData: output,
    date: context.today,
  };
  if (!approvedDesignReview(trigger)) return [];
  const artifacts = await ports.knownFacts.handOff({
    changeRequestId: context.changeRequestId,
    ...(context.repositoryId !== undefined && { repositoryId: context.repositoryId }),
    worktreePath: context.worktreePath,
    areas: await crAreasOfRun(ports.functionalAreaLists, context),
  });
  await writeArtifacts(ports.persister, context, artifacts);
  return artifacts;
}

// The change request's areas, as every reader takes them (`crFunctionalAreasOf`).
async function crAreasOfRun(
  lists: IFunctionalAreaListStore | undefined,
  context: CrRunContext,
): Promise<CrAreas | null> {
  const list = lists === undefined ? null : await lists.current(context.changeRequestId);
  return crFunctionalAreasOf(list, context.priorOutputs);
}

// The stages that revise a CR's functional area list on an accepted submit, by activity type.
const LIST_REVISERS: Readonly<Record<string, 'solution_architect' | 'detailed_design'>> = {
  solution_architect: 'solution_architect',
  detailed_design: 'detailed_design',
};

// An accepted submit's functional area list as the CR's next revision
// (_plans/mvp-rework/15-functional-domain-gates.md), only on a CR with a list that intake began
// (gated): a CR from before 15 keeps promotion on approval and is not revised. Then
// `assessment/areas.md`, the list's one document, is re-rendered from every revision. Fail-loud:
// a list the next stage's gate would read out of step with the design that was accepted is worse
// than a retried activity.
async function reviseFunctionalAreas<TPayload, TGateCtx>(
  ports: Pick<EnginePorts, 'persister' | 'functionalAreaLists'>,
  spec: ActivitySpec<TPayload, TGateCtx>,
  context: CrRunContext,
  payload: TPayload,
  gateContext: TGateCtx,
): Promise<AgentArtifact[]> {
  const list = spec.contract.functionalAreaListOf?.(payload, gateContext) ?? null;
  const revisedBy = LIST_REVISERS[context.activityType];
  const store = ports.functionalAreaLists;
  if (list === null || revisedBy === undefined || store === undefined) return [];
  const current = await store.current(context.changeRequestId);
  if (current?.gated !== true) return [];
  await reviseFunctionalAreaList(store, {
    changeRequestId: context.changeRequestId,
    entries: list.entries,
    dropped: list.dropped,
    revisedBy,
    activityRecordId: context.activityRecordId,
  });
  const document: AgentArtifact = {
    relativePath: `${crDocsDirRel(context.crNumber, context.crSlug)}/${FUNCTIONAL_AREA_LIST_DOC}`,
    content: renderFunctionalAreaList(await store.history(context.changeRequestId)),
    artifactType: 'assessment_doc',
  };
  await writeArtifacts(ports.persister, context, [document]);
  return [document];
}

// G3 — reviewer evidence-density metric: one line per review verdict so
// drift toward ungrounded "looks good" approvals is queryable.
function logReviewAssessment(
  context: CrRunContext,
  spec: ActivitySpec,
  output: StructuredOutput,
): void {
  if (spec.activityRole !== 'reviewer') return;
  // The verdict copy through the reader: a legacy record's `structuredVerdict`, one in the
  // delivery layout's payload; the decision part as the reader reads it.
  const read = readReviewerVerdict(output);
  const verdict = read.read.payloads.verdictOnly;
  const evidenceField =
    verdict !== null && typeof verdict === 'object'
      ? (verdict as { evidence?: unknown }).evidence
      : undefined;
  const evidence = Array.isArray(evidenceField) ? evidenceField.length : 0;
  // A panel run's line names its place, so a member's verdict is never read
  // as the step's (review-panels 3.7).
  const panel = auditPanelOf(context.panel);
  getLogger().info(
    {
      activityRecordId: context.activityRecordId,
      activityType: context.activityType,
      decision: read.decision,
      evidenceCount: evidence,
      ...(panel !== undefined && { panel }),
    },
    'agent.review.assessed',
  );
}

// `review.decided` (_plans/cr-retro/detailed-design.md §4, 1.4): every reviewer delivery, an
// agent's, a hosted session's or a person's committed verdict, beside the assessment line
// above. `by` names how it arrived, read off what the engine already holds: a context with no
// agent is a verdict committed from the person's editor (contract-finalize), a host with an
// owner dialogue is a hosted session someone steered, anything else ran unattended.
//
// The verdict's attestation counts ride on it (in-session-doer-validation 10.1): its rows
// confirmed, confirmed with no reason, disputed — and for a consolidator (`delivered.consolidation`)
// the members' disputes its own rows confirm, read through the contract as the disposition rule
// reads them.
function recordReviewDecided(
  audit: IAuditEmitter,
  context: CrRunContext,
  spec: ActivitySpec,
  output: StructuredOutput,
  host: ActivityHost,
  delivered: { payload: unknown; consolidation: Consolidation | undefined },
): void {
  if (spec.activityRole !== 'reviewer') return;
  const read = readReviewerVerdict(output);
  const decision = read.decision;
  if (decision === null) return;
  const verdict = asFields(read.read.payloads.verdictOnly);
  const comments = verdict['comments'] ?? read.comments;
  const reason = decision === 'rejected' ? nonEmptyText(comments) : null;
  const upstream = stampedAttestationRows(read);
  const producer = producerOf(upstream);
  const cycle = context.stepParameters['cycle'];
  try {
    audit.emit({
      type: 'review.decided',
      subject: auditSubjectOf(context),
      payload: {
        verdict: decision === 'approved' ? 'approve' : 'reject',
        by: deliveredBy(context, host),
        ...(typeof cycle === 'number' && Number.isInteger(cycle) && cycle > 0 && { cycle }),
        ...(producer !== null && { reviewedActivityType: producer }),
        commentCount: countOf(comments),
        evidenceCount: Array.isArray(verdict['evidence']) ? verdict['evidence'].length : 0,
        ...(reason !== null && { reason: systemText(reason) }),
        ...attestationsField(upstream, delivered),
      },
    });
  } catch (error) {
    // The record is a witness, never part of the review; a fact that could not be filed is a
    // line (failure-logging 4.6).
    getLogger().warn(
      {
        err: error,
        fact: 'review.decided',
        changeRequestId: context.changeRequestId,
        activityRecordId: context.activityRecordId,
      },
      'engine.audit.emit_failed',
    );
  }
}

function attestationsField(
  upstream: unknown,
  delivered: { payload: unknown; consolidation: Consolidation | undefined },
): { attestations?: NonNullable<ReturnType<typeof attestationCountsOf>> } {
  const { consolidation, payload } = delivered;
  const counts = attestationCountsOf(
    upstream,
    consolidation === undefined ? undefined : { consolidation, payload },
  );
  return counts === null ? {} : { attestations: counts };
}

function deliveredBy(
  context: CrRunContext,
  host: ActivityHost,
): 'committed' | 'headless' | 'hosted_session' {
  if (context.agentId === null) return 'committed';
  return host.ownerDialogue === undefined ? 'headless' : 'hosted_session';
}

function asFields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function nonEmptyText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

// A review's comments are a list on the structured reviews and one text on the older ones.
function countOf(comments: unknown): number {
  if (Array.isArray(comments)) return comments.length;
  return nonEmptyText(comments) === null ? 0 : 1;
}

// The producer a review attested, read off its attestation rows; absent when it attested none.
function producerOf(upstream: unknown): string | null {
  if (!Array.isArray(upstream)) return null;
  const type = asFields(upstream[0])['activityType'];
  // A phase's producer is attested under its phase-scoped key (`developer@phase-2`); the
  // reviewed activity is its type.
  return typeof type === 'string' && type !== '' ? priorOutputTypeOf(type) : null;
}

function invalid(cause: 'schema' | 'gate', message: string): EngineOutcome {
  return { delivered: false, reason: 'invalid', cause, message, diagnostics: '' };
}

// ── A panel consolidator's disposition (_plans/review-panels.md 3.5) ────────

type DispositionJudgement =
  | { ok: true; panel: { role: 'consolidator'; disposition: Disposition } }
  // `reason` is what the audit decision records, `message` what the outcome
  // says after the contract id.
  | { ok: false; cause: 'schema' | 'gate'; reason: string; message: string };

// The disposition the draft kept beside the submission — the submit gate's,
// or a canned run's — held to the same schema and rule the submit gate held it
// to. None kept reads as none given, which the rule refuses whenever a member
// raised something it must answer for.
function judgeDisposition(
  consolidation: Consolidation,
  state: { panelDisposition?(): unknown },
  payload: unknown,
  output: StructuredOutput,
): DispositionJudgement {
  const parsed = parseDisposition(state.panelDisposition?.());
  if (!parsed.success) {
    const reason = schemaIssuesOf(parsed.issues, REFUSED_ISSUES);
    return {
      ok: false,
      cause: 'schema',
      reason,
      message: `the consolidator's disposition fails its schema — ${reason}`,
    };
  }
  const refusal = dispositionRefusal(
    consolidation,
    { payload, rejected: readReviewerVerdict(output).decision === 'rejected' },
    parsed.data,
  );
  if (refusal !== null) {
    return {
      ok: false,
      cause: 'gate',
      reason: refusal,
      message: `the consolidator's disposition fails its rule — ${refusal}`,
    };
  }
  return { ok: true, panel: { role: 'consolidator', disposition: parsed.data } };
}

// ── The audit fact of a validation ──────────────────────────────────────────

type GateDecision = Omit<
  Extract<AuditEventInput, { type: 'gate.decided' }>['payload'],
  'contractId'
>;

// Whose run a fact is about. A CR's activity is named by its CR, record and
// phase, as it always was; a feature's run by its owner, where it has no CR
// and no record to name.
function auditSubjectOf(context: RunContext): AuditSubject {
  if (isFeatureRun(context)) {
    return {
      ownerFeature: context.owner.feature,
      ownerId: context.owner.id,
      activityType: context.activityType,
    };
  }
  // A panel run's facts name its place on the panel (review-panels 5.3):
  // `gate.decided`, `submit.rejected` and `review.decided` alike.
  const panel = auditPanelOf(context.panel);
  return {
    changeRequestId: context.changeRequestId,
    activityRecordId: context.activityRecordId,
    activityType: context.activityType,
    ...(context.phaseId !== null && { phaseId: context.phaseId }),
    ...(panel !== undefined && { panel }),
  };
}

function recordDecision(
  audit: IAuditEmitter,
  context: RunContext,
  contract: Pick<StructuredContract, 'id'>,
  decision: GateDecision,
): void {
  audit.emit({
    type: 'gate.decided',
    subject: auditSubjectOf(context),
    payload: { contractId: contract.id, ...decision },
  });
  // The delivery's round as a log line too (run-logging 6.1), beside each submit tool round's
  // (`build-config.ts`): the audit fact is hidden from every `pnpm logs` command but `audit`.
  if (decision.decision === 'allow') {
    getLogger().info(
      { contractId: contract.id, stage: 'delivery', decision: 'accepted' },
      'contract.submit.decided',
    );
  } else {
    getLogger().warn(
      {
        contractId: contract.id,
        stage: 'delivery',
        decision: 'refused',
        kind: decision.denyKind,
        reason: failureEvidence(decision.reason),
      },
      'contract.submit.decided',
    );
  }
}

type SubmitRejectedPayloadInput = Omit<
  Extract<AuditEventInput, { type: 'submit.rejected' }>['payload'],
  'contractId' | 'submitTool'
>;

function recordSubmitRejected(
  audit: IAuditEmitter,
  context: RunContext,
  contract: Pick<StructuredContract, 'id' | 'submitTool'>,
  payload: SubmitRejectedPayloadInput,
): void {
  audit.emit({
    type: 'submit.rejected',
    subject: auditSubjectOf(context),
    payload: { contractId: contract.id, submitTool: contract.submitTool, ...payload },
  });
}

// `ready_check.completed` and one `obligation.judged` per judge round, from the run's validation
// record at delivery (in-session-doer-validation 10.1). The delivered answers the judge reads say
// whether a call was fixed. A witness: a fact that cannot be built or emitted never fails the
// delivery.
function recordValidation<TPayload, TGateCtx>(
  audit: IAuditEmitter,
  context: RunContext,
  contract: Pick<StructuredContract<TPayload, TGateCtx>, 'id' | 'answersObligations'>,
  run: { record: ValidationRecord; payload: TPayload; judgedContext: TGateCtx },
): void {
  try {
    const subject = auditSubjectOf(context);
    const ready = readyCheckCompletedOf(contract.id, run.record, run.payload);
    if (ready !== null) audit.emit({ type: 'ready_check.completed', subject, payload: ready });
    const answering = contract.answersObligations;
    const delivered =
      answering === undefined
        ? undefined
        : judgedAnswersOf(answering, run.payload, run.judgedContext);
    for (const round of obligationJudgedOf(contract.id, run.record, delivered)) {
      audit.emit({ type: 'obligation.judged', subject, payload: round });
    }
  } catch (error) {
    getLogger().warn(
      {
        activityType: context.activityType,
        contractId: contract.id,
        err: error,
      },
      'audit: validation facts not recorded',
    );
  }
}

// The code a host refusal is recorded under: the engine never saw the payload,
// so no rule of the contract's can be named — only that the host refused it.
const HOST_REFUSED_CODE = 'host_refused';

// One event per refusal the engine never saw. Only the LAST message is known —
// the host SDK returns the refusal to the model and keeps no list — so every
// event in the batch carries it rather than pretending to per-attempt detail.
function recordHostRejections(
  audit: IAuditEmitter,
  context: RunContext,
  contract: Pick<StructuredContract, 'id' | 'submitTool'>,
  counts: { rejectedTotal: number; engineRejections: number; lastRejection: string | undefined },
): void {
  const hostRejections = counts.rejectedTotal - counts.engineRejections;
  if (hostRejections <= 0) return;
  for (let index = 0; index < hostRejections; index += 1) {
    recordSubmitRejected(audit, context, contract, {
      layer: 'host',
      kind: 'schema',
      attempt: counts.engineRejections + index + 1,
      issues: [],
      codes: [HOST_REFUSED_CODE],
      ...(counts.lastRejection !== undefined && { reason: counts.lastRejection }),
    });
  }
}

// A reviewer's stamped attestation rows (`attestations.upstreamConformance`), through the reader;
// undefined when it stamped none (rows only its payload holds are no stamped rows).
function stampedAttestationRows(
  read: ReturnType<typeof readReviewerVerdict>,
): readonly unknown[] | undefined {
  return read.read.upstreamConformanceSource === 'stamped'
    ? read.attestations.upstreamConformance
    : undefined;
}

// The conformance rows a contract hoisted onto its output, each stamped
// `verified` by the rule (`stampDocumentVerification`). A contract without
// documents hoists none. The engine never looks inside a row beyond its
// shape — the gate context is opaque to it.
// The attestation rows a review hoisted (audit-pipeline Phase 7) — the
// reviewer's word on the producer's rows, copied the same way.
function attestationRowsOf(output: StructuredOutput): AuditUpstreamConformance[] {
  const rows = stampedAttestationRows(readReviewerVerdict(output));
  if (rows === undefined) return [];
  const parsed = z.array(auditUpstreamConformanceSchema).safeParse(rows);
  return parsed.success ? parsed.data : [];
}

// The producer claims a reviewer owed nothing for, because it was not shown
// their documents (review-gate-robustness 4b).
function claimsNotDeliveredOf(output: StructuredOutput): AuditClaimNotDelivered[] {
  const rows = readReviewerVerdict(output).attestations.claimsNotDelivered;
  const parsed = z.array(auditClaimNotDeliveredSchema).safeParse(rows);
  return parsed.success ? parsed.data : [];
}

// The digests of the obligation lists a doer answered and a reviewer attested (7.4), as the
// output stamped them (`outputOf`), read through the reader: the ledger as stored, the attested
// digests where it stamped any (it stamps them only when there are some, `obligations.ts`).
function ledgerDigestsOf(output: StructuredOutput): {
  ledgerDigest?: string;
  attestedLedgers?: Record<string, string>;
} {
  const ledger = asFields(readDoerDelivery(output).obligations.storedLedger);
  const digest = ledger['digest'];
  const stamped = readReviewerVerdict(output).attestations.attestedLedgers;
  const attested = z
    .record(z.string(), z.string())
    .safeParse(Object.keys(stamped).length > 0 ? stamped : undefined);
  return {
    ...(typeof digest === 'string' && { ledgerDigest: digest }),
    ...(attested.success && { attestedLedgers: attested.data }),
  };
}

// The rows a record stamped, through the reader: its `documentConformance` part as stored (rows
// only its payload holds are no stamped rows).
function conformanceRowsOf(output: StructuredOutput): AuditDocumentConformance[] {
  const delivery = readDoerDelivery(output);
  const rows =
    delivery.read.documentConformanceSource === 'stamped' ? delivery.documentConformance : [];
  if (rows.length === 0) return [];
  const parsed = z.array(auditDocumentConformanceSchema).safeParse(rows);
  return parsed.success ? parsed.data : [];
}

// No submit call means no deliverable — whether the model chatted instead or
// ran out of turns. The message the failed record carries.
//
// Named after the activity that ACTUALLY ran, not the contract's canonical
// one: a contract `alsoServes` its siblings (one design-review contract serves
// l1/l2/l3, and served the retired security/ops/cost lenses), so
// `contract.activityType` told an operator debugging a failed
// `design_review_security` that `design_review_l1` had failed — a step that
// never ran in that cycle.
function noSubmitMessage(
  activityType: string,
  contract: Pick<StructuredContract, 'submitTool'>,
  reason: NoSubmitReason,
  submits: SubmitEvidence,
  followUps: number,
): string {
  const told = followUpsNote(followUps);
  return `${noSubmitCause(activityType, contract, reason, submits)}${told}`;
}

// A run that was told what was missing and still did not deliver failed a
// different way from one that was never told — the retry costs the same, the
// cure does not.
function followUpsNote(followUps: number): string {
  if (followUps === 0) return '';
  return ` (after ${String(followUps)} follow-up${followUps === 1 ? '' : 's'})`;
}

function noSubmitCause(
  activityType: string,
  contract: Pick<StructuredContract, 'submitTool'>,
  reason: NoSubmitReason,
  submits: SubmitEvidence,
): string {
  if (reason === 'stepped_in') {
    return `${activityType}: a person stepped in; the run stopped before calling ${contract.submitTool}`;
  }
  if (reason === 'asked') {
    return `${activityType}: the run asked the person and waits for the answer before calling ${contract.submitTool}`;
  }
  // The one stop with a submit accepted: "before calling" would be false, and a refusal count
  // would name the wrong cause. The repeated finding is the diagnostics.
  if (reason === 'gate_defect')
    return `${activityType}: the same carried item was refused three times; the submit check must be fixed`;
  if (reason === 'no_progress') {
    return (
      `${activityType}: ${contract.submitTool} was accepted, then the same payload kept drawing ` +
      `the same finding — the run made no progress, so it was stopped and nothing was delivered.`
    );
  }
  // Cause first, ceiling second. "before calling submit_design" was FALSE on
  // both runs this was written from — the tool had been called 17 times and 4
  // times, and every call was refused. A message that names the ceiling and
  // omits the refusals sends the reader looking for a budget to raise.
  const cause = describeSubmits(submits);
  if (cause !== null) {
    return `${activityType}: ${cause} (stopped on ${stopWord(reason)})`;
  }
  if (reason === 'rejected_submits') {
    return (
      `${activityType}: ${contract.submitTool} was refused too many times in a row — ` +
      `the payload and the contract disagree, and a bigger budget only buys more refusals.`
    );
  }
  if (reason === 'max_turns') {
    return `${activityType} hit maxTurns before calling ${contract.submitTool}`;
  }
  // `budget` is the port's name for any ceiling that is NOT turns, and two
  // harnesses reach it by different roads: Claude Code stops on `maxBudgetUsd`
  // (`error_max_budget_usd`), dsh stops on `max_tokens`. Naming the USD one
  // blamed a cap that does not exist on a dsh run — dsh is `usdMetered: false`
  // and the profile catalog refuses a USD budget on it — so an operator read
  // "hit maxBudgetUsd" and went looking for a spend limit to raise.
  if (reason === 'budget') {
    return `${activityType} hit a budget cap (spend or tokens) before calling ${contract.submitTool}`;
  }
  return (
    `${activityType} finished without calling ${contract.submitTool} — ` +
    `the submit tool call IS the deliverable, prose is not.`
  );
}

function stopWord(reason: NoSubmitReason): string {
  if (reason === 'max_turns') return 'maxTurns';
  if (reason === 'budget') return 'a budget cap (spend or tokens)';
  // The one stop reason that is an answer rather than a symptom: Rogo ended
  // the run because the deliverable kept being refused. Raising a cap here is
  // exactly the wrong response, so the message says so instead of naming one.
  if (reason === 'rejected_submits') return 'the rejected-submit ceiling';
  if (reason === 'gate_defect') return 'a defect in the submit check';
  // Like the refusals: an answer, not a cap to raise.
  if (reason === 'no_progress') return 'no progress (the same payload drew the same finding)';
  if (reason === 'stepped_in') return 'a person stepping in';
  if (reason === 'asked') return 'an ask to the person';
  return 'the run ending';
}

// The repo's compiled functional-area ids, when it has a map. Undefined (no
// map at all, `format: 'none'`) means "skip the area rules" — the precedent
// the intake gate set. A map that declares nothing, or is malformed or
// unreadable, is never that permissive state: it gives [] (only `unmapped`
// passes). Former ids are listed: an old id is still known
// (_plans/functional-areas/functional-area-hierarchy.md, steps 2.2 and 2.4).
// The working tree's files (model-step-tools 5.6), listed once on first read.
function workingFiles(root: string): () => Promise<readonly string[]> {
  let listed: Promise<string[]> | null = null;
  return () => {
    listed ??= listRepoFiles(root);
    return listed;
  };
}

async function readKnownAreaIds(worktreePath: string): Promise<string[] | undefined> {
  return knownAreaIds(await compileAreaIndex(worktreePath));
}

function upstreamReadOfRun(context: RunContext) {
  return isFeatureRun(context) ? undefined : context.upstreamRead;
}

async function needsSubmission(recorded: unknown, workChanged: () => Promise<boolean>) {
  return recorded === undefined || (await workChanged());
}

function boundWorkOf(contract: object, state: DraftStateView): unknown {
  const submitted = state.submitted();
  if ('selfReview' in contract) return submitted;
  return 'revises' in contract ? reviewRevisionOf(submitted) : undefined;
}

async function workChangedOf(
  workTree: EnginePorts['workTree'],
  context: RunContext,
  state: DraftStateView,
  submitted: unknown,
): Promise<boolean> {
  if (submitted === undefined || isFeatureRun(context)) return false;
  const record = state.validationRecord?.();
  if (workTree === undefined || boundStateOf(record, submitted) === null) return false;
  const treeNow = await workTree.treeOf(context.worktreePath, context.crDocsDir);
  return workChangedSinceAccepted(record, submitted, treeNow);
}

// Delivery and person controls must not mistake an accepted partial for a final payload.
function finalSubmission(state: {
  submitted(): unknown;
  budgetContinuation?(): unknown;
  finalDeliverable?(): unknown;
}): unknown {
  return state.budgetContinuation?.() === undefined
    ? state.submitted()
    : state.finalDeliverable?.();
}

async function continuationDraft(
  output: Record<string, unknown>,
  context: CrRunContext,
): Promise<Record<string, unknown>> {
  const checkpoint = output['budgetContinuationCheckpoint'];
  if (checkpoint === undefined || checkpoint === null) return output;
  if (context.budgetContinuations === undefined)
    throw new BudgetContinuationStateError('Continuation checkpoint delegate is unavailable');
  const { ref } = budgetContinuationCheckpointSchema.parse(checkpoint);
  const snapshot = await context.budgetContinuations.delegate.loadCheckpoint(
    ref,
    context.budgetContinuations.owner,
  );
  return snapshot.draft;
}

function progressOnly(draft: Record<string, unknown>): Record<string, unknown> {
  // An authorized new record carries facts, not the previous record's execution authority.
  parsedBudgetContinuation(draft['budgetContinuation']);
  const copy = { ...draft };
  delete copy['budgetContinuation'];
  delete copy['budgetContinuationCheckpoint'];
  delete copy['submitted'];
  return copy;
}

// What the engine delivers: the draft's submission, or the payload a host handed over — nothing
// for a run the host stopped for making no progress, though the draft holds its accepted payload
// (one-citation-reader-and-shared-helpers 1.4).
function deliverableOf(state: DraftStateView, submission: Submission): unknown {
  if (submission.reason === 'no_progress') return undefined;
  return submittedForDelivery(state, submission.payload);
}

function submittedForDelivery(state: DraftStateView, supplied: unknown): unknown {
  return state.budgetContinuation?.() === undefined
    ? (state.submitted() ?? supplied)
    : finalSubmission(state);
}
// A budget continuation's final delivery: what the run state keeps (`budgetContinuation`) and the
// record's own keys beside it — the contract, the submission and the tool calls of the whole run.
function finalContinuationFields(
  state: DraftStateView,
  contractId: string,
  payload: unknown,
): { budgetContinuation: Record<string, unknown>; record: Record<string, unknown> } | null {
  const continuation = state.budgetContinuation?.();
  if (continuation === undefined) return null;
  return {
    budgetContinuation: continuation as unknown as Record<string, unknown>,
    record: { contractId, submitted: payload, toolCalls: state.toolCalls() },
  };
}

function noSubmissionReferences(
  submission: Submission,
): Pick<Submission, 'asked' | 'budgetContinuationStop'> {
  return {
    ...(submission.asked === undefined ? {} : { asked: submission.asked }),
    ...(submission.budgetContinuationStop === undefined
      ? {}
      : { budgetContinuationStop: submission.budgetContinuationStop }),
  };
}

// ── The record's parts the engine writes (plan-review-on-the-shared-doer-reviewer-base 2.6) ──
//
// A level's doer and reviewer records are in the delivery layout (`doer-reviewer/delivery.ts`):
// the engine writes its parts through the writer — `run` (panel, validation record, budget
// continuation, degraded), `delivered.documents`, `revise`, the identity of the run, its `upstream`
// (Phase 3) and a reviewer's `reviewed` (Phase 4). A step-output contract's record
// (triage, intake, merge resolution) keeps the flat shape it always had.

// The revise input a run's draft starts with: under the doer's `revise` part for a level's record,
// the flat key for any other.
function reviseInputOf(
  contractId: string,
  failedList: readonly FailedEntryRecord[],
): Record<string, unknown> {
  return deliveryExtensionOf(contractId) === undefined
    ? { reviseFailedList: failedList }
    : { revise: { failedList: [...failedList] } };
}

// The output with the run's state: under `run` for a level's record, at the top level for any
// other; the record's own keys (a continuation's submission and tool calls) beside it either way.
async function obtainOrRecover(
  host: ActivityHost,
  input: ObtainInput,
  recorded: unknown,
  workChanged: () => Promise<boolean>,
): Promise<Submission> {
  return (await needsSubmission(recorded, workChanged))
    ? host.obtainSubmission(input)
    : retainedSubmission(host, input, recorded);
}

async function retainedSubmission(
  host: ActivityHost,
  input: ObtainInput,
  payload: unknown,
): Promise<Submission> {
  const handoff = input.completion?.handoff;
  if (handoff === undefined) return { payload, degraded: false };
  return host.revalidateSubmission === undefined
    ? { payload, degraded: false, completionHandoff: handoff }
    : await host.revalidateSubmission(input, payload);
}

function completionAfterSubmission(
  saved: CompletionPart | undefined,
  submission: Submission,
  completed?: CompletionSubmissionResult,
): CompletionPart | undefined {
  const retained = submission.completionRevalidated === true ? undefined : saved?.handoff;
  const handoff =
    completed?.completionRevalidated === true
      ? completed.completionHandoff
      : (completed?.completionHandoff ?? submission.completionHandoff ?? retained);
  if (saved === undefined && handoff === undefined) return undefined;
  const assessments = new Map(
    (saved?.assessments ?? []).map((entry) => [entry.inputDigest, entry]),
  );
  if (handoff !== undefined) assessments.set(handoff.assessment.inputDigest, handoff.assessment);
  const verification = saved?.sourceAssessments?.find(
    (pointer) => pointer.source === 'verification',
  );
  return {
    ...(saved?.externalSourceAssessments === undefined
      ? {}
      : { externalSourceAssessments: saved.externalSourceAssessments }),
    assessments: [...assessments.values()],
    ...(verification === undefined
      ? {}
      : { current: verification.inputDigest, sourceAssessments: [verification] }),
    ...(handoff !== undefined && { handoff }),
  };
}

function withCompletion(output: StructuredOutput, completion: CompletionPart): StructuredOutput {
  if (!isLevelRecord(output))
    throw new Error('A completion assessment requires a declared delivery record');
  return recordCompletion(output, completion);
}

function withRunState(
  output: StructuredOutput,
  run: RunPart,
  record: Record<string, unknown> = {},
): StructuredOutput {
  if (isLevelRecord(output)) {
    return { ...amendDelivery(output, Object.keys(run).length === 0 ? {} : { run }), ...record };
  }
  // A step output keeps the run's state at its top level, each key as it holds it.
  return { ...output, ...run, ...record } as StepOutputRecord;
}

// The identity of a CR run's record: its record, its activity, its step, its phase and its cycle —
// the framework's to fill, never the contract's (its level the contract's declaration gave the
// writer, `deliveryContract`).
function identityOfRun(context: CrRunContext): Omit<DeliveryIdentityRecord, 'side'> {
  // The step parameter, else the step key's own (`<stepId>/cycle-<n>`, a phase's behind
  // `phase:<id>/`).
  const told = context.stepParameters['cycle'];
  const cycle =
    typeof told === 'number' && Number.isInteger(told) && told > 0
      ? told
      : parseStepKey(context.stepKey.split('/').slice(-2).join('/'))?.cycle;
  return {
    recordId: context.activityRecordId,
    activityType: context.activityType,
    stepKey: context.stepKey,
    phaseId: context.phaseId,
    ...(cycle !== undefined && { cycle }),
  };
}

// What a run delivered, on its output: the documents written, whether it ran degraded, a revise's
// plan-sourced failed list and — for a level's record — the run's identity and the ancestors it
// was built on, by id (`upstream`, plan-review-on-the-shared-doer-reviewer-base 3.2: a doer's
// `upstream`, a reviewer's `reviewed.upstream`; `[]` for a run told none), and a reviewer's
// `reviewed`: the delivery it judged, its record id and `delivered` digest (4.3) — null where it
// judged none (outside a gate, the final review's first round). A step output keeps its flat keys,
// a reviewer's payload copied under `structuredVerdict` as before.
function deliveredOutput(
  hoisted: StructuredOutput,
  run: {
    written: string[];
    degraded: boolean;
    revised: readonly FailedEntryRecord[];
    findingProtocol?: 2;
    identity?: Omit<DeliveryIdentityRecord, 'side'>;
    upstream?: readonly UpstreamRef[];
    // A reviewer's `reviewed` part (4.3); absent: nulls (a run outside a gate, a feature's).
    reviewed?: ReviewedPart;
    reviewerPayload?: unknown;
  },
): StructuredOutput {
  if (!inDeliveryLayout(hoisted)) return amendStepOutput(hoisted, run) as StructuredOutput;
  const doer = deliverySideOf(hoisted) === 'doer';
  return amendDelivery(hoisted, {
    ...(run.identity !== undefined && { identity: run.identity }),
    ...runReferencesAmendment(hoisted, run),
    delivered: { documents: run.written },
    run: {
      degraded: run.degraded,
      ...(run.findingProtocol === 2 && { findingProtocol: run.findingProtocol }),
    },
    ...(doer && run.revised.length > 0 && { revise: { failedList: run.revised } }),
  });
}

// The contracts retain their source-selection owner. The framework exposes only the selected
// prepared part and its already-built common-check assessment; it performs no reassessment.
function preparedCompletionText<P, C>(contract: StructuredContract<P, C>, context: C): string {
  const declared = contract.preparedCompletion?.(context);
  const common = preparedRecordedCompletion(context);
  const parts = [
    declared,
    ...(common === null ? [] : [{ assessments: [common], current: common.inputDigest }]),
  ];
  const rendered = [
    ...new Set(
      parts.flatMap((completion) =>
        completion === undefined ? [] : [renderSavedCompletion(savedCompletionOf({ completion }))],
      ),
    ),
  ].filter(Boolean);
  return rendered.length === 0
    ? ''
    : `\n\n## Prepared completion\n\nThe submit gate applies these prepared mandatory conditions in addition to your independent domain review. A system condition does not require an invented domain finding or obligation.\n\n${rendered.join('\n\n')}`;
}

async function submittedRevision(
  spec: RunSpec,
  submitted: unknown,
  degraded: boolean,
  run: { state: DraftStateView; workChanged: () => Promise<boolean> },
): Promise<EngineOutcome | null> {
  if (!('reviewAndDo' in spec)) return null;
  const revision = reviewRevisionOf(submitted);
  if (revision === undefined) return null;
  if (await run.workChanged())
    return invalid('gate', unreportedWorkMessage(spec.contract.submitTool));
  const validation = closedValidationOf(run.state);
  return {
    delivered: true,
    artifacts: [],
    degraded,
    output: {
      ...reviewRevisionRecord(spec.contract.id, revision),
      ...(validation !== undefined && { [VALIDATION_RECORD_KEY]: validation.record }),
    },
  };
}
