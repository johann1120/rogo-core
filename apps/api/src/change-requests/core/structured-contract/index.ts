// Public surface of the structured-contract mechanism (machinery §1).

// The step-output shape of a contract that is no level's doer or reviewer (plan-review-on-the-
// shared-doer-reviewer-base 2.6), for a feature's contract that reaches the engine only here.
export { stepOutputContract } from '../doer-reviewer/contract.js';
export { writeStepOutput } from '../doer-reviewer/delivery.js';
export type {
  ComposeContractSessionInput,
  ComposedContractSession,
  ComposeFeatureSessionInput,
  SubmitGateContract,
  SubmitToolDraftTarget,
} from './build-config.js';
export {
  buildSubmitTool,
  composeContractSession,
  composeFeatureSession,
  denialReason,
  evaluateSubmission,
  gateSubmit,
  judgedGateContext,
  warnOnRetryLoop,
} from './build-config.js';
export {
  BASE_COMPLETION_CHECKS,
  LastSubmitAcceptedCheck,
  SubmitBeforeDeadlineCheck,
  SubmitBeforeTurnCapCheck,
  SubmitCalledCheck,
} from './completion/base-checks.js';
export type {
  AsyncCompletionCheck,
  CompletionCheck,
  CompletionCheckSet,
  CompletionContext,
  CompletionFinding,
  CompletionLimitsContext,
  CompletionRun,
  CompletionTrigger,
  CompletionWorkspace,
  IoCheckRun,
  IssuedQuestion,
  ScriptRun,
} from './completion/completion-check.js';
export {
  CompletionCheckBlockedError,
  completionLimits,
  DEFAULT_IO_CHECK_TIMEOUT_MS,
  DEFAULT_TRIGGERS,
  fixUpFollowUpBound,
  onceFollowUpBound,
} from './completion/completion-check.js';
export {
  DOCUMENT_SCRIPTS_CHECK_ID,
  documentScriptCheckOf,
} from './completion/document-script-check.js';
export type {
  ReadyForReviewCapable,
  RunBoundCompletionCheck,
} from './completion/ready-for-review.js';
export {
  activityCompletionChecks,
  activityIoCompletionChecks,
  namedSymbolsIn,
  READY_FOR_REVIEW_CHECK_ID,
  readyForReviewCheckOf,
  readyForReviewSide,
} from './completion/ready-for-review.js';
export type { RoleCompletionChecks } from './completion/role-checks.js';
export { ROLE_COMPLETION_CHECKS } from './completion/role-checks.js';
export type { CompletionLayers, UnavailableCheck } from './completion/verifier.js';
export { CompletionVerifier } from './completion/verifier.js';
export type {
  ContractBase,
  ContractRunFacts,
  ContractScenario,
  ContractSessionConfig,
  ContractToolCall,
  ContractToolsInput,
  DraftReader,
  DraftStateView,
  DraftWriter,
  FeatureContract,
  FeatureGateContextInput,
  FeatureRenderContext,
  FeatureToolsInput,
  GateContextInput,
  NullPrepareRun,
  NullRevisionRun,
  PromptBriefPanelSeat,
  PromptBriefRun,
  RenderContext,
  RunWorkspace,
  StructuredContract,
  StructuredOutput,
} from './contract.js';
export {
  CONTRACT_SCENARIOS,
  isContractScenario,
  scenarioFor,
  toolWireName,
} from './contract.js';
export { DraftState, STRUCTURED_DRAFT_SHAPE, structuredDraftSchema } from './draft-state.js';
export type {
  AcceptedCompletionInput,
  ActivityEngine,
  ActivityHost,
  ActivitySpec,
  CompletionSubmissionResult,
  CrRunContext,
  EngineOutcome,
  EnginePorts,
  EngineRunContext,
  FeatureRunContext,
  FeatureSpec,
  ObtainInput,
  OwnerDialogue,
  PersonAskPorts,
  PreparedRun,
  RunContext,
  RunSpec,
  Submission,
} from './engine.js';
export {
  createEngine,
  createFinalizeHost,
  createNullHost,
  isFeatureRun,
  OWNER_DIALOGUE_TOOL,
  outputSchemaSection,
  RunKindMismatchError,
} from './engine.js';
export type { ReadFrozenSettings } from './for-run.js';
export { contractForRun } from './for-run.js';
export type { GateFinding } from './gate-findings.js';
export type {
  AnswersObligations,
  AttestsObligations,
  GateRefusal,
  JudgedContract,
  LedgerCapable,
} from './obligations.js';
export {
  judgeGate,
  obligationGateFindings,
  outputOf,
  withAttestedDocumentIds,
} from './obligations.js';
export type {
  ConsolidateMode,
  PanelAttestation,
  PanelItem,
  PanelItemRank,
  PanelMemberOutput,
} from './panel/consolidate-mode.js';
export {
  type DisagreedClaimsRun,
  verifyDisagreedClaims,
} from './panel/disagreed-claim-verdicts.js';
export type {
  Consolidation,
  Disposition,
  DispositionAttestationEntry,
  DispositionEntry,
  DispositionFindingEntry,
  MemberItems,
} from './panel/disposition.js';
export {
  cannedDisposition,
  consolidationOf,
  DISPOSITION_FIELD,
  dispositionAttestationEntrySchema,
  dispositionEntrySchema,
  dispositionFindingEntrySchema,
  dispositionRefusal,
  dispositionSchema,
  parseDisposition,
  splitDisposition,
} from './panel/disposition.js';
export type {
  ClaimGroup,
  ClaimGroupStatus,
  ClaimStatement,
  MemberClaims,
} from './panel/member-claims.js';
export {
  claimGroupsOf,
  claimItemsOf,
  claimKey,
  disagreedClaimsOf,
} from './panel/member-claims.js';
export {
  memberOutputOf,
  panelMemberClaims,
  panelMembersSection,
} from './panel/members-section.js';
export type {
  DetailedDesignFileFact,
  IntakeRequirements,
  PriorOutputs,
  ReviewCondition,
} from './prior-outputs.js';
export {
  designDerivedIds,
  designProposedAreas,
  designRiskIds,
  designTriageFacts,
  detailedDesignAreas,
  detailedDesignFiles,
  hoistedIds,
  intakeRequirementIds,
  priorField,
  priorPayload,
  readIntakeRequirements,
  requirementUniverse,
  reviewConditions,
  unknownRequirementIds,
} from './prior-outputs.js';
export { CUT_MARKER, cutJoined, cutProse } from './prose-cut.js';
export { READ_ONLY_DISALLOWED_TOOLS } from './read-only-tools.js';
export {
  contractAnswersObligations,
  contractAttestsCode,
  contractAttestsObligations,
  contractPromptBrief,
  getFeatureContract,
  getStructuredContract,
  listStructuredContracts,
  registerFeatureContract,
  registerStructuredContract,
  resetFeatureContracts,
  resetStructuredContracts,
} from './registry.js';
export type { ShapeRepair, ShapeRepairKind, ShapeRepairResult } from './shape-repair.js';
export { repairShape } from './shape-repair.js';
export { judgeSubmission } from './submission-judgement.js';
export type {
  ClaimVerdictEntry,
  DeliveredJudgement,
  DeliveredValidation,
  FollowUpBoundKind,
  JudgedEntry,
  JudgeResult,
  ValidationRecord,
  ValidationRecordStore,
} from './validation-record.js';
export {
  createValidationRecordStore,
  nextJudgeRound,
  parseValidationRecord,
  VALIDATION_OUTPUT_KEY,
  VALIDATION_RECORD_KEY,
  withClaimExchange,
  withCompletionUnavailable,
  withDroppedFollowUp,
  withExchangeDropped,
  withExchangeSent,
  withReadyQuestions,
  withRepoCheck,
} from './validation-record.js';
export type { WorktreeFileRead } from './worktree-read.js';
export { readWorktreeFiles } from './worktree-read.js';
export { DEVELOPER_TOOLS } from './write-tools.js';
