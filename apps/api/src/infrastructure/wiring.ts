import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { ATTACHMENT_MAX_PER_OWNER, productIdeaSchema } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { Client, Connection } from '@temporalio/client';
import { Redis } from 'ioredis';
import { globalAgentFor } from '../agent-execution/core/assignments/global-agent.js';
import {
  chainForScope,
  resolveAgentForCustomer,
} from '../agent-execution/core/assignments/resolve-effective-for-scope.js';
import { AskService, registerAskService } from '../agent-execution/core/assist/AskService.js';
import {
  ASSIST_ACTIVITY,
  ASSIST_FEATURE,
  ASSIST_LEGACY_FEATURE,
} from '../agent-execution/core/assist/feature.js';
import { askableCustomers, plainAskStart } from '../agent-execution/core/assist/plain.js';
import {
  askAttachmentCustomer,
  buildAssistPurpose,
} from '../agent-execution/core/assist/purpose.js';
import { registerSiteAskReads } from '../agent-execution/core/assist/site-ask-reads.js';
import { SiteConversationAnnouncer } from '../agent-execution/core/assist/site-conversation-events.js';
import {
  registerSiteConversations,
  siteConversationsFromPorts,
} from '../agent-execution/core/assist/site-conversations.js';
import {
  filesOf,
  registerSiteFiles,
  siteFilesFromPorts,
} from '../agent-execution/core/assist/site-files.js';
import { sitePrimerFromPorts } from '../agent-execution/core/assist/site-primer.js';
import { AskStarts } from '../agent-execution/core/assist/starts.js';
import {
  ConversationAccessService,
  purposeJoinRule,
} from '../agent-execution/core/conversations/access.js';
import { ConversationApprovalCardsService } from '../agent-execution/core/conversations/approval-cards.js';
import { ConversationService } from '../agent-execution/core/conversations/ConversationService.js';
import { InMemoryConversationCallers } from '../agent-execution/core/conversations/callers.js';
import { catalogReadsFor } from '../agent-execution/core/conversations/catalog-reads.js';
import { crStepPurpose } from '../agent-execution/core/conversations/purposes/cr-step.js';
import { plainPurpose } from '../agent-execution/core/conversations/purposes/plain.js';
import { CatalogRogoTools } from '../agent-execution/core/conversations/run-tools-guard.js';
import { conversationSubjectResolvers } from '../agent-execution/core/conversations/subject-customers.js';
import { ConversationToolsetsService } from '../agent-execution/core/conversations/toolsets.js';
import {
  ConversationWorkspacesService,
  startWorkspaceSweep,
} from '../agent-execution/core/conversations/workspaces.js';
import {
  declaredHarnessIds,
  type HarnessId,
  harnessCapabilities,
  ownsModelAccess,
  sessionFilesOf,
} from '../agent-execution/core/domain/execution-profile.js';
import { allExecutionProfiles } from '../agent-execution/core/domain/profile-catalog.js';
import { STEP_SESSION_FEATURE } from '../agent-execution/core/domain/session-key.js';
import {
  getActivityAssignmentService,
  registerActivityAssignmentService,
} from '../agent-execution/core/ports/ActivityAssignmentService.port.js';
import { registerAgentFactory } from '../agent-execution/core/ports/AgentFactory.port.js';
import {
  getAgentService,
  registerAgentService,
} from '../agent-execution/core/ports/AgentService.port.js';
import {
  getAgentSessionLog,
  registerAgentSessionLog,
} from '../agent-execution/core/ports/AgentSessionLog.port.js';
import {
  registerAgentSessionRunner,
  registerSessionRunner,
} from '../agent-execution/core/ports/AgentSessionRunner.port.js';
import { registerAgentSessionService } from '../agent-execution/core/ports/AgentSessionService.port.js';
import {
  getAgentTraceRepository,
  registerAgentTraceRepository,
} from '../agent-execution/core/ports/AgentTraceRepository.port.js';
import {
  getConversationAccess,
  registerConversationAccess,
  sessionViewer,
} from '../agent-execution/core/ports/ConversationAccess.port.js';
import { registerConversationApprovalCards } from '../agent-execution/core/ports/ConversationApprovalCards.port.js';
import {
  findConversationCallers,
  registerConversationCallers,
} from '../agent-execution/core/ports/ConversationCallers.port.js';
import { registerConversationImageFiles } from '../agent-execution/core/ports/ConversationImageFiles.port.js';
import { registerConversationPurpose } from '../agent-execution/core/ports/ConversationPurposes.port.js';
import { findConversationRoom } from '../agent-execution/core/ports/ConversationRoom.port.js';
import {
  findConversationStore,
  getConversationStore,
  registerConversationStore,
} from '../agent-execution/core/ports/ConversationStore.port.js';
import {
  findConversations,
  getConversations,
  registerConversations,
} from '../agent-execution/core/ports/Conversations.port.js';
import { registerConversationToolsets } from '../agent-execution/core/ports/ConversationToolsets.port.js';
import {
  registerConversationWorkspaces,
  type WorkspaceCheckouts,
  type WorkspaceNeed,
} from '../agent-execution/core/ports/ConversationWorkspaces.port.js';
import { registerDevUnixAccountService } from '../agent-execution/core/ports/DevUnixAccountService.port.js';
import { registerDocumentRenderer } from '../agent-execution/core/ports/DocumentRenderer.port.js';
import {
  getEffectiveAgentResolver,
  registerEffectiveAgentResolver,
} from '../agent-execution/core/ports/EffectiveAgentResolver.port.js';
import {
  getHeadlessRunner,
  type IHeadlessAgentRunner,
  registerHeadlessRunner,
  registerHeadlessRunnerOverride,
} from '../agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  findHostedSessionStore,
  registerHostedSessionStore,
} from '../agent-execution/core/ports/HostedSessionStore.port.js';
import {
  getInteractiveTicketService,
  registerInteractiveTicketService,
} from '../agent-execution/core/ports/InteractiveTicketService.port.js';
import { registerRogoTools } from '../agent-execution/core/ports/RogoTools.port.js';
import { registerSessionAnchors } from '../agent-execution/core/ports/SessionAnchors.port.js';
import { registerSessionEventRelay } from '../agent-execution/core/ports/SessionEventRelay.port.js';
import {
  getSessionHost,
  registerSessionHost,
} from '../agent-execution/core/ports/SessionHost.port.js';
import { registerSessionJoinRule } from '../agent-execution/core/ports/SessionJoinRule.port.js';
import {
  getSessionLeaseStore,
  registerSessionLeaseStore,
} from '../agent-execution/core/ports/SessionLease.port.js';
import { registerSessionTracker } from '../agent-execution/core/ports/SessionTracker.port.js';
import { registerSiteMessageLedger } from '../agent-execution/core/ports/SiteMessageLedger.port.js';
import { responseLimitOf } from '../agent-execution/core/ports/session-tool-pager.js';
import { registerUserSessionLauncher } from '../agent-execution/core/ports/UserSessionLauncher.port.js';
import type { WorkingTreeTools } from '../agent-execution/core/ports/working-tree-tools.js';
import { AgentFactory } from '../agent-execution/infrastructure/agents/agent-factory.js';
import {
  assertHarnessInstalled,
  harnessRoot,
} from '../agent-execution/infrastructure/agents/harness-root.js';
import { AcpHeadlessRunner } from '../agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import { AcpSessionRunner } from '../agent-execution/infrastructure/agents/harnesses/acp/AcpSession.js';
import { assertResumeDeclared } from '../agent-execution/infrastructure/agents/harnesses/acp/resume-declared.js';
import { SessionToolHttpHost } from '../agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { ClaudeAgentSdkRunner } from '../agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeAgentSdkRunner.js';
import { ClaudeSdkInteractiveSessionRunner } from '../agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeSdkInteractiveSession.js';
import { ClaudeSubscriptionLogin } from '../agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeSubscriptionLogin.js';
import { ClaudeTextCompletion } from '../agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeTextCompletion.js';
import { ClaudeUserSessionLauncher } from '../agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeUserSessionLauncher.js';
import {
  claudeCredentialSwitch,
  configureClaudeCredential,
  configureSubagentCaps,
  subagentCapsReader,
} from '../agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import {
  codexBaseEnv,
  createCodexLaunchProfile,
} from '../agent-execution/infrastructure/agents/harnesses/codex/launch-profile.js';
import { CodexSubscriptionLogin } from '../agent-execution/infrastructure/agents/harnesses/codex/login.js';
import { CodexUsageProbe } from '../agent-execution/infrastructure/agents/harnesses/codex/usage-probe.js';
import { DshUserSessionLauncher } from '../agent-execution/infrastructure/agents/harnesses/dsh/DshUserSessionLauncher.js';
import { createDshLaunchProfile } from '../agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.js';
import { createGrokLaunchProfile } from '../agent-execution/infrastructure/agents/harnesses/grok/launch-profile.js';
import { GrokSubscriptionLogin } from '../agent-execution/infrastructure/agents/harnesses/grok/login.js';
import { LEASH_SCRIPT } from '../agent-execution/infrastructure/agents/harnesses/leash/leash-script.js';
import { RecordedAgentSessionRunner } from '../agent-execution/infrastructure/agents/harnesses/record-replay/RecordedAgentSessionRunner.js';
import { RecordedClaudeCodeRunner } from '../agent-execution/infrastructure/agents/harnesses/record-replay/RecordedClaudeCodeRunner.js';
import { RecordingAgentSessionRunner } from '../agent-execution/infrastructure/agents/harnesses/record-replay/RecordingAgentSessionRunner.js';
import { RecordingClaudeCodeRunner } from '../agent-execution/infrastructure/agents/harnesses/record-replay/RecordingClaudeCodeRunner.js';
import { ScriptedAgentSessionRunner } from '../agent-execution/infrastructure/agents/harnesses/scripted/ScriptedAgentSessionRunner.js';
import { HumanLoopAgent } from '../agent-execution/infrastructure/agents/human-agent.js';
import { ClaudeCodeHeadlessAgent } from '../agent-execution/infrastructure/agents/model-agent.js';
import { RouteRequestPricer } from '../agent-execution/infrastructure/agents/pricing/RouteRequestPricer.js';
import { AgentSessionService } from '../agent-execution/infrastructure/agents/sessions/AgentSessionService.js';
import { HeadlessSessionDriver } from '../agent-execution/infrastructure/agents/sessions/HeadlessSessionDriver.js';
import {
  HostedSessions,
  registerHostedSessions,
} from '../agent-execution/infrastructure/agents/sessions/HostedSessions.js';
import { createInteractiveHost } from '../agent-execution/infrastructure/agents/sessions/interactive-host.js';
import { leaseHolderFor } from '../agent-execution/infrastructure/agents/sessions/lease-identity.js';
import { acquireSessionLease } from '../agent-execution/infrastructure/agents/sessions/SessionLeaseHolder.js';
import {
  SystemAgent,
  type SystemHandler,
} from '../agent-execution/infrastructure/agents/system-agent.js';
import { CheckoutImageFiles } from '../agent-execution/infrastructure/data/disk/CheckoutImageFiles.js';
import { FsHarnessTranscripts } from '../agent-execution/infrastructure/data/disk/FsHarnessTranscripts.js';
import { PrismaActivityAssignmentService } from '../agent-execution/infrastructure/data/prisma/PrismaActivityAssignmentService.js';
import { PrismaAgentService } from '../agent-execution/infrastructure/data/prisma/PrismaAgentService.js';
import { PrismaAgentSessionLog } from '../agent-execution/infrastructure/data/prisma/PrismaAgentSessionLog.js';
import { PrismaAgentTraceRepository } from '../agent-execution/infrastructure/data/prisma/PrismaAgentTraceRepository.js';
// Aliased: run-analysis has a store of the same name (its rename is backlog, 02's review summary).
import { PrismaConversationStore as PrismaBaseConversationStore } from '../agent-execution/infrastructure/data/prisma/PrismaConversationStore.js';
import { PrismaDevUnixAccountService } from '../agent-execution/infrastructure/data/prisma/PrismaDevUnixAccountService.js';
import { PrismaEffectiveAgentResolver } from '../agent-execution/infrastructure/data/prisma/PrismaEffectiveAgentResolver.js';
import { PrismaHostedSessionStore } from '../agent-execution/infrastructure/data/prisma/PrismaHostedSessionStore.js';
import { PrismaInteractiveTicketService } from '../agent-execution/infrastructure/data/prisma/PrismaInteractiveTicketService.js';
import { PrismaSessionLeaseStore } from '../agent-execution/infrastructure/data/prisma/PrismaSessionLeaseStore.js';
import { PrismaSessionTracker } from '../agent-execution/infrastructure/data/prisma/PrismaSessionTracker.js';
import { PrismaSiteMessageLedger } from '../agent-execution/infrastructure/data/prisma/PrismaSiteMessageLedger.js';
import { LibraryDocumentRenderer } from '../agent-execution/infrastructure/documents/LibraryDocumentRenderer.js';
import { RedisRogoToolsClient } from '../agent-execution/infrastructure/events/RedisRogoTools.js';
import { registerActivityContracts } from '../change-requests/core/activities/index.js';
import { registerCrAttemptReader } from '../change-requests/core/agent-interface/CrAttemptReader.port.js';
import { registerCrLogSource } from '../change-requests/core/agent-interface/CrLogSource.port.js';
import {
  portFactsExtraSources,
  subjectOfCause,
} from '../change-requests/core/agent-interface/facts-extra.js';
import { CoreCrRecovery } from '../change-requests/core/agent-interface/recovery.js';
import { AgentSignals } from '../change-requests/core/agent-interface/signals.js';
import { crAskStart } from '../change-requests/core/assist-starts/cr.js';
import { intakeAskStart } from '../change-requests/core/assist-starts/intake.js';
import { LeftoverReaper } from '../change-requests/core/cleanup/leftover-reaper.js';
import { verificationAttemptState } from '../change-requests/core/cleanup/verification-attempt.js';
import { intakeAskFacts } from '../change-requests/core/cr-intake/ask-facts.js';
import { crIntakeContract } from '../change-requests/core/cr-intake/contract.js';
import {
  IntakeService,
  registerIntakeService,
} from '../change-requests/core/cr-intake/IntakeService.js';
import { ServiceIntakeActions } from '../change-requests/core/cr-intake/intake-actions.js';
import { IntakesInFlightService } from '../change-requests/core/cr-intake/intakes-in-flight.js';
import { registerHeadlessIntakeLauncher } from '../change-requests/core/cr-intake/ports/HeadlessIntakeLauncher.port.js';
import { registerIntakeCheckouts } from '../change-requests/core/cr-intake/ports/IntakeCheckouts.port.js';
import { registerIntakePrompts } from '../change-requests/core/cr-intake/ports/IntakePrompts.port.js';
import { registerIntakeRunState } from '../change-requests/core/cr-intake/ports/IntakeRunState.port.js';
import {
  getIntakeStore as getIntakeStoreForPlaceEvents,
  registerIntakeStore,
} from '../change-requests/core/cr-intake/ports/IntakeStore.port.js';
import { buildIntakePurpose } from '../change-requests/core/cr-intake/purpose.js';
import { CR_INTAKE_FEATURE } from '../change-requests/core/cr-intake/run.js';
import { SignallingIntakeStore } from '../change-requests/core/cr-intake/SignallingIntakeStore.js';
import {
  intakeKindOf,
  intakeSubjectResolvers,
} from '../change-requests/core/cr-intake/subject-customers.js';
import { CrStoreFunctionalAreaList } from '../change-requests/core/cr-store-facts/area-list.js';
import { CrStoreBaseConflicts } from '../change-requests/core/cr-store-facts/base-conflicts.js';
import { CrStoreDecisionActions } from '../change-requests/core/cr-store-facts/decision-actions.js';
import { CrStoreRedoRequests } from '../change-requests/core/cr-store-facts/redos.js';
import { CrStoreStepComments } from '../change-requests/core/cr-store-facts/step-comments.js';
import { CrStoreStepIns } from '../change-requests/core/cr-store-facts/step-ins.js';
import { releaseAnnouncer } from '../change-requests/core/customer-releases/announce.js';
import {
  CustomerReleases,
  registerCustomerReleases,
} from '../change-requests/core/customer-releases/CustomerReleases.js';
import { PipelineChangeMerges } from '../change-requests/core/customer-releases/pipeline-change-merges.js';
import {
  GITHUB_RELEASE_SOURCE,
  OPERATOR_RELEASE_SOURCE,
} from '../change-requests/core/customer-releases/sources.js';
import { warnActWithoutThreshold } from '../change-requests/core/decide/act/boot-warning.js';
import { registerDecisionActions } from '../change-requests/core/decide/act/ports/DecisionActions.port.js';
import {
  getParkResumer,
  registerParkResumer,
} from '../change-requests/core/decide/act/ports/ParkResumer.port.js';
import { askChangeImpactShadow } from '../change-requests/core/decide/change-impact/shadow.js';
import { configureDecide } from '../change-requests/core/decide/decide.js';
import { GateLedgerOutcomes } from '../change-requests/core/decide/gate-ledger/outcomes.js';
import { ParkOutcomes } from '../change-requests/core/decide/park-triage/outcomes.js';
import { ParkTriage } from '../change-requests/core/decide/park-triage/ParkTriage.js';
import {
  getDecisionLog,
  registerDecisionLog,
} from '../change-requests/core/decide/ports/DecisionLog.port.js';
import { registerDecisionModel } from '../change-requests/core/decide/ports/DecisionModel.port.js';
import { registerGateTrails } from '../change-requests/core/decide/ports/GateTrails.port.js';
import {
  getParkFacts,
  registerParkFacts,
} from '../change-requests/core/decide/ports/ParkFacts.port.js';
import { registerBuiltInCrParts } from '../change-requests/core/deliverables/cr-part-readers.js';
import { assertDeliverableRoster } from '../change-requests/core/deliverables/index.js';
import { crKey } from '../change-requests/core/deliverables/layout.js';
import { CrStorePlanFileStore } from '../change-requests/core/deliverables/plan-file-store.js';
import { CrDocumentRetention } from '../change-requests/core/deliverables/retention.js';
import {
  type RepoEnvSource,
  readRepoEnvSettings,
} from '../change-requests/core/domain/repo-env.js';
import { repoEnvKeyGaps } from '../change-requests/core/domain/repo-env-keys.js';
import { stopSettingOf } from '../change-requests/core/domain/stop-point.js';
import { readRunCheckSettings } from '../change-requests/core/domain/verification-settings.js';
import type { WorkflowEvent } from '../change-requests/core/domain/workflow.js';
import {
  barePath,
  conversationOwnerReason,
  repoEnvFile,
  repositoryQuestionOwnerReason,
  siblingsOwnerReason,
  worktreesRoot,
} from '../change-requests/core/domain/worktree-layout.js';
import { featureRunPorts } from '../change-requests/core/engine-ports.js';
import { gateActivityTypes } from '../change-requests/core/gate-history/index.js';
import { CrStorePersonAsks } from '../change-requests/core/human-loop/asks/cr-store-asks.js';
import { CrStoreClaimDisputes } from '../change-requests/core/human-loop/asks/cr-store-claim-disputes.js';
import {
  findPersonAskChat,
  getPersonAskService,
  PersonAskService,
  registerPersonAskChat,
  registerPersonAskService,
} from '../change-requests/core/human-loop/asks/PersonAskService.js';
import { vscodeDeepLinksForTickets } from '../change-requests/core/human-loop/ticket-deep-link.js';
import { MergeOrderService } from '../change-requests/core/merge-order/MergeOrderService.js';
import {
  ConflictProposer,
  MERGE_CONFLICT_TARGET,
  MERGE_RESOLUTION_ACTIVITY,
  mergeConflictChatSubjects,
  mergeConflictChatTools,
  mergeConflictRepositoriesOf,
  mergeResolutionContract,
} from '../change-requests/core/pipeline/base-conflict/index.js';
import { LazyBase } from '../change-requests/core/pipeline/basis.js';
import { CodeWorkflowDefinitionService } from '../change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { CoreChangeRequestGateway } from '../change-requests/core/pipeline/change-request-gateway.js';
import { CrStorePhases } from '../change-requests/core/pipeline/cr-store-phases.js';
import { PipelineFinishedActivities } from '../change-requests/core/pipeline/in-flight/finished-activities.js';
import { CorePipelineView } from '../change-requests/core/pipeline/in-flight/pipeline-view.js';
import { SelectedEvidenceDocuments } from '../change-requests/core/pipeline/in-flight/SelectedEvidenceDocuments.js';
import { TypicalTimes } from '../change-requests/core/pipeline/in-flight/typical-times.js';
import { PhaseSynthesizer } from '../change-requests/core/pipeline/PhaseSynthesizer.js';
import { WorkflowHealthCache } from '../change-requests/core/pipeline/workflow-health-cache.js';
import {
  getActivityCatalog,
  registerActivityCatalog,
} from '../change-requests/core/ports/ActivityCatalog.port.js';
import { registerActivityExecutor } from '../change-requests/core/ports/ActivityExecutor.port.js';
import { registerActivityHeartbeat } from '../change-requests/core/ports/ActivityHeartbeat.port.js';
import {
  getActivityRecordRepository,
  registerActivityRecordRepository,
} from '../change-requests/core/ports/ActivityRecordRepository.port.js';
import { registerAnswerReads } from '../change-requests/core/ports/AnswerReads.port.js';
import { registerArtifactPersister } from '../change-requests/core/ports/ArtifactPersister.port.js';
import { registerAskJudge } from '../change-requests/core/ports/AskJudge.port.js';
import {
  registerAskHotfix,
  registerAskSandbox,
  registerAskSandboxExecution,
} from '../change-requests/core/ports/AskWorkspace.port.js';
import { registerAssurancePinResolver } from '../change-requests/core/ports/AssurancePinResolver.port.js';
import {
  getBaseConflicts,
  registerBaseConflicts,
} from '../change-requests/core/ports/BaseConflicts.port.js';
import { getBaseMoves, registerBaseMoves } from '../change-requests/core/ports/BaseMoves.port.js';
import { registerIntegratorResolver } from '../change-requests/core/ports/ChangeIntegrator.port.js';
import {
  getChangeRequestGateway,
  registerChangeRequestGateway,
} from '../change-requests/core/ports/ChangeRequestGateway.port.js';
import {
  getChangeRequestService,
  registerChangeRequestService,
} from '../change-requests/core/ports/ChangeRequestService.port.js';
import { registerChatHold } from '../change-requests/core/ports/ChatHolds.port.js';
import { registerClaimDisputes } from '../change-requests/core/ports/ClaimDisputes.port.js';
import { registerCompletionWorkspaceFactory } from '../change-requests/core/ports/CompletionWorkspaceFactory.port.js';
import { registerContextGatherer } from '../change-requests/core/ports/ContextGatherer.port.js';
import {
  getCrChangeNotifier,
  registerCrChangeNotifier,
} from '../change-requests/core/ports/CrChangeNotifier.port.js';
import { registerCrCleanupReader } from '../change-requests/core/ports/CrCleanupReader.port.js';
import { registerCrControlInputs } from '../change-requests/core/ports/CrControlInputs.port.js';
import { registerCrDockerObjects } from '../change-requests/core/ports/CrDockerObjects.port.js';
import {
  getCrDocumentRetention,
  registerCrDocumentRetention,
} from '../change-requests/core/ports/CrDocumentRetention.port.js';
import {
  getCrEvidence,
  registerCrEvidence,
} from '../change-requests/core/ports/CrEvidence.port.js';
import { registerCrFolderExport } from '../change-requests/core/ports/CrFolderExport.port.js';
import { registerCrHistoryBuilderForActivity } from '../change-requests/core/ports/CrHistoryBuilder.port.js';
import { registerCrRecovery } from '../change-requests/core/ports/CrRecovery.port.js';
import { registerCrSnapshotService } from '../change-requests/core/ports/CrSnapshotService.port.js';
import { registerCrStateProjection } from '../change-requests/core/ports/CrStateProjection.port.js';
import {
  getCrStateReader,
  registerCrStateReader,
} from '../change-requests/core/ports/CrStateReader.port.js';
import { getCrStore, registerCrStore } from '../change-requests/core/ports/CrStore.port.js';
import {
  getCustomerReleaseAnswers,
  registerCustomerReleaseAnswers,
} from '../change-requests/core/ports/CustomerReleaseAnswers.port.js';
import {
  getCustomerReleaseStore,
  registerCustomerReleaseStore,
} from '../change-requests/core/ports/CustomerReleaseStore.port.js';
import {
  crExperimentsOwner,
  getExperimentCheckouts,
  registerExperimentCheckouts,
} from '../change-requests/core/ports/ExperimentCheckouts.port.js';
import { registerFeatureExperiments } from '../change-requests/core/ports/FeatureExperiments.port.js';
import {
  getFeatureHeadlessRuns,
  registerFeatureHeadlessRuns,
} from '../change-requests/core/ports/FeatureHeadlessRuns.port.js';
import {
  getFinishedActivities,
  registerFinishedActivities,
} from '../change-requests/core/ports/FinishedActivities.port.js';
import { registerFunctionalAreaListStore } from '../change-requests/core/ports/FunctionalAreaListStore.port.js';
import {
  getIntakeActions,
  registerIntakeActions,
} from '../change-requests/core/ports/IntakeActions.port.js';
import {
  getIntakesInFlight,
  registerIntakesInFlight,
} from '../change-requests/core/ports/IntakesInFlight.port.js';
import { registerKeptChecksStore } from '../change-requests/core/ports/KeptChecksStore.port.js';
import { registerParallelWork } from '../change-requests/core/ports/ParallelWork.port.js';
import {
  getPersonAskStore,
  registerPersonAskStore,
} from '../change-requests/core/ports/PersonAsks.port.js';
import { registerPhaseService } from '../change-requests/core/ports/PhaseService.port.js';
import { registerPhaseSynthesizer } from '../change-requests/core/ports/PhaseSynthesizer.port.js';
import {
  getPipelineView,
  registerPipelineView,
} from '../change-requests/core/ports/PipelineView.port.js';
import {
  getPlanFileStore,
  registerPlanFileStore,
} from '../change-requests/core/ports/PlanFileStore.port.js';
import {
  getPreviewDeployer,
  registerPreviewDeployer,
} from '../change-requests/core/ports/PreviewDeployer.port.js';
import {
  getPreviewLeaseStore,
  registerPreviewLeaseStore,
} from '../change-requests/core/ports/PreviewLeaseStore.port.js';
import { registerPriorOutputReader } from '../change-requests/core/ports/PriorOutputReader.port.js';
import {
  getProducedDocumentRepository,
  registerProducedDocumentRepository,
} from '../change-requests/core/ports/ProducedDocumentRepository.port.js';
import {
  type IPromptResolver,
  registerPromptResolver,
} from '../change-requests/core/ports/PromptResolver.port.js';
import { registerRecordPlacement } from '../change-requests/core/ports/RecordPlacement.port.js';
import {
  getRedoRequests,
  registerRedoRequests,
} from '../change-requests/core/ports/RedoRequests.port.js';
import { registerRequestFiles } from '../change-requests/core/ports/RequestFiles.port.js';
import { registerRestartCloser } from '../change-requests/core/ports/RestartCloser.port.js';
import { registerReviewFollowUps } from '../change-requests/core/ports/ReviewFollowUps.port.js';
import { registerRunBaselineSource } from '../change-requests/core/ports/RunBaselineSource.port.js';
import {
  findRunHistory,
  registerRunHistory,
} from '../change-requests/core/ports/RunHistory.port.js';
import {
  getRunInterventions,
  registerRunInterventions,
} from '../change-requests/core/ports/RunInterventions.port.js';
import {
  getScopeContextResolver,
  registerScopeContextResolver,
} from '../change-requests/core/ports/ScopeContextResolver.port.js';
import { registerSeedService } from '../change-requests/core/ports/SeedService.port.js';
import {
  getSiblingCheckouts,
  registerSiblingCheckouts,
} from '../change-requests/core/ports/SiblingCheckouts.port.js';
import { registerStepCommentService } from '../change-requests/core/ports/StepCommentService.port.js';
import { getStepIns, registerStepIns } from '../change-requests/core/ports/StepIns.port.js';
import {
  findTranscriptCopy,
  registerTranscriptCopy,
} from '../change-requests/core/ports/TranscriptCopy.port.js';
import { getUnblock, registerUnblock } from '../change-requests/core/ports/Unblock.port.js';
import {
  getVerificationRunner,
  registerVerificationRunner,
} from '../change-requests/core/ports/VerificationRunner.port.js';
import { registerWorkflowDefinitionService } from '../change-requests/core/ports/WorkflowDefinitionService.port.js';
import { registerWorkspace } from '../change-requests/core/ports/Workspace.port.js';
import { CrStorePreviewLeases } from '../change-requests/core/preview-leases/cr-store-preview-leases.js';
import { RequestFilesService } from '../change-requests/core/request-files/RequestFilesService.js';
import {
  checkFollowUpSummary,
  FOLLOW_UP_SUMMARY_DESCRIPTION,
  FOLLOW_UP_SUMMARY_SCHEMA,
} from '../change-requests/core/review-protocol/follow-up-summary.js';
import { WorkItemReviewFollowUps } from '../change-requests/core/review-protocol/follow-ups.js';
import { RoundDocuments } from '../change-requests/core/review-protocol/round-documents.js';
import {
  CrStoreRecordPlacement,
  CrStoreRunHistory,
} from '../change-requests/core/run-history/cr-store-runs.js';
import { registerCrRunTools } from '../change-requests/core/run-tools/registry.js';
import { IntakeExperiments } from '../change-requests/core/scope/feature-experiments.js';
import {
  intakePinsReader,
  registerReviewPins,
} from '../change-requests/core/scope/review-repositories.js';
import { requireCrInput } from '../change-requests/core/state/control-inputs.js';
import { CrStoreControlInputs } from '../change-requests/core/state/cr-store-control-inputs.js';
import { CrStoreEvidence } from '../change-requests/core/state/cr-store-evidence.js';
import { CrStoreStateProjection } from '../change-requests/core/state/cr-store-state-projection.js';
import { CrStoreRunInterventions } from '../change-requests/core/step-in/cr-store-run-interventions.js';
import {
  HEADLESS_RUN_PURPOSE,
  headlessRunConversationId,
  headlessRunSessionKey,
} from '../change-requests/core/step-in/headless-run.js';
import {
  RUN_COPY_FEATURE,
  RUN_COPY_PURPOSE,
  RunCopyChat,
} from '../change-requests/core/step-in/RunCopyChat.js';
import { StepInChat } from '../change-requests/core/step-in/StepInChat.js';
import {
  registerStepInService,
  StepInService,
} from '../change-requests/core/step-in/StepInService.js';
import { registerFeatureContract } from '../change-requests/core/structured-contract/index.js';
import { reviewProtocolReads } from '../change-requests/core/structured-contract/review-protocol-reads.js';
import { workspaceFileReader } from '../change-requests/core/structured-contract/worktree-read.js';
import {
  changeRequestSubjectResolvers,
  ticketActivityOf,
} from '../change-requests/core/subject-customers.js';
import { registerCrTiming } from '../change-requests/core/timing/CrTiming.port.js';
import {
  copyAttemptTranscripts,
  type TranscriptCopyDeps,
} from '../change-requests/core/transcripts/copy-transcripts.js';
import { startTranscriptSweep } from '../change-requests/core/transcripts/transcript-sweep.js';
import { DEFAULT_UNBLOCK_CONFIG } from '../change-requests/core/unblock/config.js';
import {
  CoreUnblockFacts,
  portUnblockFactsDeps,
} from '../change-requests/core/unblock/read-facts.js';
import { UnblockService } from '../change-requests/core/unblock/UnblockService.js';
import { verifySampleRegression } from '../change-requests/core/verification/sample-regression.js';
// The agent interface's act tools register their approval executors here (3.4).
import { registerCrToolset } from '../change-requests/features/agent-interface/mcp.routes.js';
import { registerActExecutors } from '../change-requests/features/agent-interface/tools.js';
import { askJudgeFactsServer } from '../change-requests/features/agent-tools/ask-judge-facts.js';
import { assertControllable, sendControlSignal } from '../change-requests/features/control.js';
// The Dispatcher's pause and resume (functional-area-hierarchy 1.10) are the control route's own.
import { ControlDispatcherControl } from '../change-requests/features/dispatcher-control.js';
import { writeMergeOrderSignal } from '../change-requests/features/merge-order-signal.js';
// The automatic Resume (jev 7.2) is the control route's own Resume, so its adapter lives beside it.
import { ActParkResumer } from '../change-requests/features/next-actions/park-subject.js';
import { writeStallSignal } from '../change-requests/features/stall-signal.js';
import { unblockActs } from '../change-requests/features/unblock-acts.js';
import { FileIntakePrompts } from '../change-requests/infrastructure/agents/cr-intake/FileIntakePrompts.js';
import { ActivityExecutor } from '../change-requests/infrastructure/agents/execution/activity-executor.js';
import {
  registerBudgetContinuationHandoffResolver,
  registerBudgetContinuationResolver,
} from '../change-requests/infrastructure/agents/execution/budget-continuations.js';
import { CompletionWorkspaceFactory } from '../change-requests/infrastructure/agents/execution/CompletionWorkspaceFactory.js';
import { ContextGatherer } from '../change-requests/infrastructure/agents/execution/context-gatherer.js';
import { budgetContinuationAccess } from '../change-requests/infrastructure/agents/execution/continuation-access.js';
import { AgentFeatureHeadlessRuns } from '../change-requests/infrastructure/agents/execution/feature-headless-runs.js';
import { GitGateTrails } from '../change-requests/infrastructure/agents/execution/GitGateTrails.js';
import { GateHistoryBuilder } from '../change-requests/infrastructure/agents/execution/gate-history-builder.js';
import {
  CrStoreProgressMarks,
  type ProgressMarks,
} from '../change-requests/infrastructure/agents/execution/progress-mark.js';
import { PromptResolver } from '../change-requests/infrastructure/agents/execution/prompt-resolver.js';
import { baseVerificationHandler } from '../change-requests/infrastructure/agents/system/base-verification.js';
import { closeCrHandler } from '../change-requests/infrastructure/agents/system/close-cr.js';
import { closePhaseHandler } from '../change-requests/infrastructure/agents/system/close-phase.js';
import { commitHandler } from '../change-requests/infrastructure/agents/system/commit.js';
import { phasePlanHandler } from '../change-requests/infrastructure/agents/system/phase-plan.js';
import { previewDeployHandler } from '../change-requests/infrastructure/agents/system/preview-deploy.js';
import { verifyHandler } from '../change-requests/infrastructure/agents/system/verify.js';
import { PrismaIntakeStore } from '../change-requests/infrastructure/data/prisma/cr-intake/PrismaIntakeStore.js';
import { PrismaActivityCatalog } from '../change-requests/infrastructure/data/prisma/PrismaActivityCatalog.js';
import { PrismaArtifactPersister } from '../change-requests/infrastructure/data/prisma/PrismaArtifactPersister.js';
import { PrismaAssurancePinResolver } from '../change-requests/infrastructure/data/prisma/PrismaAssurancePinResolver.js';
import { PrismaChangeRequestService } from '../change-requests/infrastructure/data/prisma/PrismaChangeRequestService.js';
import { PrismaCrAttemptReader } from '../change-requests/infrastructure/data/prisma/PrismaCrAttemptReader.js';
import { PrismaCrChangeNotifier } from '../change-requests/infrastructure/data/prisma/PrismaCrChangeNotifier.js';
import { PrismaCrCleanupReader } from '../change-requests/infrastructure/data/prisma/PrismaCrCleanupReader.js';
import { PrismaCrEndings } from '../change-requests/infrastructure/data/prisma/PrismaCrEndings.js';
import { PrismaCrSnapshotService } from '../change-requests/infrastructure/data/prisma/PrismaCrSnapshotService.js';
import {
  PrismaCrStore,
  progressOfIn,
} from '../change-requests/infrastructure/data/prisma/PrismaCrStore.js';
import { PrismaActivityRecordRepository } from '../change-requests/infrastructure/data/prisma/PrismaCrStoreAttemptRows.js';
import { PrismaCrCheckpointWrites } from '../change-requests/infrastructure/data/prisma/PrismaCrStoreRecords.js';
import { exportReplayParents } from '../change-requests/infrastructure/data/prisma/PrismaCrStoreReplay.js';
import { PrismaRedoPhaseEffects } from '../change-requests/infrastructure/data/prisma/PrismaCrStoreRuns.js';
import { PrismaCrTiming } from '../change-requests/infrastructure/data/prisma/PrismaCrTiming.js';
import { PrismaCustomerReleaseStore } from '../change-requests/infrastructure/data/prisma/PrismaCustomerReleaseStore.js';
import { PrismaDecisionLog } from '../change-requests/infrastructure/data/prisma/PrismaDecisionLog.js';
import { PrismaKeptChecksStore } from '../change-requests/infrastructure/data/prisma/PrismaKeptChecksStore.js';
import { PrismaParkFacts } from '../change-requests/infrastructure/data/prisma/PrismaParkFacts.js';
import { PrismaPipelineFacts } from '../change-requests/infrastructure/data/prisma/PrismaPipelineFacts.js';
import { PrismaPriorOutputReader } from '../change-requests/infrastructure/data/prisma/PrismaPriorOutputReader.js';
import { PrismaProducedDocumentRepository } from '../change-requests/infrastructure/data/prisma/PrismaProducedDocumentRepository.js';
import { PrismaRestartCloser } from '../change-requests/infrastructure/data/prisma/PrismaRestartCloser.js';
import { PrismaRunBaselineSource } from '../change-requests/infrastructure/data/prisma/PrismaRunBaselineSource.js';
import { PrismaScopeContextResolver } from '../change-requests/infrastructure/data/prisma/PrismaScopeContextResolver.js';
import { DockerAskSandboxRuntime } from '../change-requests/infrastructure/docker/DockerAskSandboxRuntime.js';
import { DockerCliCrObjects } from '../change-requests/infrastructure/docker/DockerCliCrObjects.js';
import { DockerVerificationRunLease } from '../change-requests/infrastructure/docker/DockerVerificationRunLease.js';
import { removeVerificationState } from '../change-requests/infrastructure/docker/verification-state.js';
import {
  AgentSignalConsumer,
  startAgentSignalSweep,
} from '../change-requests/infrastructure/events/AgentSignalConsumer.js';
import { startProposeLoop } from '../change-requests/infrastructure/events/base-conflicts/propose-loop.js';
import { DecisionsConsumer } from '../change-requests/infrastructure/events/DecisionsConsumer.js';
import { StepInEndsConsumer } from '../change-requests/infrastructure/events/StepInEndsConsumer.js';
import { ChildProcessPreviewDeployer } from '../change-requests/infrastructure/git/ChildProcessPreviewDeployer.js';
import { ChildProcessVerificationRunner } from '../change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import { CrFolderExport } from '../change-requests/infrastructure/git/cr-folder-export.js';
import { ReadOnlyCheckouts } from '../change-requests/infrastructure/git/cr-intake/ReadOnlyCheckouts.js';
import { GitAskHotfix } from '../change-requests/infrastructure/git/GitAskHotfix.js';
import { GitAskSandbox } from '../change-requests/infrastructure/git/GitAskSandbox.js';
import { GitBaseMoves } from '../change-requests/infrastructure/git/GitBaseMoves.js';
import { GitExperimentCheckouts } from '../change-requests/infrastructure/git/GitExperimentCheckouts.js';
import { IntegratorResolver } from '../change-requests/infrastructure/git/IntegratorResolver.js';
import {
  browserRoot,
  PlaywrightBrowserProvisioner,
} from '../change-requests/infrastructure/git/PlaywrightBrowserProvisioner.js';
import { RepoEnvKeyReader } from '../change-requests/infrastructure/git/RepoEnvKeyReader.js';
import { GitWorkspace } from '../change-requests/infrastructure/git/worktree-docs/GitWorkspace.js';
import { FsSeedStore } from '../change-requests/infrastructure/seeds/FsSeedStore.js';
import { SeedService } from '../change-requests/infrastructure/seeds/SeedService.js';
import { SourceFingerprints } from '../change-requests/infrastructure/seeds/SourceFingerprints.js';
import { findSourceRoots } from '../change-requests/infrastructure/seeds/source-roots.js';
import { TemporalAskSandbox } from '../change-requests/infrastructure/temporal/assist-workspace/TemporalAskSandbox.js';
import { TemporalHeadlessIntakeLauncher } from '../change-requests/infrastructure/temporal/cr-intake/TemporalHeadlessIntakeLauncher.js';
import { TemporalIntakeRunState } from '../change-requests/infrastructure/temporal/cr-intake/TemporalIntakeRunState.js';
import { startScoringLoop } from '../dispatch/core/background/scoring-loop.js';
import {
  CapabilityService,
  registerCapabilityService,
} from '../dispatch/core/capabilities/CapabilityService.js';
import {
  DispatchService,
  getDispatchService,
  registerDispatchService,
} from '../dispatch/core/DispatchService.js';
import { CHANGE_IMPACT } from '../dispatch/core/design-currency/judge.js';
import { DispatchFactsReader } from '../dispatch/core/facts/DispatchFactsReader.js';
import { SelectedSourcePublication } from '../dispatch/core/facts/SelectedSourcePublication.js';
import { ImpactEvidenceService } from '../dispatch/core/impact-jobs/ImpactEvidenceService.js';
import { ImpactJobService } from '../dispatch/core/impact-jobs/ImpactJobService.js';
import {
  InFlightService,
  registerInFlightService,
} from '../dispatch/core/in-flight/InFlightService.js';
import { ServiceInFlightItems } from '../dispatch/core/in-flight/ServiceInFlightItems.js';
import { recordOverlapMergeOrders } from '../dispatch/core/merge-order/record.js';
import { NextToRunService } from '../dispatch/core/NextToRunService.js';
import { OverlapSourcePreparation } from '../dispatch/core/overlap-score/OverlapSourcePreparation.js';
import {
  getActionHistory,
  registerActionHistory,
} from '../dispatch/core/ports/ActionHistory.port.js';
import { registerCapabilityMap } from '../dispatch/core/ports/CapabilityMap.port.js';
import {
  getDispatcherControl,
  registerDispatcherControl,
} from '../dispatch/core/ports/DispatcherControl.port.js';
import {
  getDispatchStore,
  registerDispatchStore,
} from '../dispatch/core/ports/DispatchStore.port.js';
import {
  getInFlightItems,
  registerInFlightItems,
} from '../dispatch/core/ports/InFlightItems.port.js';
import { registerNextToRun } from '../dispatch/core/ports/NextToRun.port.js';
import { registerOwnerHolds } from '../dispatch/core/ports/OwnerHolds.port.js';
import {
  getRequestProgress,
  registerRequestProgress,
} from '../dispatch/core/ports/RequestProgress.port.js';
import { registerStartAdmission } from '../dispatch/core/ports/StartAdmission.port.js';
import { getWorkInFlight, registerWorkInFlight } from '../dispatch/core/ports/WorkInFlight.port.js';
import { getWorkSignal, registerWorkSignal } from '../dispatch/core/ports/WorkSignal.port.js';
import { ProductProgress } from '../dispatch/core/product-progress/ProductProgress.js';
import { getDispatchPulse } from '../dispatch/core/pulse.js';
import { actingLock } from '../dispatch/infrastructure/data/prisma/acting-lock.js';
import { PrismaCapabilityStore } from '../dispatch/infrastructure/data/prisma/capabilities/PrismaCapabilityStore.js';
import { PrismaActionHistory } from '../dispatch/infrastructure/data/prisma/PrismaActionHistory.js';
import { PrismaDispatchStore } from '../dispatch/infrastructure/data/prisma/PrismaDispatchStore.js';
import { PrismaImpactJobs } from '../dispatch/infrastructure/data/prisma/PrismaImpactJobs.js';
import { PrismaStartAdmission } from '../dispatch/infrastructure/data/prisma/PrismaStartAdmission.js';
import {
  parseWorkSignal,
  RedisWorkSignal,
  WORK_SIGNALS_STREAM,
} from '../dispatch/infrastructure/events/RedisWorkSignal.js';
import { GitConflictResources } from '../dispatch/infrastructure/git/GitConflictResources.js';
import { GitLandedChanges } from '../dispatch/infrastructure/git/GitLandedChanges.js';
import { env } from '../env.js';
import { listRepoFiles } from '../governance/core/code-map-driven-governance/area-map.js';
import { currentAreaMap } from '../governance/core/code-map-driven-governance/current-map.js';
import {
  areaTreeOf,
  getFunctionalAreaStore,
  registerFunctionalAreaStore,
} from '../governance/core/code-map-driven-governance/functional-area-store.js';
import { PublishedCodeMapRefreshEvents } from '../governance/core/code-map-driven-governance/PublishedCodeMapRefreshEvents.js';
import { registerClaimVerifier } from '../governance/core/ports/ClaimVerifier.port.js';
import { registerCoChangeIndex } from '../governance/core/ports/CoChangeIndex.port.js';
import { registerDecisionMemory } from '../governance/core/ports/DecisionMemory.port.js';
import { registerDocumentCatalog } from '../governance/core/ports/DocumentCatalog.port.js';
import { registerDocumentRounds } from '../governance/core/ports/DocumentRounds.port.js';
import { registerGovernanceLog } from '../governance/core/ports/GovernanceLog.port.js';
import { registerKnownFactStore } from '../governance/core/ports/KnownFacts.port.js';
import { PrismaCodeMapRevisionStore } from '../governance/infrastructure/data/prisma/PrismaCodeMapRevisionStore.js';
import { PrismaKnownFactStore } from '../governance/infrastructure/data/prisma/PrismaKnownFactStore.js';
import { GitFunctionalAreaPublication } from '../governance/infrastructure/git/GitFunctionalAreaPublication.js';
import { GitLogCoChangeIndex } from '../governance/infrastructure/git/GitLogCoChangeIndex.js';
import { InMemoryFunctionalAreaStore } from '../governance/infrastructure/git/InMemoryFunctionalAreaStore.js';
import { DiskDocumentCatalog } from '../governance/infrastructure/git/worktree-docs/DiskDocumentCatalog.js';
import { WorktreeDecisionMemory } from '../governance/infrastructure/git/worktree-docs/WorktreeDecisionMemory.js';
import { getLogger } from '../logger.js';
import {
  askResolution,
  configureAsk,
  getAskPolicy,
  prepareModelUse,
} from '../models/core/ask/ask.js';
import { getAskLog, registerAskLog } from '../models/core/ask/ports/AskLog.port.js';
import { registerModelCompletion } from '../models/core/ask/ports/ModelCompletion.port.js';
import { neededRateModels } from '../models/core/domain/model-rates.js';
import { subscriptionHarnesses } from '../models/core/domain/subscriptions/subscription.js';
import { ModelRatesService } from '../models/core/model-rates/model-rates.js';
import {
  getModelRateOverrides,
  registerModelRateOverrides,
} from '../models/core/ports/ModelRateOverrides.port.js';
import { getModelRates, registerModelRates } from '../models/core/ports/ModelRates.port.js';
import {
  getModelRequestPricer,
  registerModelRequestPricer,
} from '../models/core/ports/ModelRequestPricer.port.js';
import { getModelUses, registerModelUses } from '../models/core/ports/ModelUses.port.js';
import { registerPlanMonths } from '../models/core/ports/PlanMonths.port.js';
import { registerProviderAdmin } from '../models/core/ports/ProviderAdmin.port.js';
import {
  getProviderDiscovery,
  registerProviderDiscovery,
} from '../models/core/ports/ProviderDiscovery.port.js';
import {
  findProviderPresets,
  registerProviderPresets,
} from '../models/core/ports/ProviderPresets.port.js';
import {
  getProviderProbe,
  registerProviderProbe,
} from '../models/core/ports/ProviderProbe.port.js';
import {
  getProviderRegistry,
  registerProviderRegistry,
} from '../models/core/ports/ProviderRegistry.port.js';
import {
  getRepositoryQuestions,
  registerRepositoryQuestions,
} from '../models/core/ports/RepositoryQuestions.port.js';
import {
  hasSubscriptionLogin,
  registerSubscriptionLogin,
} from '../models/core/ports/SubscriptionLogin.port.js';
import {
  getSubscriptionStore,
  registerSubscriptionStore,
} from '../models/core/ports/SubscriptionStore.port.js';
import {
  registerSubscriptionUsageProbe,
  resetSubscriptionUsageProbes,
} from '../models/core/ports/SubscriptionUsageProbe.port.js';
import { registerTextCompletion } from '../models/core/ports/TextCompletion.port.js';
import { resolveQuestionScope } from '../models/core/repository-questions/scope.js';
import { RepositoryQuestionService } from '../models/core/repository-questions/service.js';
import { synthesize } from '../models/core/repository-questions/synthesis.js';
import { repositoryQuestionTools } from '../models/features/repository-questions/tools.js';
import { repositoryInvestigator } from '../models/infrastructure/agents/repository-questions/investigate.js';
import {
  ASK_ACTIVITY,
  ASSIGNED_ROUTE,
  AssignedAgentCompletion,
} from '../models/infrastructure/agents/subscriptions/AssignedAgentCompletion.js';
import { LeasedTextCompletion } from '../models/infrastructure/agents/subscriptions/LeasedTextCompletion.js';
import {
  parseSubscriptionStub,
  stubLogin,
  stubRunner,
} from '../models/infrastructure/agents/subscriptions/StubSubscriptionRunners.js';
import {
  ASK_JUDGE_ACTIVITY,
  SubscriptionAskJudge,
} from '../models/infrastructure/agents/subscriptions/SubscriptionAskJudge.js';
import { SubscriptionChatSlots } from '../models/infrastructure/agents/subscriptions/SubscriptionChatSlots.js';
import {
  CLAIM_VERIFIER_ACTIVITY,
  SubscriptionClaimVerifier,
} from '../models/infrastructure/agents/subscriptions/SubscriptionClaimVerifier.js';
import { SubscriptionGate } from '../models/infrastructure/agents/subscriptions/SubscriptionGate.js';
import { CachingProviderProbe } from '../models/infrastructure/CachingProviderProbe.js';
import { PrismaAskLog } from '../models/infrastructure/data/prisma/PrismaAskLog.js';
import { PrismaModelRateOverrides } from '../models/infrastructure/data/prisma/PrismaModelRateOverrides.js';
import { PrismaModelUses } from '../models/infrastructure/data/prisma/PrismaModelUses.js';
import { PrismaPlanMonths } from '../models/infrastructure/data/prisma/PrismaPlanMonths.js';
import { PrismaProviderAdmin } from '../models/infrastructure/data/prisma/PrismaProviderAdmin.js';
import { PrismaProviderRegistry } from '../models/infrastructure/data/prisma/PrismaProviderRegistry.js';
import { PrismaSubscriptionStore } from '../models/infrastructure/data/prisma/PrismaSubscriptionStore.js';
import { subscriptionHarnessesInUse } from '../models/infrastructure/data/prisma/subscription-use.js';
import { GitRepositoryQuestionCheckouts } from '../models/infrastructure/git/GitRepositoryQuestionCheckouts.js';
import { HttpProviderDiscovery } from '../models/infrastructure/HttpProviderDiscovery.js';
import { FileRatesSnapshot } from '../models/infrastructure/providers/FileRatesSnapshot.js';
import { ProviderCompletion } from '../models/infrastructure/providers/ProviderCompletion.js';
import { CachingPresetVersions } from '../models/infrastructure/providers/preset-versions.js';
import { providerPresetsByKind } from '../models/infrastructure/providers/presets.js';
import { SystemOneDecisionModel } from '../models/infrastructure/providers/system-one/SystemOneDecisionModel.js';
import { EveryoneGrants } from '../organization/core/grants/EveryoneGrants.js';
import { SiteGrants } from '../organization/core/grants/SiteGrants.js';
import { StoredGrants } from '../organization/core/grants/StoredGrants.js';
import { ActorResolver } from '../organization/core/identity/actor-resolver.js';
import { StoredAuthorPeople } from '../organization/core/identity/author-people.js';
import {
  type ISystemStore,
  registerSystemStore,
} from '../organization/core/identity/ports/SystemStore.port.js';
import { SiteCallerResolver } from '../organization/core/identity/site-caller.js';
import { registerSitePeople, SitePeople } from '../organization/core/identity/site-people.js';
import { getActors, registerActors } from '../organization/core/ports/Actors.port.js';
import { registerClientService } from '../organization/core/ports/ClientService.port.js';
import { registerCustomerService } from '../organization/core/ports/CustomerService.port.js';
import { type Grants, registerGrants } from '../organization/core/ports/Grants.port.js';
import {
  getOrgDirectory,
  registerOrgDirectory,
} from '../organization/core/ports/OrgDirectory.port.js';
import { registerOrgSetup } from '../organization/core/ports/OrgSetup.port.js';
import { registerOrgWrites } from '../organization/core/ports/OrgWrites.port.js';
import {
  type PeopleStore,
  registerPeopleStore,
} from '../organization/core/ports/PeopleStore.port.js';
import { registerProductService } from '../organization/core/ports/ProductService.port.js';
import { registerProjectService } from '../organization/core/ports/ProjectService.port.js';
import {
  getRepositoryService,
  registerRepositoryService,
} from '../organization/core/ports/RepositoryService.port.js';
import {
  getSiteCallers,
  registerSiteCallers,
} from '../organization/core/ports/SiteCallers.port.js';
import { registerSiteStore, type SiteStore } from '../organization/core/ports/SiteStore.port.js';
import { organizationSubjectResolvers } from '../organization/core/subject-customers.js';
import {
  CloudflareAccessAllowList,
  UnconfiguredAccessAllowList,
} from '../organization/infrastructure/cloudflare/CloudflareAccessAllowList.js';
import { CloudflareAccessTokens } from '../organization/infrastructure/cloudflare/CloudflareAccessTokens.js';
import { FileAccessKeys } from '../organization/infrastructure/cloudflare/FileAccessKeys.js';
import { DevGrants } from '../organization/infrastructure/data/dev/DevGrants.js';
import { PrismaClientService } from '../organization/infrastructure/data/frozen/PrismaClientService.js';
import { PrismaCustomerService } from '../organization/infrastructure/data/frozen/PrismaCustomerService.js';
import { PrismaProductService } from '../organization/infrastructure/data/frozen/PrismaProductService.js';
import { PrismaProjectService } from '../organization/infrastructure/data/frozen/PrismaProjectService.js';
import { PrismaSystemStore } from '../organization/infrastructure/data/prisma/identity/PrismaSystemStore.js';
import { PrismaOrgDirectory } from '../organization/infrastructure/data/prisma/PrismaOrgDirectory.js';
import { PrismaOrgSetup } from '../organization/infrastructure/data/prisma/PrismaOrgSetup.js';
import { PrismaOrgWrites } from '../organization/infrastructure/data/prisma/PrismaOrgWrites.js';
import { PrismaPeopleStore } from '../organization/infrastructure/data/prisma/PrismaPeopleStore.js';
import { PrismaRepositoryService } from '../organization/infrastructure/data/prisma/PrismaRepositoryService.js';
import { PrismaSiteStore } from '../organization/infrastructure/data/prisma/PrismaSiteStore.js';
import {
  ApprovalService,
  getApprovalService,
  registerApprovalService,
} from '../platform/core/agent-approvals/ApprovalService.js';
import { startApprovalSweep } from '../platform/core/agent-approvals/sweep.js';
import {
  getSignalOutbox,
  registerSignalOutbox,
} from '../platform/core/agent-signals/SignalOutbox.port.js';
import { registerEditorTools } from '../platform/core/agent-toolsets/EditorTools.port.js';
import { AuditingCrStateProjection } from '../platform/core/audit/AuditingCrStateProjection.js';
import {
  DeploymentInfoService,
  registerDeploymentInfo,
} from '../platform/core/deployment/DeploymentInfoService.js';
import {
  AGENT_APPROVAL_SWEEP_MS,
  AGENT_APPROVAL_TTL_MINUTES,
} from '../platform/core/domain/settings/agent-approvals.js';
import { AGENT_SIGNAL_SWEEP_MS } from '../platform/core/domain/settings/agent-interface.js';
import {
  ASK_DEFAULT_MODEL,
  ASK_NEVER_SUCCEEDED_WINDOW,
  ASK_TIMEOUT_MS,
} from '../platform/core/domain/settings/ask.js';
import { ATTACHMENT_UNREFERENCED_RETENTION_HOURS } from '../platform/core/domain/settings/attachments.js';
import { BOT_HOOK_DISPATCH_MS } from '../platform/core/domain/settings/bot-hooks.js';
import { SEED_JUDGE_MODEL } from '../platform/core/domain/settings/cr-test-rig.js';
import {
  DECIDE_ACT,
  DECIDE_MAX_IN_FLIGHT,
  DECIDE_TIMEOUT_MS,
} from '../platform/core/domain/settings/decide.js';
import {
  DISPATCH_ACTED_WINDOW_MS,
  DISPATCH_ACTS,
  DISPATCH_CHECK_FETCH_MS,
  DISPATCH_CHURN_FRESHNESS_MS,
  DISPATCH_DECISION,
  DISPATCH_FETCH_MS,
  DISPATCH_IMPACT_CONCURRENCY,
  DISPATCH_IMPACT_LEASE_MS,
  DISPATCH_IMPACT_MAX_PER_PASS,
  DISPATCH_IMPACT_PER_CUSTOMER,
  DISPATCH_IMPACT_POLL_MS,
  DISPATCH_IMPACT_RUNTIME_MS,
  DISPATCH_JUDGE_MAX_PER_DAY,
  DISPATCH_JUDGE_RETRY_MS,
  DISPATCH_MAX_IMPLEMENTING,
  DISPATCH_MAX_INTERRUPT_RESUMES,
  DISPATCH_MAX_REDOS_PER_CHANGE_REQUEST,
  DISPATCH_MAX_STARTS_PER_HOUR,
  DISPATCH_OVERLAP_MAX_PER_PASS,
  DISPATCH_OVERLAP_POLL_MS,
  DISPATCH_SCORE_MAX_PER_DAY,
  DISPATCH_STOP_AFTER,
  DISPATCH_UNBLOCK_ACTS,
  HEARTBEAT_STALE_INTERVALS,
  NEXT_TO_RUN_HISTORY_READ,
  NEXT_TO_RUN_READ_DEDUPE_MS,
  NEXT_TO_RUN_TRIES_PER_SPELL,
  UNBLOCK_BACKOFF_MS,
  UNBLOCK_GRACE_MS,
  UNBLOCK_MAX_ACTS_PER_SPELL,
  UNBLOCK_MAX_WAIT_RETRIES,
  UNBLOCK_READ_TIMEOUT_MS,
} from '../platform/core/domain/settings/dispatcher.js';
import { frozenValue } from '../platform/core/domain/settings/frozen.js';
import {
  HEADLESS_MAX_TOOL_CALLS,
  HEADLESS_MAX_TURNS,
  HEADLESS_SOFT_TURN_CAP_SHARE,
} from '../platform/core/domain/settings/harnesses.js';
import { headlessRunCapsOf } from '../platform/core/domain/settings/headless-limits.js';
import {
  IN_FLIGHT_DONE_WINDOW_MS,
  IN_FLIGHT_NOT_PICKED_UP_AFTER_MS,
  IN_FLIGHT_QUIET_AFTER_MS,
  IN_FLIGHT_WAIT_LATE_MS,
  IN_FLIGHT_WAIT_OVERDUE_MS,
} from '../platform/core/domain/settings/in-flight.js';
import { SETTINGS } from '../platform/core/domain/settings/index.js';
import {
  INTAKE_HEADLESS_HEARTBEAT_TIMEOUT_MS,
  INTAKE_HEADLESS_MAXIMUM_ATTEMPTS,
  INTAKE_HEADLESS_START_TO_CLOSE_TIMEOUT_MS,
} from '../platform/core/domain/settings/intake.js';
import { FLIGHT_RECORDER_BUFFER } from '../platform/core/domain/settings/observability.js';
import { PRODUCT_AREA_SYNC_DEPTH } from '../platform/core/domain/settings/product-subjects.js';
import {
  PRODUCT_TICKETS_ENABLED,
  PRODUCT_TICKETS_INTERVAL_MS,
  PRODUCT_TICKETS_MAX_ATTEMPTS,
  PRODUCT_TICKETS_MAX_NEW_ITEMS_PER_DAY,
  PRODUCT_TICKETS_REMINDER_DAYS,
  PRODUCT_TICKETS_SUMMARY_MAX_LENGTH,
  PRODUCT_TICKETS_WAIT_AFTER_EDIT_MINUTES,
} from '../platform/core/domain/settings/product-tickets.js';
import { BASE_CONFLICT_PROPOSE_MS } from '../platform/core/domain/settings/review-and-ship.js';
import {
  RUN_ANALYSIS_FAILURE_MAXIMUM_ATTEMPTS,
  RUN_ANALYSIS_HEARTBEAT_TIMEOUT_MS,
  RUN_ANALYSIS_MAXIMUM_ATTEMPTS,
  RUN_ANALYSIS_READ_BUDGET,
  RUN_ANALYSIS_RETRY_BACKOFF_COEFFICIENT,
  RUN_ANALYSIS_RETRY_INITIAL_INTERVAL_MS,
  RUN_ANALYSIS_RETRY_MAXIMUM_INTERVAL_MS,
  RUN_ANALYSIS_START_TO_CLOSE_TIMEOUT_MS,
  RUN_ASK_TOOL,
} from '../platform/core/domain/settings/run-analysis.js';
import { RUN_AUDIT_SWEEP_INTERVAL_MS } from '../platform/core/domain/settings/run-audit.js';
import {
  RUN_RECORD_LOG_RETENTION_HOURS,
  RUN_RECORD_SWEEP_INTERVAL_MS,
} from '../platform/core/domain/settings/run-record.js';
import { RUN_RETROSPECTIVE_RECONCILE_MS } from '../platform/core/domain/settings/run-retrospectives.js';
import {
  AGENT_SESSION_IDLE_TIMEOUT_MS,
  AGENT_SESSION_MAX_CONCURRENT,
} from '../platform/core/domain/settings/sessions.js';
import { GLOBAL_SCOPE, type SettingScope } from '../platform/core/domain/settings/setting.js';
import {
  TARGET_CHAT_IDLE_MINUTES,
  TARGET_CHAT_SWEEP_INTERVAL_MS,
} from '../platform/core/domain/settings/target-chat.js';
import {
  WORK_SIGNAL_STALE_DAYS,
  WORK_SIGNAL_SWEEP_MS,
} from '../platform/core/domain/settings/work-agent-interface.js';
import {
  CR_REAPER_FAILED_GRACE_DAYS,
  CR_REAPER_FORCE_KILLED,
  CR_REAPER_INTERVAL_MS,
  CR_REAPER_MODE,
  WORKFLOW_AUTO_RETRY_CAP,
} from '../platform/core/domain/settings/workflow.js';
import { BackupReadinessCheck } from '../platform/core/health/BackupReadinessCheck.js';
import { DispatchHeartbeatReadinessCheck } from '../platform/core/health/DispatchHeartbeatReadinessCheck.js';
import { DispatchHeldReadinessCheck } from '../platform/core/health/DispatchHeldReadinessCheck.js';
import { DispatchProgressReadinessCheck } from '../platform/core/health/DispatchProgressReadinessCheck.js';
import {
  DISK_FULL_GB,
  DISK_LOW_GB,
  FreeDiskReadinessCheck,
} from '../platform/core/health/FreeDiskReadinessCheck.js';
import { ModelUsesReadinessCheck } from '../platform/core/health/ModelUsesReadinessCheck.js';
import { PingReadinessCheck } from '../platform/core/health/PingReadinessCheck.js';
import { ProvidersReadinessCheck } from '../platform/core/health/ProvidersReadinessCheck.js';
import { ReadinessGuardedWorkflowEngine } from '../platform/core/health/ReadinessGuardedWorkflowEngine.js';
import { RepoEnvReadinessCheck } from '../platform/core/health/RepoEnvReadinessCheck.js';
import { RuntimeDiagnosticsReadinessCheck } from '../platform/core/health/RuntimeDiagnosticsReadinessCheck.js';
import { systemStatus } from '../platform/core/health/report.js';
import { SettingsReadinessCheck } from '../platform/core/health/SettingsReadinessCheck.js';
import { SubscriptionsReadinessCheck } from '../platform/core/health/SubscriptionsReadinessCheck.js';
import { WorkflowTaskSweepReadinessCheck } from '../platform/core/health/WorkflowTaskSweepReadinessCheck.js';
import { emitAudit, registerAuditEmitter } from '../platform/core/ports/AuditEmitter.port.js';
import { registerEmbeddingProvider } from '../platform/core/ports/EmbeddingProvider.port.js';
import { registerFlightRecorder } from '../platform/core/ports/FlightRecorder.port.js';
import {
  getFrozenSettings,
  registerFrozenSettings,
} from '../platform/core/ports/FrozenSettings.port.js';
import { registerNotificationService } from '../platform/core/ports/NotificationService.port.js';
import { registerPersonPreferences } from '../platform/core/ports/PersonPreferences.port.js';
import {
  listReadinessChecks,
  registerReadinessCheck,
  resetReadinessChecks,
} from '../platform/core/ports/ReadinessCheck.port.js';
import { registerRemediation } from '../platform/core/ports/Remediation.port.js';
import {
  InMemoryRemediationProposalStore,
  registerRemediationProposalStore,
} from '../platform/core/ports/RemediationProposalStore.port.js';
import { registerSettingOverrides } from '../platform/core/ports/SettingOverrides.port.js';
import { getSettings, registerSettings } from '../platform/core/ports/Settings.port.js';
import { registerSimilarityIndex } from '../platform/core/ports/SimilarityIndex.port.js';
import { registerSiteSettingsStore } from '../platform/core/ports/SiteSettingsStore.port.js';
import {
  getSubjectCustomers,
  registerSubjectFact,
  registerSubjectResolvers,
} from '../platform/core/ports/SubjectCustomers.port.js';
import { type BootValues, readBootValues } from '../platform/core/settings/boot.js';
import { SettingsService } from '../platform/core/settings/SettingsService.js';
import { settingScopeChain } from '../platform/core/settings/scope-chain.js';
import { settingsRead } from '../platform/core/settings/settings-read.js';
import { checkEditorTools } from '../platform/features/agent-interface/editor.routes.js';
// The invariant monitor's last look at the workflows, for the `workflows.replay` check.
import { lastWorkflowTaskSweep } from '../platform/features/invariants/workflowTaskSweep.js';
// K2 — the remediation catalog lives in the feature layer (it orchestrates
// control.ts + the session port); the composition root wires it like any adapter.
import { WiredRemediation } from '../platform/features/operator/wiredRemediation.js';
import { FsDeploymentSnapshotReader } from '../platform/infrastructure/data/disk/deployment/FsDeploymentSnapshotReader.js';
import { PgVectorSimilarityIndex } from '../platform/infrastructure/data/frozen/PgVectorSimilarityIndex.js';
import { PrismaNotificationService } from '../platform/infrastructure/data/frozen/PrismaNotificationService.js';
import { PrismaApprovalRequests } from '../platform/infrastructure/data/prisma/PrismaApprovalRequests.js';
import { PrismaFrozenSettings } from '../platform/infrastructure/data/prisma/PrismaFrozenSettings.js';
import { PrismaGlobalAssignmentsCheck } from '../platform/infrastructure/data/prisma/PrismaGlobalAssignmentsCheck.js';
import { PrismaPendingMigrationsCheck } from '../platform/infrastructure/data/prisma/PrismaPendingMigrationsCheck.js';
import { PrismaPersonPreferences } from '../platform/infrastructure/data/prisma/PrismaPersonPreferences.js';
import { PrismaSettingOverrides } from '../platform/infrastructure/data/prisma/PrismaSettingOverrides.js';
import { PrismaSignalOutbox } from '../platform/infrastructure/data/prisma/PrismaSignalOutbox.js';
import { PrismaSiteSettingsStore } from '../platform/infrastructure/data/prisma/PrismaSiteSettingsStore.js';
import { LexicalSimilarityIndex } from '../platform/infrastructure/data/similarity/LexicalSimilarityIndex.js';
import { VoyageEmbeddingProvider } from '../platform/infrastructure/data/similarity/VoyageEmbeddingProvider.js';
import { readBackupReport } from '../platform/infrastructure/disk/backup-report.js';
import { freeDiskSpace } from '../platform/infrastructure/disk/free-space.js';
import {
  createPortFaultWrapper,
  parseFaultPolicy,
} from '../platform/infrastructure/fault-injection/portFaults.js';
import { InMemoryFlightRecorder } from '../platform/infrastructure/observability/InMemoryFlightRecorder.js';
import { PinoAuditEmitter } from '../platform/infrastructure/observability/PinoAuditEmitter.js';
import { getTracer } from '../platform/infrastructure/otel/tracer.js';
import { TemporalWorkerQueueCheck } from '../platform/infrastructure/temporal/TemporalWorkerQueueCheck.js';
import { coreActivity } from '../product/core/activity/core-activity.js';
import { registerWorkActivity, WorkActivity } from '../product/core/activity/work-activity.js';
import {
  AreaService,
  getAreaService,
  getAreaService as getAreaServiceForSite,
  registerAreaService,
} from '../product/core/areas/AreaService.js';
import {
  AreaSynchronizationService,
  getAreaSynchronizationService,
  registerAreaSynchronizationService,
} from '../product/core/areas/AreaSynchronizationService.js';
import { productAskStarts } from '../product/core/assist-starts/subjects.js';
import {
  AttachmentOpsWorker,
  startAttachmentOps,
} from '../product/core/attachment-ops/AttachmentOpsWorker.js';
import {
  captureIdea as captureProductIdea,
  captureIdea as captureSiteIdea,
  captureNote as captureSiteNote,
  removeNote as removeSiteNote,
} from '../product/core/capture/capture.js';
import {
  DescriptionService,
  registerDescriptionService,
} from '../product/core/descriptions/DescriptionService.js';
import { IdeaService, registerIdeaService } from '../product/core/ideas/IdeaService.js';
import { NoteService, registerNoteService } from '../product/core/notes/NoteService.js';
import { SetterAccess } from '../product/core/policy/setter-access.js';
import {
  getWorkByPolicy,
  registerWorkByPolicy,
  WorkByPolicy,
} from '../product/core/policy/work-by-policy.js';
import { registerAreaStore } from '../product/core/ports/AreaStore.port.js';
import {
  getAttachmentOps,
  registerAttachmentOps,
} from '../product/core/ports/AttachmentOps.port.js';
import { registerDescriptionStore } from '../product/core/ports/DescriptionStore.port.js';
import { registerFeatureLinkStore } from '../product/core/ports/FeatureLinkStore.port.js';
import { registerFeatureStore } from '../product/core/ports/FeatureStore.port.js';
import { registerIdeaStore } from '../product/core/ports/IdeaStore.port.js';
import { registerNoteStore } from '../product/core/ports/NoteStore.port.js';
import {
  getPlanCheckStore,
  registerPlanCheckStore,
} from '../product/core/ports/PlanCheckStore.port.js';
import { registerPlanFilingStore } from '../product/core/ports/PlanFilingStore.port.js';
import { getPlanFitJudge, registerPlanFitJudge } from '../product/core/ports/PlanFitJudge.port.js';
import {
  getProductReceipts,
  registerProductReceipts,
} from '../product/core/ports/ProductReceipts.port.js';
import {
  getSimilarRequestJudge,
  registerSimilarRequestJudge,
} from '../product/core/ports/SimilarRequestJudge.port.js';
import { registerTicketBoardAdmin } from '../product/core/ports/TicketBoardAdmin.port.js';
import {
  getTicketBoardConnections,
  registerTicketBoardConnections,
} from '../product/core/ports/TicketBoardConnections.port.js';
import { registerTicketBoardControls } from '../product/core/ports/TicketBoardControls.port.js';
import { registerTicketBoards } from '../product/core/ports/TicketBoards.port.js';
import { registerTicketTriageJudge } from '../product/core/ports/TicketTriageJudge.port.js';
import { registerTicketTriageStore } from '../product/core/ports/TicketTriageStore.port.js';
import { registerTicketWork } from '../product/core/ports/TicketWork.port.js';
import { ProductOwnerHolds } from '../product/core/requests/owner-holds.js';
import { productCode } from '../product/core/site/code-guide.js';
import { RequestControls, registerRequestControls } from '../product/core/site/request-controls.js';
import { registerSiteEvents, SiteEvents } from '../product/core/site/site-events.js';
import {
  getSiteFunctionalAreas,
  registerSiteFunctionalAreas,
  SiteFunctionalAreas,
} from '../product/core/site/site-functional-areas.js';
import {
  registerSiteIntakeReview,
  SiteIntakeReview,
} from '../product/core/site/site-intake-review.js';
import {
  getSiteQuestions,
  registerSiteQuestions,
  SiteQuestions,
} from '../product/core/site/site-questions.js';
import {
  getSiteRequests,
  getSiteRequests as getSiteRequestsForWrites,
  registerSiteRequests,
  SiteRequests,
} from '../product/core/site/site-requests.js';
import { registerSiteSimilar, SiteSimilar } from '../product/core/site/site-similar.js';
import { registerSiteStatus, SiteStatus } from '../product/core/site/site-status.js';
import {
  registerSiteWorkPolicies,
  SiteWorkPolicies,
} from '../product/core/site/site-work-policy.js';
import {
  getSiteWorkProposals,
  registerSiteWorkProposals,
  SiteWorkProposals,
} from '../product/core/site/site-work-proposals.js';
import { registerSiteWrites, SiteWrites } from '../product/core/site/site-writes.js';
import { productSubjectResolvers } from '../product/core/subject-customers.js';
import { ownerFiles } from '../product/core/subject-files/file-subjects.js';
import {
  getSubjectAttachmentService as getSubjectFilesForSite,
  registerSubjectAttachmentService,
  SubjectAttachmentService,
} from '../product/core/subject-files/SubjectAttachmentService.js';
import {
  getProductReadService,
  getProductReadService as getProductReadsForSite,
  ProductReadService,
  registerProductReadService,
} from '../product/core/subjects/ProductReadService.js';
import { subjectKinds } from '../product/core/subjects/SubjectKinds.js';
import { registerSubjectService, SubjectService } from '../product/core/subjects/SubjectService.js';
import { TicketBoardAdminService } from '../product/core/tickets/TicketBoardAdminService.js';
import { TicketStatusMirror } from '../product/core/tickets/TicketStatusMirror.js';
import { TicketTriagePreview } from '../product/core/tickets/TicketTriagePreview.js';
import { TicketTriageService } from '../product/core/tickets/TicketTriageService.js';
import {
  getTicketProposalFacts,
  registerTicketProposalFacts,
  TicketProposalFacts,
} from '../product/core/tickets/ticket-proposal-facts.js';
import { TicketWorkOrdering } from '../product/core/tickets/ticket-work-order.js';
import { fileProposedWork } from '../product/core/work/file-proposed-work.js';
import {
  PlanFilingService,
  registerPlanFilingService,
} from '../product/core/work/PlanFilingService.js';
import {
  getProductWorkService as getProductWorkForSite,
  ProductWorkService,
  registerProductWorkService,
} from '../product/core/work/ProductWorkService.js';
import { PlanContextReader } from '../product/core/work/plan-context.js';
import { PlanFiler } from '../product/core/work/plan-file.js';
import { PlanFiles } from '../product/core/work/plan-files.js';
import { siteAskReads } from '../product/features/agent-interface/site-reads.js';
import {
  registerProductActExecutors,
  registerProductToolset,
} from '../product/features/agent-interface/tools.js';
import { PrismaAreaMappings } from '../product/infrastructure/data/prisma/PrismaAreaMappings.js';
import { PrismaAreaStore } from '../product/infrastructure/data/prisma/PrismaAreaStore.js';
import { PrismaAreaSynchronizationStore } from '../product/infrastructure/data/prisma/PrismaAreaSynchronizationStore.js';
import { PrismaAttachmentOps } from '../product/infrastructure/data/prisma/PrismaAttachmentOps.js';
import { PrismaDescriptionStore } from '../product/infrastructure/data/prisma/PrismaDescriptionStore.js';
import { PrismaFeatureLinkStore } from '../product/infrastructure/data/prisma/PrismaFeatureLinkStore.js';
import { PrismaFeatureStore } from '../product/infrastructure/data/prisma/PrismaFeatureStore.js';
import { PrismaIdeaStore } from '../product/infrastructure/data/prisma/PrismaIdeaStore.js';
import { PrismaNoteStore } from '../product/infrastructure/data/prisma/PrismaNoteStore.js';
import { PrismaPlanCheckStore } from '../product/infrastructure/data/prisma/PrismaPlanCheckStore.js';
import { PrismaPlanFilingStore } from '../product/infrastructure/data/prisma/PrismaPlanFilingStore.js';
import { PrismaProductReceipts } from '../product/infrastructure/data/prisma/PrismaProductReceipts.js';
import { PrismaProductWorkPolicy } from '../product/infrastructure/data/prisma/PrismaProductWorkPolicy.js';
import { PrismaRequestHolds } from '../product/infrastructure/data/prisma/PrismaRequestHolds.js';
import { PrismaTicketBoardConnections } from '../product/infrastructure/data/prisma/PrismaTicketBoardConnections.js';
import { PrismaTicketPreviews } from '../product/infrastructure/data/prisma/PrismaTicketPreviews.js';
import { PrismaTicketTriageFailures } from '../product/infrastructure/data/prisma/PrismaTicketTriageFailures.js';
import { PrismaTicketTriageStore } from '../product/infrastructure/data/prisma/PrismaTicketTriageStore.js';
import { PrismaTicketWorkLinks } from '../product/infrastructure/data/prisma/PrismaTicketWorkLinks.js';
import { AskPlanFitJudge } from '../product/infrastructure/models/AskPlanFitJudge.js';
import { AskSimilarRequestJudge } from '../product/infrastructure/models/AskSimilarRequestJudge.js';
import { AskTicketTriageJudge } from '../product/infrastructure/models/AskTicketTriageJudge.js';
import { MondayTicketBoards } from '../product/infrastructure/monday/MondayTicketBoards.js';
import { startAreaSynchronization } from '../product/infrastructure/sweeps/startAreaSynchronization.js';
import { startTicketTriage } from '../product/infrastructure/sweeps/startTicketTriage.js';
import { startWorkByPolicy } from '../product/infrastructure/sweeps/startWorkByPolicy.js';
import { currentRunIds } from '../run-context.js';
import { registerBenchRuns } from '../run-insights/core/bench/runs/bench-runs.js';
import { BotHooks, registerBotHooks } from '../run-insights/core/bot-hooks/BotHooks.js';
import {
  BotHookDispatcher,
  registerBotHookDispatcher,
} from '../run-insights/core/bot-hooks/Dispatcher.js';
import {
  ImprovementSuggestionService,
  registerImprovementSuggestionService,
} from '../run-insights/core/improvement-suggestions/ImprovementSuggestionService.js';
import {
  type RogoRepository,
  registerImprovementReads,
} from '../run-insights/core/improvement-suggestions/reads.js';
import { registerRunQuestions } from '../run-insights/core/ports/RunQuestions.port.js';
import { announcingSystemAnswers } from '../run-insights/core/run-analysis/announcing-analyses.js';
import { CheckRegistry } from '../run-insights/core/run-analysis/checks/rule-check.js';
import { buildRunConversationPurpose } from '../run-insights/core/run-analysis/conversations/purpose.js';
import {
  RUN_ANALYSIS_SESSION_FEATURE,
  RUN_CONVERSATION_ACTIVITY,
  RunConversations,
} from '../run-insights/core/run-analysis/conversations/RunConversations.js';
import { analysisContractOf } from '../run-insights/core/run-analysis/kinds/contract.js';
import { runQuestionKind } from '../run-insights/core/run-analysis/kinds/run-question.js';
import {
  getModelAnalyst,
  ModelAnalyst,
  RUN_ANALYSIS_ACTIVITY,
  registerModelAnalyst,
} from '../run-insights/core/run-analysis/model/model-analyst.js';
import {
  getRunAnalysisReads,
  registerRunAnalysisReads,
} from '../run-insights/core/run-analysis/model/reads.js';
import { StepRunQuestions } from '../run-insights/core/run-analysis/model/step-questions.js';
import type { AnalysisStore } from '../run-insights/core/run-analysis/ports/AnalysisStore.port.js';
import type { RunCheckouts } from '../run-insights/core/run-analysis/ports/RunCheckouts.port.js';
import {
  getRunAnalysisService,
  RunAnalysisService,
  registerRunAnalysisService,
} from '../run-insights/core/run-analysis/RunAnalysisService.js';
import { registerAuditChecks } from '../run-insights/core/run-audit/check-sets.js';
import {
  RunAuditService,
  registerRunAuditService,
} from '../run-insights/core/run-audit/RunAuditService.js';
import { RunAuditSweeper } from '../run-insights/core/run-audit/RunAuditSweeper.js';
import { defaultAssemblers } from '../run-insights/core/run-record/assemble/index.js';
import { RunRecorder } from '../run-insights/core/run-record/RunRecorder.js';
import { sweepOnce } from '../run-insights/core/run-record/sweep.js';
import {
  FindingDecisions,
  registerFindingDecisions,
} from '../run-insights/core/run-retrospectives/FindingDecisions.js';
import { RetrospectiveReconciler } from '../run-insights/core/run-retrospectives/Reconciler.js';
import {
  getRunRetrospectiveService,
  RunRetrospectiveService,
  registerRunRetrospectiveService,
} from '../run-insights/core/run-retrospectives/RunRetrospectiveService.js';
import { TechDebtFiler } from '../run-insights/core/run-retrospectives/TechDebtFiler.js';
import { defaultRetrospectiveTypes } from '../run-insights/core/run-retrospectives/types/index.js';
import { registerBotToolsets } from '../run-insights/features/bot-tools/mcp.routes.js';
import { runInsightsSubjectResolvers } from '../run-insights/features/bot-tools/subject-customers.js';
// The work tracking agent interface's act tools register their approval executors here (1.3).
import { registerBotCardExecutors } from '../run-insights/features/bot-tools/tools.js';
import { analysisKinds } from '../run-insights/infrastructure/analysis-kinds.js';
import { developmentAttemptCapture } from '../run-insights/infrastructure/bench/activity-replay/attempt-start.js';
import { observeStart } from '../run-insights/infrastructure/bench/activity-replay/observe-start.js';
import {
  apiDirOf,
  benchChildEnv,
  CliBenchRunner,
  spawnDetached,
} from '../run-insights/infrastructure/bench/CliBenchRunner.js';
import {
  ProcAdmissionProbe,
  ProcBenchProcesses,
} from '../run-insights/infrastructure/bench/processes.js';
import { FileBenchReportStore } from '../run-insights/infrastructure/data/disk/bench/FileBenchReportStore.js';
import { PrismaBenchRunStore } from '../run-insights/infrastructure/data/prisma/bench/PrismaBenchRunStore.js';
import { PrismaBotHookStore } from '../run-insights/infrastructure/data/prisma/bot-hooks/PrismaBotHookStore.js';
import { PrismaPastEvents } from '../run-insights/infrastructure/data/prisma/bot-hooks/PrismaPastEvents.js';
import { PrismaImprovementSuggestionStore } from '../run-insights/infrastructure/data/prisma/improvement-suggestions/PrismaImprovementSuggestionStore.js';
import { PrismaAnalysisStore } from '../run-insights/infrastructure/data/prisma/run-analysis/PrismaAnalysisStore.js';
import { PrismaConversationStore } from '../run-insights/infrastructure/data/prisma/run-analysis/PrismaConversationStore.js';
import { PrismaFindingStore } from '../run-insights/infrastructure/data/prisma/run-analysis/PrismaFindingStore.js';
import { PrismaRunAuditStore } from '../run-insights/infrastructure/data/prisma/run-audit/PrismaRunAuditStore.js';
import { PrismaCaptureLedger } from '../run-insights/infrastructure/data/prisma/run-record/PrismaCaptureLedger.js';
import { PrismaRunRecordCatalog } from '../run-insights/infrastructure/data/prisma/run-record/PrismaRunRecordCatalog.js';
import { PrismaRunRecordReader } from '../run-insights/infrastructure/data/prisma/run-record/PrismaRunRecordReader.js';
import { PrismaRunRecordWork } from '../run-insights/infrastructure/data/prisma/run-record/PrismaRunRecordWork.js';
import { PrismaRunRecordWriter } from '../run-insights/infrastructure/data/prisma/run-record/PrismaRunRecordWriter.js';
import { PrismaRunSources } from '../run-insights/infrastructure/data/prisma/run-record/PrismaRunSources.js';
import { PrismaSealedOutbox } from '../run-insights/infrastructure/data/prisma/run-record/PrismaSealedOutbox.js';
import { startRunRecordSweep } from '../run-insights/infrastructure/data/prisma/run-record/RunRecordSweeper.js';
import { PrismaRunRetrospectiveStore } from '../run-insights/infrastructure/data/prisma/run-retrospectives/PrismaRunRetrospectiveStore.js';
import { CrStoreHarnessTranscripts } from '../run-insights/infrastructure/data/store/run-record/CrStoreHarnessTranscripts.js';
import { BotHookConsumer } from '../run-insights/infrastructure/events/bot-hooks/BotHookConsumer.js';
import { startBotHookDispatch } from '../run-insights/infrastructure/events/bot-hooks/dispatch-loop.js';
import { HttpHookSender } from '../run-insights/infrastructure/events/bot-hooks/HttpHookSender.js';
import { RunAuditConsumer } from '../run-insights/infrastructure/events/run-audit/RunAuditConsumer.js';
import { startRunAuditSweep } from '../run-insights/infrastructure/events/run-audit/sweep-loop.js';
import { RunRecorderConsumer } from '../run-insights/infrastructure/events/run-record/RunRecorderConsumer.js';
import { RunRetrospectiveConsumer } from '../run-insights/infrastructure/events/run-retrospectives/RunRetrospectiveConsumer.js';
import { startRetrospectiveReconcile } from '../run-insights/infrastructure/events/run-retrospectives/reconcile-loop.js';
import { GitRunCheckouts } from '../run-insights/infrastructure/git/run-analysis/GitRunCheckouts.js';
import { GitRunCodeArchive } from '../run-insights/infrastructure/git/run-record/GitRunCodeArchive.js';
import { LokiRunLogSource } from '../run-insights/infrastructure/observability/run-record/LokiRunLogSource.js';
import { TemporalAnalysisLauncher } from '../run-insights/infrastructure/temporal/run-analysis/TemporalAnalysisLauncher.js';
import { TemporalHistorySource } from '../run-insights/infrastructure/temporal/run-record/TemporalHistorySource.js';
import { absentOn } from '../shared/core/domain/absent-on.js';
import { onRogoViewer, Viewer } from '../shared/core/domain/access-scope.js';
import { readRepoGitSettings } from '../shared/core/domain/repo-git-settings.js';
import { SecretBox } from '../shared/core/domain/secrets.js';
import { composeClonePath } from '../shared/core/domain/slug.js';
import type { Agent as AgentRow } from '../shared/core/domain/types.js';
import { getNextActions, registerNextActions } from '../shared/core/next-actions/index.js';
import { PlaceEventHub } from '../shared/core/place-events/PlaceEventHub.js';
import { getDb, registerDb } from '../shared/core/ports/Db.port.js';
import { registerDispatcherPauses } from '../shared/core/ports/DispatcherPauses.port.js';
import {
  getEventLogRepository,
  registerEventLogRepository,
} from '../shared/core/ports/EventLogRepository.port.js';
import {
  getEventPublisher,
  registerEventPublisher,
} from '../shared/core/ports/EventPublisher.port.js';
import { registerGitAuthProvider } from '../shared/core/ports/GitAuthProvider.port.js';
import { getGitService, registerGitService } from '../shared/core/ports/GitService.port.js';
import {
  getPlaceEventFeed,
  getPlaceEvents,
  registerPlaceEvents,
} from '../shared/core/ports/PlaceEvents.port.js';
import { getRedis, registerRedis } from '../shared/core/ports/Redis.port.js';
import { registerRunTemps } from '../shared/core/ports/RunTemps.port.js';
import {
  getTemporalClient,
  registerTemporalClient,
} from '../shared/core/ports/TemporalClient.port.js';
import { registerWorkerRestart } from '../shared/core/ports/WorkerRestart.port.js';
import {
  getWorkflowEngine,
  registerWorkflowEngine,
} from '../shared/core/ports/WorkflowEngine.port.js';
import { claimVerifierCodeServer } from '../shared/features/agent-tools/citation.js';
import { workingTreeReadTools } from '../shared/features/agent-tools/search.js';
import { DatabaseRuntime } from '../shared/infrastructure/data/prisma/DatabaseRuntime.js';
import { PrismaBlobStore } from '../shared/infrastructure/data/prisma/PrismaBlobStore.js';
import { PrismaDbAdapter } from '../shared/infrastructure/data/prisma/PrismaDbAdapter.js';
import { PrismaEventLog } from '../shared/infrastructure/data/prisma/PrismaEventLog.js';
import { PrismaEventLogRepository } from '../shared/infrastructure/data/prisma/PrismaEventLogRepository.js';
import { PrismaSweepCursors } from '../shared/infrastructure/data/prisma/PrismaSweepCursors.js';
import { PrismaSweepLeases } from '../shared/infrastructure/data/prisma/PrismaSweepLeases.js';
import { DurableEventPublisher } from '../shared/infrastructure/events/DurableEventPublisher.js';
import {
  EventDeliveryRelay,
  startEventDeliveryRelay,
} from '../shared/infrastructure/events/EventDeliveryRelay.js';
import type { IEventConsumer } from '../shared/infrastructure/events/IEventConsumer.js';
import { RedisSessionEventRelay } from '../shared/infrastructure/events/RedisSessionEventRelay.js';
import { RedisStreamsEventPublisher } from '../shared/infrastructure/events/RedisStreamsEventPublisher.js';
import { RedisWorkerRestart } from '../shared/infrastructure/events/RedisWorkerRestart.js';
import { attachRedisLogging } from '../shared/infrastructure/events/redis/attachRedisLogging.js';
import { IoRedisAdapter } from '../shared/infrastructure/events/redis/IoRedisAdapter.js';
import { retireEventArchiver } from '../shared/infrastructure/events/retireEventArchiver.js';
import { StreamConsumerLoop } from '../shared/infrastructure/events/StreamConsumerLoop.js';
import { setupConsumerGroups } from '../shared/infrastructure/events/setupConsumerGroups.js';
import { processGitExecution } from '../shared/infrastructure/git/GitExecution.js';
import { GitHubAppAuthProvider } from '../shared/infrastructure/git/GitHubAppAuthProvider.js';
import { fsFallback, noteFsFailure } from '../shared/infrastructure/git/git-failure.js';
import { ReadOnlyWorktrees } from '../shared/infrastructure/git/ReadOnlyWorktrees.js';
import { SimpleGitService } from '../shared/infrastructure/git/SimpleGitService.js';
import { StubGitAuthProvider } from '../shared/infrastructure/git/StubGitAuthProvider.js';
import { captureWorkspace } from '../shared/infrastructure/git/workspace.js';
import { openRunTemp } from '../shared/infrastructure/process/run-temp.js';
import { TemporalActivityHeartbeat } from '../shared/infrastructure/temporal/heartbeat.js';
import { TemporalClientAdapter } from '../shared/infrastructure/temporal/TemporalClientAdapter.js';
import { TemporalWorkflowEngine } from '../shared/infrastructure/temporal/TemporalWorkflowEngine.js';
import {
  type WorkerPorts,
  workerPortsFromRegistry,
} from '../shared/infrastructure/temporal/worker-ports.js';
import { API_VERSION } from '../version.js';
import { workFactsOf } from '../work-tracking/core/agent-interface/facts.js';
import { namesOf } from '../work-tracking/core/agent-interface/reads.js';
import { WorkSignals } from '../work-tracking/core/agent-interface/signals.js';
import { GuardedWorkItemCompletion } from '../work-tracking/core/agent-interface/work-item-completion.js';
import { FactsWorkStatus } from '../work-tracking/core/agent-interface/work-status.js';
import { workItemAskStart } from '../work-tracking/core/assist-starts/work-item.js';
import { AttachmentAccessService } from '../work-tracking/core/attachments/attachment-access.js';
import { AttachmentContent } from '../work-tracking/core/attachments/attachment-content.js';
import { AttachmentsService } from '../work-tracking/core/attachments/attachments.js';
import { attachmentSubjectResolvers } from '../work-tracking/core/attachments/subject-customers.js';
import { MOCKUP_GUIDE } from '../work-tracking/core/domain/mockup.js';
import { registerArchiveReader } from '../work-tracking/core/ports/ArchiveReader.port.js';
import {
  getAttachmentAccess,
  registerAttachmentAccess,
} from '../work-tracking/core/ports/AttachmentAccess.port.js';
import { registerAttachmentContent } from '../work-tracking/core/ports/AttachmentContent.port.js';
import {
  AttachmentOwnerRegistry,
  getAttachmentOwners,
  registerAttachmentOwners,
} from '../work-tracking/core/ports/AttachmentOwners.port.js';
import {
  getAttachments,
  getAttachments as getAttachmentsForSite,
  registerAttachments,
} from '../work-tracking/core/ports/Attachments.port.js';
import {
  getAuthorPeople,
  registerAuthorPeople,
} from '../work-tracking/core/ports/AuthorPeople.port.js';
import { registerChatTarget } from '../work-tracking/core/ports/ChatTargets.port.js';
import {
  getForwardedQuestions as getForwardedQuestionsForSite,
  registerForwardedQuestions,
} from '../work-tracking/core/ports/ForwardedQuestions.port.js';
import {
  getRecordedAuthors,
  getRecordedAuthors as getRecordedAuthorsForSite,
  registerRecordedAuthors,
} from '../work-tracking/core/ports/RecordedAuthors.port.js';
import {
  getRepositoryFunctionalAreas,
  registerRepositoryFunctionalAreas,
} from '../work-tracking/core/ports/RepositoryFunctionalAreas.port.js';
import {
  getRequestReads,
  registerRequestReads,
} from '../work-tracking/core/ports/RequestReads.port.js';
import {
  getRequestSignals,
  registerRequestSignals,
} from '../work-tracking/core/ports/RequestSignals.port.js';
import {
  getRequestWrites as getRequestWritesForSite,
  registerRequestWrites,
} from '../work-tracking/core/ports/RequestWrites.port.js';
import {
  getWorkItemChangeRequests,
  registerWorkItemChangeRequests,
} from '../work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { registerWorkItemCompletion } from '../work-tracking/core/ports/WorkItemCompletion.port.js';
import {
  getWorkItemCreator,
  registerWorkItemCreator,
} from '../work-tracking/core/ports/WorkItemCreator.port.js';
import {
  getWorkItemEdits,
  registerWorkItemEdits,
} from '../work-tracking/core/ports/WorkItemEdits.port.js';
import {
  getWorkItemFiles,
  registerWorkItemFiles,
} from '../work-tracking/core/ports/WorkItemFiles.port.js';
import {
  getWorkItemOrders,
  registerWorkItemOrders,
} from '../work-tracking/core/ports/WorkItemOrders.port.js';
import {
  getWorkItemProposals,
  registerWorkItemProposals,
} from '../work-tracking/core/ports/WorkItemProposals.port.js';
import {
  getWorkItemReader,
  registerWorkItemReader,
} from '../work-tracking/core/ports/WorkItemReader.port.js';
import {
  getWorkItemsInFlight,
  registerWorkItemsInFlight,
} from '../work-tracking/core/ports/WorkItemsInFlight.port.js';
import { getWorkStatus, registerWorkStatus } from '../work-tracking/core/ports/WorkStatus.port.js';
import { TARGET_CHAT_FEATURE } from '../work-tracking/core/target-chat/feature.js';
import { buildTargetChatPurpose } from '../work-tracking/core/target-chat/purpose.js';
import { startTargetChatSweep } from '../work-tracking/core/target-chat/sweep.js';
import {
  registerTargetChatService,
  TargetChatService,
} from '../work-tracking/core/target-chat/TargetChatService.js';
import { buildFormTarget, formTarget } from '../work-tracking/core/target-chat/targets/form.js';
import { suggestFunctionalAreas } from '../work-tracking/core/work-items/aids/suggest-functional-areas.js';
import { workItemAskFacts } from '../work-tracking/core/work-items/ask-facts.js';
import { RecordedAuthorResolver } from '../work-tracking/core/work-items/authors.js';
import {
  WORK_ITEM_TARGET,
  workItemChatSubjects,
  workItemChatTools,
  workItemRepositoriesOf,
} from '../work-tracking/core/work-items/chat-target.js';
import { WorkItemForwardedQuestions } from '../work-tracking/core/work-items/forwarded-questions.js';
import { FunctionalAreaCatalog } from '../work-tracking/core/work-items/functional-area-catalog.js';
import {
  putWorkItemOrder as putRequestAfter,
  WorkItemOrdersService,
} from '../work-tracking/core/work-items/order-service.js';
import {
  getForwardedQuestionStore,
  registerForwardedQuestionStore,
} from '../work-tracking/core/work-items/ports/ForwardedQuestionStore.port.js';
import { registerFunctionalAreaCatalog } from '../work-tracking/core/work-items/ports/FunctionalAreaCatalog.port.js';
import { registerWorkItemLog } from '../work-tracking/core/work-items/ports/WorkItemLog.port.js';
import {
  getWorkItemNoteStore,
  registerWorkItemNoteStore,
} from '../work-tracking/core/work-items/ports/WorkItemNoteStore.port.js';
import {
  getWorkItemStore,
  registerWorkItemStore,
} from '../work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { WorkItemProposalsService } from '../work-tracking/core/work-items/proposals.js';
import { RepositoryFunctionalAreasService } from '../work-tracking/core/work-items/repository-functional-areas.js';
import { RequestCancellationService } from '../work-tracking/core/work-items/request-cancellation.js';
import { RequestPlaceEvents } from '../work-tracking/core/work-items/request-place-events.js';
import { WorkItemRequestReads } from '../work-tracking/core/work-items/request-reads.js';
import { WorkItemRequestWrites } from '../work-tracking/core/work-items/request-writes.js';
import { signalWorkItem as signalRequest } from '../work-tracking/core/work-items/signal.js';
import { workItemSubjectResolvers } from '../work-tracking/core/work-items/subject-customers.js';
import { WorkItemChangeRequestsService } from '../work-tracking/core/work-items/work-item-change-requests.js';
import { WorkItemCreatorService } from '../work-tracking/core/work-items/work-item-creator.js';
import { WorkItemEditsService } from '../work-tracking/core/work-items/work-item-edits.js';
import { WorkItemFilesService } from '../work-tracking/core/work-items/work-item-files.js';
import { WorkItemReaderService } from '../work-tracking/core/work-items/work-item-reader.js';
import { WorkItemWaitsService } from '../work-tracking/core/work-items/work-item-waits.js';
import { WorkItemsInFlightService } from '../work-tracking/core/work-items/work-items-in-flight.js';
import { registerWorkActExecutors } from '../work-tracking/features/agent-interface/act-tools.js';
import { registerWorkToolset } from '../work-tracking/features/agent-interface/mcp.routes.js';
import { ZipArchiveReader } from '../work-tracking/infrastructure/data/archive/attachments/ZipArchiveReader.js';
import { FsChatFolders } from '../work-tracking/infrastructure/data/disk/target-chat/FsChatFolders.js';
import { PrismaWorkSignalSweepLease } from '../work-tracking/infrastructure/data/prisma/agent-interface/PrismaWorkSignalSweepLease.js';
import { PrismaAttachmentStore } from '../work-tracking/infrastructure/data/prisma/attachments/PrismaAttachmentStore.js';
import { PrismaTargetChatStore } from '../work-tracking/infrastructure/data/prisma/target-chat/PrismaTargetChatStore.js';
import {
  bugFieldsStore,
  epicFieldsStore,
  initiativeFieldsStore,
  requestFieldsStore,
  techDebtFieldsStore,
} from '../work-tracking/infrastructure/data/prisma/work-items/kind-fields.js';
import { PrismaForwardedQuestionStore } from '../work-tracking/infrastructure/data/prisma/work-items/PrismaForwardedQuestionStore.js';
import { PrismaWorkItemNoteStore } from '../work-tracking/infrastructure/data/prisma/work-items/PrismaWorkItemNoteStore.js';
import { PrismaWorkItemProposalStore } from '../work-tracking/infrastructure/data/prisma/work-items/PrismaWorkItemProposalStore.js';
import { PrismaWorkItemStore } from '../work-tracking/infrastructure/data/prisma/work-items/PrismaWorkItemStore.js';
import {
  startWorkSignalSweep,
  WorkSignalWatchConsumer,
} from '../work-tracking/infrastructure/events/WorkSignalWatchConsumer.js';
import { EDITOR_TOOLS } from './editor-tools.js';
import { nextActionsService } from './next-action-subjects.js';
import { ComposedRequestWork } from './request-work.js';
import { runToolTable } from './run-tools.js';
import { type ProcessDiagnostics, wireRuntimeDiagnostics } from './runtime-diagnostics.js';
import { TicketStatusConsumer } from './ticket-status-consumer.js';
import { TicketTriageFailuresCheck } from './ticket-triage-failures-check.js';
import { ComposedTicketWork } from './ticket-work.js';
import { WorkPolicyConsumer } from './work-policy-consumer.js';

const SCORING = Viewer.rogo('overlap and impact scoring read every customer queue');

// What `wireSharedPorts()` hands back: the raw handles the process must close
// on shutdown. Both processes (api, worker) get one.
export interface SharedHandles {
  // The analyses' checkouts, for the api's sweep of what a crash left
  // (_plans/cr-retro/run-analysis-service.md, 6.2).
  runAnalysisCheckouts: RunCheckouts;
  // The conversations' read-only checkouts (_plans/chats-read-code.md, 1.4): built where the git
  // service is, mounted and released by the api's base conversation.
  conversationCheckouts: WorkspaceCheckouts;
  prisma: PrismaClient;
  database: DatabaseRuntime;
  diagnostics: ProcessDiagnostics;
  redisClient: Redis;
  stopEventDelivery: () => Promise<void>;
  temporalConnection: Connection;
  // The loopback MCP host an ACP harness reaches Rogo's session tools through
  // — one per process (api and worker both run sessions of some kind).
  sessionToolHost: SessionToolHttpHost;
  // PipelineView's typical step times: the api refreshes them hourly from
  // index.ts; the worker never asks for "slow".
  typicalTimes: TypicalTimes;
  // The settings registry's concrete reader and store: the api registers a feature's own writer
  // of its setting on the one, and drops the other's cache after that feature's write (6.1).
  settings: SettingsHandles;
  // The restart-effect settings as this process read them at boot (settings-registry 6.2): what
  // the composition roots hand the timers, caps and windows they build.
  boot: BootValues;
}

export interface SettingsHandles {
  service: SettingsService;
  overrides: PrismaSettingOverrides;
}

// The api process's extras on top of the shared handles.
export interface ApiHandles {
  productAttachments: { start(): () => void };
  productAreaSynchronization: { start(): () => void };
  productTicketTriage: { start(): () => void };
  // The ticket boards' status mirror (_plans/monday-ticket-triage.md, 4.3): the consumer the boot
  // path hands `startConsumers`.
  productTicketStatus: { consumer: TicketStatusConsumer };
  productWorkPolicy: { consumer: WorkPolicyConsumer; start(): () => void };
  // Run records (_plans/cr-retro/run-analysis-service.md, phase 4): the
  // consumer the boot path hands `startConsumers`, and the sweeper it starts.
  runRecording: RunRecording;
  // Run retrospectives (_plans/cr-retro/run-retrospective-service.md, phase 4): the consumer the
  // boot path hands `startConsumers`, and the reconciler it starts.
  runRetrospectives: RunRetrospectives;
  // The run audit (_plans/cr-retro/run-audit-service.md, 3.4): the consumer the boot path hands
  // `startConsumers`, and the sweeper it starts.
  runAudit: RunAuditing;
  // Bot hooks (_plans/cr-retro/improvement-bot.md, 2.3, 2.4): the consumer the boot path hands
  // `startConsumers`, and the dispatcher's timer it starts.
  botHooks: BotHooking;
  // Target chat (_plans/target-chat-and-attachments.md, 3.6): what boot parks after a restart, and
  // the idle sweep's timer.
  targetChat: TargetChatting;
  // A merge conflict's proposals (_plans/merge-conflict-with-main.md 2.4): the loop's timer.
  baseConflicts: BaseConflictProposing;
  // Decisions (_plans/jev/jev-pilots-implementation.md 4.2): the consumer the boot path hands
  // `startConsumers`, and the backstop it runs once the consumers are up.
  decisions: Deciding;
  // Agent approvals (_plans/change-request-agent-interface.md, 2.4, 2.6): the pass boot runs once
  // (recovery of interrupted executions, expiry) and the sweep's timer.
  agentApprovals: AgentApproving;
  // Agent signals (_plans/change-request-agent-interface.md, 5.1–5.3, 5.7): the consumer the boot
  // path hands `startConsumers`, the relay boot runs once, and the sweep's timer.
  agentSignals: AgentSignalling;
  // Work signals (_plans/work-tracking-agent-interface.md, 4.2, 4.3): the watch's consumer the
  // boot path hands `startConsumers` (both its groups), the relay boot runs once, and the sweep's
  // timer.
  workSignals: WorkSignalling;
  // A person's step-ins (_plans/mvp-rework/04-join-any-session.md): the ends consumer the boot path
  // hands `startConsumers`.
  stepIns: { consumer: IEventConsumer };
  // The conversations' workspaces (_plans/chats-read-code.md, 1.6): boot releases what the
  // sessions the api stopped under held, and the sweep's timer.
  conversationWorkspaces: ConversationWorkspacing;
  // The transcript sweep (_plans/one-cr-store.md 7.3): the timer that copies an ended attempt whose
  // worker died before its copy.
  transcripts: { startSweep(): () => void };
}

export interface ConversationWorkspacing {
  // The keys `hostedSessions.recover()` parked: their conversations' workspaces released.
  releaseRecovered(keys: readonly string[]): void;
  startSweep(): () => void;
}

export interface WorkSignalling {
  consumer: WorkSignalWatchConsumer;
  // Publishes what the outbox holds unpublished of `work.signal.*`; how many it published.
  relay(): Promise<number>;
  startSweep(): () => void;
}

export interface AgentSignalling {
  consumer: IEventConsumer;
  // Publishes what the outbox holds unpublished; how many it published.
  relay(): Promise<number>;
  startSweep(): () => void;
}

export interface AgentApproving {
  sweep(): Promise<unknown>;
  startSweep(): () => void;
}

export interface Deciding {
  consumer: IEventConsumer;
  // Every blocked change request whose current park has no row, asked; how many were.
  backstop(): Promise<number>;
}

export interface BaseConflictProposing {
  startPropose(): () => void;
}

export interface TargetChatting {
  recover(): Promise<number>;
  startSweep(): () => void;
}

export interface BotHooking {
  consumer: IEventConsumer;
  startDispatch(): () => void;
}

export interface RunAuditing {
  consumer: IEventConsumer;
  startSweep(): () => void;
}

export interface RunRetrospectives {
  consumer: IEventConsumer;
  startReconcile(): () => void;
}

export interface RunRecording {
  consumer: IEventConsumer;
  startSweep(): () => void;
  // The snapshots a person's, a System's or a service's question `as: 'now'` takes.
  recorder: RunRecorder;
}

export type InfrastructureHandles = SharedHandles & ApiHandles;

// Intake similarity (Phase 4). The adapter is an EXPLICIT choice — env.ts
// refuses to boot on pgvector without VOYAGE_API_KEY, so there is nothing to
// sniff or fall back to here.
function wireSimilarityIndex(prisma: PrismaClient): void {
  if (env.SIMILARITY_ADAPTER === 'pgvector') {
    // env.ts already exits at boot when the key is missing; re-assert here so
    // this stays fail-loud rather than leaning on a cast.
    const apiKey = env.VOYAGE_API_KEY;
    if (!apiKey) throw new Error('SIMILARITY_ADAPTER=pgvector requires VOYAGE_API_KEY');
    const embeddings = new VoyageEmbeddingProvider(apiKey);
    registerEmbeddingProvider(embeddings);
    registerSimilarityIndex(new PgVectorSimilarityIndex(prisma, embeddings));
    return;
  }
  registerSimilarityIndex(new LexicalSimilarityIndex());
}

// The composition root, in three parts (architecture-review Phase 4):
//
//   wireSharedPorts()  — everything BOTH processes need: db + every Prisma
//                        service, git, the activity catalog + executor + agent
//                        factory, tickets, events, contracts, decision memory,
//                        the Temporal client. The worker and the api both call
//                        it (the entrypoint has already migrated + seeded).
//   wireApiPorts()     — what only the api process owns: live interactive
//                        sessions (`IAgentSessionService` + runner + log),
//                        the artifact drop store, the flight recorder, the
//                        operator's remediation catalog. Socket.IO attaches in
//                        index.ts. The worker never calls this, so
//                        `getAgentSessionService()` throws in that process.
//   wireWorkerPorts()  — the plain `WorkerPorts` object the activities close
//                        over (see temporal/worker-ports.ts): no session
//                        service member, so an activity cannot even name one.
//
// `wireInfrastructurePorts()` below is the one-process convenience (scripts
// that run inside the api container): shared + api.

// Rogo's `read_file`, `search_files` and `list_files` over the directory a run works in: what an
// ACP harness with no reading tool of its own is handed (`sessionToolsFor`). The listing is taken
// at each call, so a writing run sees what it wrote.
const workingTreeTools: WorkingTreeTools = (cwd, limit) =>
  workingTreeReadTools({
    readWorking: workspaceFileReader(cwd),
    listWorking: () => listRepoFiles(cwd),
    responseLimit: limit ?? responseLimitOf(null),
  });

// dsh-plugin-harness Phase 2 / code-harness-architecture B3 — harness `dsh`,
// DeepSeek Harness over ACP (`dsh --profile acp`) through the shared session
// and headless runner, with its launch profile. Its runtime is
// `harness-runtimes/dsh/`, found from this process's own location
// (harness-root.ts), so it is registered unconditionally; a checkout without
// `pnpm harnesses:install` fails on the spawn path, naming the missing binary
// and the command, not at boot.
//
// All three ports in one place: the headless runner, the interactive session
// runner and the user-session launcher. Returns the headless runner so the
// record/replay wiring below can wrap it (DD8).
function registerDshHarness(
  log: ReturnType<typeof getLogger>,
  sessionToolHost: SessionToolHttpHost,
): IHeadlessAgentRunner {
  const profile = createDshLaunchProfile({ dataDir: env.DATA_DIR });
  assertResumeDeclared(harnessCapabilities('dsh'), profile);
  const presetVersions = new CachingPresetVersions({ presetsFor: findProviderPresets });
  const config = {
    profile,
    routes: getProviderRegistry(),
    probe: getProviderProbe(),
    // The live budget prices requests as they land (D9); read at run time,
    // since the pricer is registered after the harnesses.
    pricer: getModelRequestPricer,
    // The preset version each run starts under (D8), read through the kind's
    // preset API when the run asks, since those are registered at boot too.
    presetVersion: presetVersions.of.bind(presetVersions),
    host: sessionToolHost,
    dataDir: env.DATA_DIR,
    workingTreeTools,
  };
  log.info({ stateDir: profile.stateDir(env.DATA_DIR) }, 'dsh.harness.registered');
  const headless = new AcpHeadlessRunner(config, log);
  registerHeadlessRunner('dsh', headless);
  registerSessionRunner('dsh', new AcpSessionRunner(config, log));
  registerUserSessionLauncher('dsh', new DshUserSessionLauncher());
  return headless;
}

// The gate in front of a subscription harness's runner (subscription-fallback
// D6, D8): every headless run on the harness holds a slot on its subscription.
//
// Each subscription harness's own runner (or its recorder) is kept here too: a
// run that fails over to another harness's link runs on that harness's runner,
// never through a second gate, so it holds one lease at a time.
const subscriptionRunners = new Map<HarnessId, IHeadlessAgentRunner>();

// The work signals' relay (_plans/work-tracking-agent-interface.md, 4.4), set by `wireWorkSignals`
// in the api; the proposals service, wired before it in `wireSharedPorts`, calls it through here.
let workSignalRelay: (() => Promise<number>) | null = null;

function subscriptionGate(
  harness: HarnessId,
  runner: IHeadlessAgentRunner,
  log: ReturnType<typeof getLogger>,
): IHeadlessAgentRunner {
  subscriptionRunners.set(harness, runner);
  return observeStart(
    env,
    harness,
    new SubscriptionGate({
      harness,
      runner,
      runners: () => subscriptionRunners,
      store: getSubscriptionStore,
      logger: log,
    }),
  );
}

export function codexConfigForHost(
  profile: ReturnType<typeof createCodexLaunchProfile>,
  sessionToolHost: SessionToolHttpHost,
) {
  return {
    profile,
    ownsModelAccess: ownsModelAccess(harnessCapabilities('codex')),
    routes: getProviderRegistry(),
    host: sessionToolHost,
    dataDir: env.DATA_DIR,
    workingTreeTools,
  };
}

// subscription-fallback D2 — harness `codex`, OpenAI's Codex over ACP
// (`codex-acp`) on the operator's ChatGPT plan, headless (and hosted for a step-in's chat). It owns its
// model access (`route: null`, D3); its login lives under its state dir, and
// its usage is read off its app server when stale (D7). Returns the headless
// runner so the gate and the record/replay wiring can wrap it.
function registerCodexHarness(
  log: ReturnType<typeof getLogger>,
  sessionToolHost: SessionToolHttpHost,
): IHeadlessAgentRunner {
  const profile = createCodexLaunchProfile({ dataDir: env.DATA_DIR });
  assertResumeDeclared(harnessCapabilities('codex'), profile);
  const codexHome = profile.stateDir(env.DATA_DIR);
  registerSubscriptionLogin('codex', new CodexSubscriptionLogin(codexHome));
  registerSubscriptionUsageProbe(
    'codex',
    new CodexUsageProbe({
      command: () => assertHarnessInstalled('codex', 'codex'),
      env: () => codexBaseEnv(process.env, codexHome),
    }),
  );
  log.info({ stateDir: codexHome }, 'codex.harness.registered');
  const config = codexConfigForHost(profile, sessionToolHost);
  // Hosted only for a person's step-in chat on a Codex run (04-join-any-session, step 8).
  registerSessionRunner('codex', new AcpSessionRunner(config, log));
  return new AcpHeadlessRunner(config, log);
}

// subscription-fallback D2 — harness `grok`, xAI's Grok Build over ACP
// (`grok agent stdio`) on the operator's SuperGrok plan, headless (and hosted for a step-in's chat). It owns
// its model access (`route: null`, D3) and reports no plan usage: it switches
// on its errors only (D7).
function registerGrokHarness(
  log: ReturnType<typeof getLogger>,
  sessionToolHost: SessionToolHttpHost,
): IHeadlessAgentRunner {
  const profile = createGrokLaunchProfile({ dataDir: env.DATA_DIR });
  assertResumeDeclared(harnessCapabilities('grok'), profile);
  const grokHome = profile.stateDir(env.DATA_DIR);
  registerSubscriptionLogin('grok', new GrokSubscriptionLogin(grokHome));
  log.info({ stateDir: grokHome }, 'grok.harness.registered');
  const config = {
    profile,
    ownsModelAccess: ownsModelAccess(harnessCapabilities('grok')),
    routes: getProviderRegistry(),
    host: sessionToolHost,
    dataDir: env.DATA_DIR,
    workingTreeTools,
  };
  // Hosted only for a person's step-in chat on a Grok run (04-join-any-session, step 8).
  registerSessionRunner('grok', new AcpSessionRunner(config, log));
  return new AcpHeadlessRunner(config, log);
}

// The e2e specs' scripted subscription harnesses (D13): the real gates in
// front of stand-in runners and logins — the failover spec's steps, and the
// per-CR scripts under `$DATA_DIR/e2e-scripts/` a `scripted` step plays. Refused in production; a
// no-op unless `SUBSCRIPTION_STUB` is set.
function registerSubscriptionStub(log: ReturnType<typeof getLogger>): void {
  const stub = parseSubscriptionStub(env.SUBSCRIPTION_STUB, env.NODE_ENV === 'production');
  if (stub === null || env.CLAUDE_RUN_REPLAY_DIR !== undefined) return;
  log.warn('subscription.stub.active — SUBSCRIPTION_STUB is set');
  // A stubbed harness has no plan to read: no probe runs the real CLI.
  resetSubscriptionUsageProbes();
  for (const harness of subscriptionHarnesses()) {
    registerSubscriptionLogin(harness, stubLogin(stub, harness));
    registerHeadlessRunner(
      harness,
      subscriptionGate(harness, stubRunner(stub, harness, { dataDir: env.DATA_DIR }), log),
    );
  }
}

// Decide (_plans/jev/jev-pilots-implementation.md 2.5): typed questions to a decision model,
// recorded in `change_requests.model_decisions` — for the api and the worker alike. The model speaks
// System One over the provider rows, TypeSafe direct or OpenRouter (any kind that declares the
// wire): the URL per box, the key from this process's env by the name the registry derives
// (`ROGO_PROVIDER_<ID>_KEY`). Which entry a purpose asks, and its fallbacks, is its model
// use, chosen on the Model uses page. Without a route for the use's model or any of its fallbacks
// the purpose abstains `no_route`: nothing is sent and no row is written.
function wireDecide(prisma: PrismaClient, boot: BootValues): void {
  registerDecisionModel(
    new SystemOneDecisionModel({ registry: getProviderRegistry(), env: process.env }),
  );
  registerDecisionLog(new PrismaDecisionLog(prisma));
  // What an answer did on its own (7.2): written only once a purpose acts — the change request's
  // fact, in the CR store (one-cr-store 6.4); its decision stays in the log.
  registerDecisionActions(new CrStoreDecisionActions(getCrStore, getDecisionLog));
  registerModelUses(new PrismaModelUses(prisma, { registry: getProviderRegistry() }));
  // Park triage's reads (4.1): the ports the snapshot reads, and the blocked list.
  registerParkFacts(new PrismaParkFacts(prisma));
  // The gate comment ledger's outcome labels (5.3): a gate's trail, from the CR's worktree.
  registerGateTrails(new GitGateTrails());
  configureDecide({
    timeoutMs: boot.get(DECIDE_TIMEOUT_MS),
    maxInFlight: boot.get(DECIDE_MAX_IN_FLIGHT),
    act: boot.get(DECIDE_ACT),
    captureContent: env.CAPTURE_AGENT_CONTENT,
  });
  // A purpose ROGO_DECIDE_ACT lists whose primary model has no threshold switches nothing on: said
  // once at boot, off the boot path (7.1). Reads nothing while the list is empty.
  void warnActWithoutThreshold(getLogger());
}

// Model rates (CR-14), for the api and the worker alike: the reviewed snapshot, read once per
// process; the operator's overrides (`models.model_rate_overrides`), read fresh on every price
// call; and the service over both, which the pricer and the Providers page ask. The models that
// need a rate are the catalog's subscription profiles whose harness reports no USD figure — read
// off each harness's declared capability, so no harness is named here.
function wireModelRates(prisma: PrismaClient): void {
  registerModelRateOverrides(new PrismaModelRateOverrides(prisma));
  registerModelRates(
    new ModelRatesService({
      snapshot: new FileRatesSnapshot(),
      overrides: getModelRateOverrides(),
      neededModels: neededRateModels(
        allExecutionProfiles(),
        (profile) => harnessCapabilities(profile.harness).usdMetered,
      ),
    }),
  );
}

// Ask (chunk 3b): one question to a model, recorded in `model_asks` — on the provider layer
// (llm-provider-design D13): the model's provider row, read per question through the registry, its
// kind's reasoning spelling and free-form settings, and its key from this process's env. In the api
// and the worker alike.
function wireAsk(prisma: PrismaClient, boot: BootValues): void {
  // Ask on the agent the global `ask` assignment names for `agent/ask`, the providers for every
  // other route.
  registerModelCompletion(
    new AssignedAgentCompletion({
      providers: new ProviderCompletion({ registry: getProviderRegistry(), env: process.env }),
      agent: askAgent,
      caps: async (scope) => {
        let at: import('../platform/core/domain/settings/setting.js').SettingScope = {
          level: 'global',
          id: null,
        };
        if (scope?.customerId != null) at = { level: 'customer', id: scope.customerId };
        if (scope?.repositoryId != null) at = { level: 'repository', id: scope.repositoryId };
        const [maxTurns, maxToolCalls, softTurnCapShare] = await Promise.all([
          getSettings().get(HEADLESS_MAX_TURNS, at),
          getSettings().get(HEADLESS_MAX_TOOL_CALLS, at),
          getSettings().get(HEADLESS_SOFT_TURN_CAP_SHARE, at),
        ]);
        return { maxTurns, maxToolCalls, softTurnCapShare };
      },
      runner: (harness) => getHeadlessRunner(harness),
    }),
  );
  registerAskLog(new PrismaAskLog(prisma));
  configureAsk({
    defaultModel: boot.get(ASK_DEFAULT_MODEL),
    timeoutMs: boot.get(ASK_TIMEOUT_MS),
    captureContent: env.CAPTURE_AGENT_CONTENT,
  });
  // The reading claim verifier (verified-review-cycle 3.2): the agent `claim_verifier` resolves to,
  // with the repository's read tools in a look-only copy of the worktree.
  registerClaimVerifier(
    new SubscriptionClaimVerifier(getLogger(), claimVerifierAgent, (cwd) => {
      // Its citation tools over the worktree it reads (model-step-tools 10.6), listed once a run.
      let listed: Promise<string[]> | null = null;
      return claimVerifierCodeServer({
        readWorking: workspaceFileReader(cwd),
        listWorking: () => {
          listed ??= listRepoFiles(cwd);
          return listed;
        },
        responseLimit: responseLimitOf(null),
      });
    }),
  );
  // The judge of a run's ask of the person (_plans/mvp-rework/05-asking-the-person.md): whoever
  // `ask_judge` resolves to at the change request's scope, on its own chain.
  registerAskJudge(
    new SubscriptionAskJudge({
      agentOf: async (request) => {
        const cr =
          request.repositoryId === undefined
            ? await getChangeRequestService().findById(request.changeRequestId)
            : null;
        const repositoryId = request.repositoryId ?? cr?.repositoryId;
        if (repositoryId === undefined) return null;
        const resolved = await getEffectiveAgentResolver().resolve({
          activityType: ASK_JUDGE_ACTIVITY,
          repositoryId,
          changeRequestId: request.changeRequestId,
        });
        const agentId = resolved?.assignment.agentId ?? null;
        return agentId === null ? null : await getAgentService().findById(agentId);
      },
      runner: (harness) => getHeadlessRunner(harness),
      logger: getLogger(),
      // Its read-only facts on the change request (model-step-tools 10.3).
      facts: (request, signal) =>
        askJudgeFactsServer(
          {
            checks: { store: getCrStore(), changeRequests: getChangeRequestService() },
            asks: getPersonAskStore(),
            systemStatus: () => systemStatus(API_VERSION),
            settings: async (query) => {
              const cr = await getChangeRequestService().findById(query.changeRequestId);
              return settingsRead(
                { settings: getSettings(), frozen: getFrozenSettings() },
                { ...query, ...(cr !== null && { repositoryId: cr.repositoryId }) },
              );
            },
          },
          { changeRequestId: request.changeRequestId, activityType: request.activityType },
          signal,
        ),
    }),
  );
}

// The settings registry (_plans/settings-registry/settings-registry.md, 2.4), in the api and the
// worker alike: the overrides table, cached per process for 30 s and dropped on its own write, and
// the reader over it, and each change request's values frozen at its start (3.1). The env
// resolves under a database override (1.6a); a scope's chain is the assignments' chain without
// client and change request (1.2), over the org services above.
// The customer a customer-scope setting is saved for. The settings service has already refused
// any other level the declaration does not allow.
function customerOf(at: SettingScope): string {
  if (at.level !== 'customer')
    throw new Error(`settings: a customer scope was expected, not ${at.level}`);
  return at.id;
}

function wireSettings(prisma: PrismaClient, log: ReturnType<typeof getLogger>): SettingsHandles {
  const overrides = new PrismaSettingOverrides(prisma);
  registerSettingOverrides(overrides);
  const service = new SettingsService({
    overrides,
    chainOf: settingScopeChain(chainForScope),
    env: process.env,
    logger: log,
  });
  registerSettings(service);
  registerFrozenSettings(new PrismaFrozenSettings(prisma));
  return { service, overrides };
}

function wireSampleRegression(
  systemHandlers: Map<string, SystemHandler>,
  verificationRunner: ChildProcessVerificationRunner,
) {
  if (env.NODE_ENV === 'development' && env.ROGO_STACK === 'rogo-core-develop') {
    systemHandlers.set('remote_ci', async (ctx) =>
      verifySampleRegression(
        ctx,
        await getRepositoryService().findById(ctx.repositoryId),
        verificationRunner,
      ),
    );
  }
}

export async function wireSharedPorts(
  processName: 'api' | 'worker' = 'api',
  suggest: typeof suggestFunctionalAreas = suggestFunctionalAreas,
): Promise<SharedHandles> {
  const log = getLogger();
  onRogoViewer({
    run: () => {
      const ids = currentRunIds();
      return ids.changeRequestId ?? ids.intakeId ?? '';
    },
    report: (reason) => {
      log.info({ reason }, 'access.rogo_viewer');
    },
  });

  // Structured-activity contracts. Registered here rather than at import time
  // so a process that never wires infrastructure (a pure unit test) starts
  // with an empty registry and has to say what it wants.
  registerActivityContracts();
  // The run tool table (model-step-tools 1.1): the tools a step's contract names in `stepTools`.
  registerCrRunTools(runToolTable());
  registerFeatureExperiments(new IntakeExperiments());
  // The record parts `cr_record` reads (model-step-tools 5.1).
  registerBuiltInCrParts();

  // J3 — port-level fault injection. Off unless PORT_FAULT_INJECTION is set
  // (refused in production, fail-loud on a bad policy). `faults.wrap(name, impl)`
  // is the identity when no rule targets `name`, so normal boots pay nothing.
  const faults = createPortFaultWrapper(
    parseFaultPolicy(env.PORT_FAULT_INJECTION, env.NODE_ENV === 'production'),
  );
  if (faults.active)
    log.warn('infrastructure.fault_injection.active — PORT_FAULT_INJECTION is set');

  // eslint-disable-next-line prefer-const -- Runtime callbacks can fire before sampler initialization.
  let diagnostics: ProcessDiagnostics | undefined;
  const database = new DatabaseRuntime({
    connectionString: env.DATABASE_URL,
    applicationPoolMax: env.DATABASE_POOL_MAX,
    processName: `${env.ROGO_STACK}/${processName}`,
    onWarning: ({ target, message: detail }) => {
      log.warn({ target, detail }, 'prisma.warn');
    },
    // A failed query is thrown to its caller; retain Prisma's duplicate at debug.
    onError: ({ target, message: detail }) => {
      log.debug(
        { target, detail, runtime: diagnostics?.runtime(), database: diagnostics?.database() },
        'prisma.error',
      );
    },
    beforeClose: () => diagnostics?.close(),
    onTransactionStartFailure: () => {
      log.warn(
        { pool: database.applicationState(), sampled: diagnostics?.database() },
        'database.transaction.start_failed',
      );
    },
    onPoolError: (pool, error) => {
      log.warn(
        { pool, err: error, runtime: diagnostics?.runtime(), database: diagnostics?.database() },
        'database.pool.error',
      );
    },
  });
  await database.start();
  diagnostics = wireRuntimeDiagnostics(database, processName);
  const prisma = database.prisma;
  registerDb(new PrismaDbAdapter(prisma));
  const blobStore = new PrismaBlobStore(prisma);
  registerClientService(new PrismaClientService(prisma));
  registerCustomerService(new PrismaCustomerService(prisma));
  registerProductService(new PrismaProductService(prisma));
  registerProjectService(new PrismaProjectService(prisma));
  registerRepositoryService(new PrismaRepositoryService(prisma));
  const settings = wireSettings(prisma, log);
  // Every restart-effect setting, read once now (settings-registry 1.7, 6.2): a global database
  // override wins over the env variable and the code default. A change applies after a restart.
  const boot = await readBootValues(settings.service, SETTINGS, { env: process.env, log });
  // Claude Code's fan-out caps are live: read per run through the registry (6.2).
  configureSubagentCaps(subagentCapsReader(settings.service));
  // Whether a non-interactive Claude run uses ANTHROPIC_API_KEY: live, per run, and turned off by
  // the runner when the API refuses the key's credit balance.
  configureClaudeCredential(claudeCredentialSwitch(settings.service));
  registerAgentService(new PrismaAgentService(prisma));
  registerProviderRegistry(new PrismaProviderRegistry(prisma));
  wireDecide(prisma, boot);
  wireAsk(prisma, boot);
  // The Providers page: edits recorded in `event_log`, and "fetch models" with
  // this process's provider keys.
  registerProviderAdmin(new PrismaProviderAdmin(prisma));
  wireModelRates(prisma);
  // subscription-fallback D1, D8 — the subscriptions of this environment and
  // the slots held on them.
  registerSubscriptionStore(new PrismaSubscriptionStore(prisma));
  // A plan's month (tokens-and-cost-everywhere 6.3): the published `run_insights.v_plan_month`.
  registerPlanMonths(new PrismaPlanMonths(prisma));
  // D5 rule 1 — whether each subscription harness is logged in here.
  registerSubscriptionLogin('claude_code', new ClaudeSubscriptionLogin());
  registerProviderDiscovery(new HttpProviderDiscovery({ env: process.env }));
  // D8 — a preset entry's save writes the preset through its kind's API.
  for (const [kind, presets] of providerPresetsByKind({ env: process.env })) {
    registerProviderPresets(kind, presets);
  }
  // D11 — is a provider up: its model list within 5 s, a pass kept 30 s.
  registerProviderProbe(
    new CachingProviderProbe(new HttpProviderDiscovery({ env: process.env, timeoutMs: 5000 })),
  );
  registerActivityCatalog(new PrismaActivityCatalog(prisma));
  registerPriorOutputReader(new PrismaPriorOutputReader(prisma));
  registerCoChangeIndex(new GitLogCoChangeIndex(processGitExecution));
  // Decision memory reads the target repo's worktree, not the database —
  // decisions live in the repo so they merge and travel with the code.
  registerDecisionMemory(new WorktreeDecisionMemory());
  // Same worktree-resident discipline for the authored document catalog.
  registerDocumentCatalog(new DiskDocumentCatalog());
  registerDocumentRounds(new RoundDocuments(getCrStore));
  // The known facts (verified-review-cycle 10): proposed from refuted claims, decided by a person,
  // delivered beside the catalog and handed to the change request that writes `_rogo/facts/`.
  registerKnownFactStore(new PrismaKnownFactStore(prisma));
  // Governance core's log lines (run-logging 16): unwired, as in the lint scripts, it is silent.
  registerGovernanceLog(getLogger());
  registerActivityAssignmentService(new PrismaActivityAssignmentService(prisma));
  registerEffectiveAgentResolver(new PrismaEffectiveAgentResolver(prisma));
  registerAssurancePinResolver(new PrismaAssurancePinResolver(prisma));

  // Git auth: only wire the real provider when all three GitHub App vars
  // are set. Otherwise the stub keeps boot working and any route that
  // touches git auth returns 501 with a clear message.
  const gitAuth =
    env.GITHUB_APP_ID !== undefined &&
    env.GITHUB_APP_PRIVATE_KEY !== undefined &&
    env.GITHUB_APP_INSTALLATION_ID !== undefined
      ? new GitHubAppAuthProvider(
          env.GITHUB_APP_ID,
          env.GITHUB_APP_PRIVATE_KEY,
          env.GITHUB_APP_INSTALLATION_ID,
        )
      : new StubGitAuthProvider();
  registerGitAuthProvider(gitAuth);
  if (gitAuth instanceof StubGitAuthProvider) {
    log.warn(
      'GITHUB_APP_* env vars are unset — wired StubGitAuthProvider. Git-touching routes will 501.',
    );
  } else {
    log.info('infrastructure.git.auth.github_app.wired');
  }
  const resolveRepoRoot = repoRootResolver(prisma);
  // Resolve a crId to its on-disk directory name, `cr-<n>-<slug>` — composed
  // from the row's own fields by `crKey`, exactly as `crBranch` composes the
  // branch. A CR whose row has gone (a cleanup racing a removal) falls back to
  // the id, which is what the layout used before and still names a unique
  // directory; no path is ever parsed to recover these fields.
  const resolveCrKey = async (crId: string): Promise<string> => {
    const cr = await prisma.changeRequest.findUnique({
      where: { id: crId },
      select: { crNumber: true, slug: true },
    });
    return cr === null ? `cr-${crId}` : crKey(cr.crNumber, cr.slug);
  };
  // A repo's own env file for its CR checks: `<product>/_local/<repo>/.env`,
  // placed in the worktree at `settings.verification.envPath`
  // (_plans/governed-repo-secrets.md). Keyed by repo for the git service, by CR
  // for the verification runner, which is handed only the CR.
  const repoEnvForRepository = async (repoId: string): Promise<RepoEnvSource | null> => {
    const r = await prisma.repository.findUnique({
      where: { id: repoId },
      select: { clonePath: true, settings: true },
    });
    const file = r?.clonePath ? repoEnvFile(env.SOURCE_ROOT, r.clonePath, 'local') : null;
    if (r === null || file === null) return null;
    const settings = r.settings !== null && typeof r.settings === 'object' ? r.settings : {};
    return { file, ...readRepoEnvSettings(settings as Record<string, unknown>) };
  };
  const repoEnvForChangeRequest = async (crId: string): Promise<RepoEnvSource | null> => {
    const cr = await prisma.changeRequest.findUnique({
      where: { id: crId },
      select: { repositoryId: true },
    });
    return cr === null ? null : repoEnvForRepository(cr.repositoryId);
  };
  const gitService = new SimpleGitService(
    env.SOURCE_ROOT,
    gitAuth,
    resolveRepoRoot,
    resolveCrKey,
    repoEnvForRepository,
    // Every worktree is locked with its owner, `rogo:<stack>:<crId>` (box-disk-maintenance 5.6).
    env.ROGO_STACK,
    undefined,
    processGitExecution,
    // Who Rogo's commits on a repository are by: its `settings.git` identity, else Rogo Bot.
    async (repoId) => {
      const r = await prisma.repository.findUnique({
        where: { id: repoId },
        select: { settings: true },
      });
      const settings = r?.settings !== null && typeof r?.settings === 'object' ? r.settings : {};
      return readRepoGitSettings(settings as Record<string, unknown>).author;
    },
    async (crId) => {
      await getExperimentCheckouts().remove(crExperimentsOwner(crId));
      await getSiblingCheckouts().release(crId);
    },
  );
  const siblings = new ReadOnlyWorktrees({
    execution: processGitExecution,
    baseDir: path.join(env.DATA_DIR, 'worktrees', 'cr-siblings'),
    owner: (id) => siblingsOwnerReason(env.ROGO_STACK, id),
    sourceRoot: env.SOURCE_ROOT,
    resolveRepoRoot,
    git: gitService,
    repositories: new PrismaRepositoryService(prisma),
    logger: log,
  });
  registerSiblingCheckouts({
    prepare: async (crId, pins) => {
      const { dirs } = await siblings.prepare(crId, pins);
      return { dirs: dirs.map(({ repositoryId, path: dir }) => ({ repositoryId, path: dir })) };
    },
    release: (crId) => siblings.release(crId),
  });
  registerExperimentCheckouts(
    new GitExperimentCheckouts({
      execution: processGitExecution,
      dataDir: env.DATA_DIR,
      sourceRoot: env.SOURCE_ROOT,
      resolveRepoRoot,
      git: gitService,
      repositories: new PrismaRepositoryService(prisma),
    }),
  );
  // J3 — faultable: e.g. fail cleanupCrWorktree to prove cancel still completes.
  registerGitService(faults.wrap('GitService', gitService));
  registerWorkspace(new GitWorkspace(getGitService()));
  // Plan files share the confined CR-folder workspace; retention owns their durable bytes.
  // The plan is the CR store's (one-cr-store 9.2): read there, written there and then exported.
  registerPlanFileStore(new CrStorePlanFileStore());
  registerDevUnixAccountService(new PrismaDevUnixAccountService(prisma));
  // Phase 8 — verification runner + the host-agnostic change integrator.
  // The IntegratorResolver is the single host conditional (P8-D5); it hands
  // cr_closer a LocalGitIntegrator for file:// repos so pnpm check never
  // reaches Octokit.
  const repoEnvKeys = new RepoEnvKeyReader(env.SOURCE_ROOT, undefined, processGitExecution);
  const verificationRunner = new ChildProcessVerificationRunner(
    repoEnvForChangeRequest,
    {
      leases: verificationRunLeases(prisma),
      stack: env.ROGO_STACK,
      browsers: new PlaywrightBrowserProvisioner(browserRoot(env)),
      stateRoot: path.join(env.DATA_DIR, 'verification-runs'),
      requiredKeyGaps: (crId) => verificationKeyGaps(prisma, repoEnvKeys, crId),
    },
    async (crId) => {
      const cr = await prisma.changeRequest.findUnique({
        where: { id: crId },
        select: { baseSha: true },
      });
      return cr?.baseSha ?? null;
    },
    repoEnvForRepository,
  );
  registerVerificationRunner(verificationRunner);
  registerCompletionWorkspaceFactory(new CompletionWorkspaceFactory());
  // Repo checks run once per tree (developer-loop-speed-and-judge-convergence 2.2).
  registerKeptChecksStore(new PrismaKeptChecksStore(prisma));
  // box-disk-maintenance 5.2 — the preview's ownership labels: this stack, and
  // the CR that owns the worktree by THIS stack's rows (exactly one, or none).
  const previewDeployer = new ChildProcessPreviewDeployer({
    stack: env.ROGO_STACK,
    resolveOwner: async (worktreePath) => {
      const rows = await prisma.changeRequest.findMany({
        where: { worktreePath },
        select: { id: true, repositoryId: true },
        take: 2,
      });
      const [row] = rows;
      return rows.length === 1 && row !== undefined
        ? { crId: row.id, repoId: row.repositoryId }
        : null;
    },
  });
  registerPreviewDeployer(previewDeployer);
  const integratorResolver = new IntegratorResolver(gitService, gitAuth);
  registerIntegratorResolver(integratorResolver);
  registerChangeRequestService(new PrismaChangeRequestService(prisma, blobStore));
  // Stage 2 chunk 4c — the CR workflow's published port: what another
  // feature (change request intake, work items) may ask of the CRs.
  registerChangeRequestGateway(
    new CoreChangeRequestGateway({
      warn: (message, fields) => {
        getLogger().warn(fields, message);
      },
    }),
  );
  // The functional area store (_plans/initiatives-and-epics/detailed-design-stage1.md):
  // every repository's code map, compiled off its default branch and kept in
  // memory. The api's routes read it; its refresh timer starts in index.ts.
  const publishedAreaRefresh = new PublishedCodeMapRefreshEvents();
  registerFunctionalAreaStore(
    new InMemoryFunctionalAreaStore(
      gitService,
      new PrismaRepositoryService(prisma),
      () => new Date(),
      new PrismaCodeMapRevisionStore(prisma),
      publishedAreaRefresh,
    ),
  );

  // Work items (_plans/initiatives-and-epics/detailed-design-stage1.md):
  // the work item store with one fields store per kind, and the org data it
  // reads. Shared: a headless change request intake reads its work item in
  // the worker (stage 2, chunk 4e).
  // Attachments: metadata in work_tracking, content in shared blobs; legacy disk bytes migrate
  // under the sweep lease. Shared: the worker's headless intake reads a work item's files.
  const attachmentStore = new PrismaAttachmentStore(
    prisma,
    path.join(env.DATA_DIR, 'attachments'),
    blobStore,
    new PrismaSweepLeases(prisma),
    { logger: getLogger() },
  );
  // Work tracking may not import the logger (depcruise): its lines go through this (run-logging 13.1).
  registerWorkItemLog(getLogger());
  const archives = new ZipArchiveReader();
  registerArchiveReader(archives);
  registerAttachmentContent(new AttachmentContent(archives));
  registerAttachmentAccess(
    new AttachmentAccessService({
      attachments: getAttachments,
      owners: getAttachmentOwners,
      subjects: getSubjectCustomers,
    }),
  );
  registerAttachments(
    new AttachmentsService({
      store: attachmentStore,
      archives,
      retentionHours: boot.get(ATTACHMENT_UNREFERENCED_RETENTION_HOURS),
      logger: getLogger(),
      holder: env.HOSTNAME,
    }),
  );
  registerWorkItemStore(
    new PrismaWorkItemStore(
      prisma,
      {
        initiative: initiativeFieldsStore,
        epic: epicFieldsStore,
        request: requestFieldsStore,
        bug: bugFieldsStore,
        tech_debt: techDebtFieldsStore,
      },
      // The linked change requests' progress, through the CR store's adapter in the
      // completion's transaction (one-cr-store 10.1).
      async (tx, crIds) =>
        new Map(
          [...(await progressOfIn(tx, crIds))].map(([crId, read]) => [
            crId,
            {
              state: read.progress.state,
              generation: read.progress.state.generation,
              seq: read.progress.state.seq,
              updatedAt: read.progress.updatedAt,
            },
          ]),
        ),
      // A work item's files, linked in its save's transaction (2.4).
      attachmentStore.ownerLinks('work_item', ATTACHMENT_MAX_PER_OWNER),
    ),
  );
  registerOrgDirectory(new PrismaOrgDirectory(prisma));
  // Its published ports (stage 2, chunk 4d), over its own store: a work item
  // as change request intake reads it, and which CRs a work item has.
  registerWorkItemReader(new WorkItemReaderService());
  registerWorkItemNoteStore(new PrismaWorkItemNoteStore(prisma));
  registerForwardedQuestionStore(new PrismaForwardedQuestionStore(prisma));
  registerForwardedQuestions(
    new WorkItemForwardedQuestions({
      store: getForwardedQuestionStore,
      changed: (customerId, id) => signalRequest(customerId, id),
    }),
  );
  registerRecordedAuthors(new RecordedAuthorResolver(getAuthorPeople));
  registerWorkItemCompletion(new GuardedWorkItemCompletion());
  registerWorkStatus(new FactsWorkStatus({ facts: workFactsOf, names: namesOf }));
  registerRequestReads(
    new WorkItemRequestReads({
      store: getWorkItemStore,
      notes: getWorkItemNoteStore,
      attachments: getAttachments,
      authors: getRecordedAuthors,
    }),
  );
  registerWorkItemFiles(
    new WorkItemFilesService({
      store: getWorkItemStore,
      attachments: getAttachments,
      changed: (customerId, id) => signalRequest(customerId, id),
    }),
  );
  registerRequestWrites(
    new WorkItemRequestWrites({
      store: getWorkItemStore,
      notes: getWorkItemNoteStore,
      attachments: getAttachments,
      files: getWorkItemFiles,
      authors: getRecordedAuthors,
      putAfter: (customerId, id, afterId, by, viewer: Viewer) =>
        putRequestAfter(customerId, id, afterId, null, by, viewer),
      changed: (customerId, id) => signalRequest(customerId, id),
    }),
  );
  registerWorkItemChangeRequests(new WorkItemChangeRequestsService());
  // Creating one as whoever is calling, a system's limits included (stage 4, 11).
  registerWorkItemCreator(new WorkItemCreatorService());
  // A System's proposals, filed through the creator when a person accepts one
  // (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.3). The link opens the Work items
  // page under the proposal's customer.
  registerWorkItemProposals(
    new WorkItemProposalsService({
      store: new PrismaWorkItemProposalStore(prisma),
      captureIdea: (input, viewer: Viewer) => captureProductIdea(input, viewer),
      fileWork: fileProposedWork,
      capturedIdea: async (customerId, opId) => {
        const [created, described] = await Promise.all([
          getProductReceipts().get(customerId, opId),
          getProductReceipts().get(customerId, `${opId}:description`),
        ]);
        if (created?.command !== 'idea.create' || described === null) return null;
        const parsed = productIdeaSchema.safeParse(created.answer);
        return parsed.success ? { id: parsed.data.id, title: parsed.data.title } : null;
      },
      linkOf: (id) => new URL(`/work-item-proposals/${id}`, env.WEB_ORIGIN).toString(),
      warn: (fields, message) => {
        getLogger().warn(fields, message);
      },
      // A decision's `work.signal.proposal_decided`, published now (4.4): the work signals' relay,
      // once the api has wired it; in the worker, which runs none, the sweep publishes it.
      relay: () => workSignalRelay?.() ?? Promise.resolve(0),
    }),
  );
  // Change request intake (stage 2, chunk 4e): its read-only checkouts, its
  // prompts, its contract, and a feature's headless run — what both the api
  // and the worker's headless intake need. Its records are wired with Redis
  // below: every write that moves an intake signals the Dashboard.
  registerIntakeCheckouts(
    new ReadOnlyCheckouts({
      execution: processGitExecution,
      dataDir: env.DATA_DIR,
      stack: env.ROGO_STACK,
      sourceRoot: env.SOURCE_ROOT,
      resolveRepoRoot,
      git: gitService,
      repositories: new PrismaRepositoryService(prisma),
    }),
  );
  registerIntakePrompts(new FileIntakePrompts(env.PROMPT_ROOT));
  registerFeatureContract(crIntakeContract);
  // The `run_analysis` activity's contract (run-analysis-service 6.6); every kind builds its own.
  registerFeatureContract(analysisContractOf(runQuestionKind));
  // Claude's proposals for a merge conflict with the target branch
  // (_plans/merge-conflict-with-main.md 2.2): the api's propose loop runs it.
  registerFeatureContract(mergeResolutionContract);
  registerFeatureHeadlessRuns(new AgentFeatureHeadlessRuns(log));
  // The Run Analysis Service's model analyst and what its tools read
  // (_plans/cr-retro/run-analysis-service.md, phase 6): the worker runs analyses.
  const runAnalysisCheckouts = wireModelAnalyst(prisma, resolveRepoRoot, boot);
  // The conversations' read-only checkouts (_plans/chats-read-code.md, 1.4; conversations.md
  // Constraint 9): one folder per conversation under `worktrees/conversations`, each checkout
  // locked `rogo:<stack>:conversation:<id>`. The api's base mounts and releases them.
  const conversationCheckouts = new ReadOnlyWorktrees({
    execution: processGitExecution,
    baseDir: path.join(env.DATA_DIR, 'worktrees', 'conversations'),
    owner: (id) => conversationOwnerReason(env.ROGO_STACK, id),
    sourceRoot: env.SOURCE_ROOT,
    resolveRepoRoot,
    git: gitService,
    repositories: new PrismaRepositoryService(prisma),
    logger: log,
  });

  const questionTrees = new ReadOnlyWorktrees({
    execution: processGitExecution,
    baseDir: path.join(env.DATA_DIR, 'worktrees', 'repository-questions'),
    owner: (id) => repositoryQuestionOwnerReason(env.ROGO_STACK, id),
    sourceRoot: env.SOURCE_ROOT,
    resolveRepoRoot,
    git: gitService,
    repositories: new PrismaRepositoryService(prisma),
    logger: log,
  });

  registerRepositoryQuestions(
    new RepositoryQuestionService({
      resolve: resolveQuestionScope,
      synthesize,
      run: repositoryInvestigator({
        checkouts: new GitRepositoryQuestionCheckouts(questionTrees),
        git: gitService,
        runs: getFeatureHeadlessRuns,
        agentFor: async (repositoryId) => {
          const resolved = await getEffectiveAgentResolver().resolve({
            activityType: 'repository_question',
            repositoryId,
          });
          return resolved?.assignment.agentId ?? null;
        },
        engine: () => featureRunPorts('none'),
      }),
    }),
  );
  wireSimilarityIndex(prisma);
  log.info({ adapter: env.SIMILARITY_ADAPTER }, 'infrastructure.similarity.wired');

  // Redis comes early — Phase 6's event publisher (which the activity
  // executor now depends on) needs the client before we wire the executor.
  const redisClient = attachRedisLogging(new Redis(env.REDIS_URL, { lazyConnect: false }), 'main');
  registerRedis(new IoRedisAdapter(redisClient));
  const eventLog = new PrismaEventLog(prisma);
  const eventTransport = new RedisStreamsEventPublisher(redisClient, async () => {
    await setupConsumerGroups(redisClient);
    await retireEventArchiver(redisClient, eventLog, log);
  });
  const eventDelivery = new EventDeliveryRelay(new PrismaSignalOutbox(prisma), eventTransport, log);
  const stopEventDelivery = startEventDeliveryRelay(eventDelivery);
  const eventPublisher = new DurableEventPublisher(
    eventLog,
    eventTransport,
    () => eventDelivery.run(),
    log,
  );
  // J3 — faultable: e.g. drop publishEvent to prove the snapshot read model still
  // recovers the UI.
  registerEventPublisher(faults.wrap('EventPublisher', eventPublisher));
  // cr-live-updates — the "this CR moved" signal every persisting adapter
  // bumps. Needs the publisher above; the data adapters below need it.
  registerCrChangeNotifier(new PrismaCrChangeNotifier(prisma));
  // Stage 3 (6b) — the Dashboard's signal for what is not a change request:
  // an intake or a work item changed, from either process. Change request
  // intake's records send it on every write that moves an intake, here in
  // both processes, since a headless intake moves in the worker.
  const workSignal = new RedisWorkSignal(redisClient, log);
  registerWorkSignal(workSignal);
  registerPlaceEvents(
    new PlaceEventHub({
      warn: (message, fields) => {
        getLogger().warn(fields, message);
      },
    }),
  );
  registerRunTemps(openRunTemp);
  // "Restart the worker" (_plans/change-request-agent-interface.md 4.4): the api records the
  // request, the worker of this task queue acts on it.
  registerWorkerRestart(new RedisWorkerRestart(redisClient, env.TEMPORAL_TASK_QUEUE));
  // A headless run's thread (04-join-any-session): the worker publishes each stored event, the
  // api subscribes on a connection of its own and emits it to the key's room.
  registerSessionEventRelay(
    new RedisSessionEventRelay(
      redisClient,
      () => attachRedisLogging(redisClient.duplicate(), 'session_events_subscriber'),
      log,
    ),
  );
  // A person stepping into a running step (04-join-any-session): the api writes the request and
  // notes for the step's slot into the change request's CR store document (one-cr-store 7.1), the
  // worker's executor watches the slot of every headless run by reading it. What stays on Redis is
  // the wake: a signal on `rogo:work-signals` that the change request's page changed.
  registerRunInterventions(
    new CrStoreRunInterventions({
      store: getCrStore,
      logger: log,
      wake: async (changeRequestId) => {
        const customerId = await getSubjectCustomers().of('changeRequestId', changeRequestId);
        if (customerId !== null) {
          await workSignal.changed(customerId, { type: 'change_request', id: changeRequestId });
        }
      },
    }),
  );
  // A run's harness transcript files, copied into the CR store when the run ends (one-cr-store
  // 7.3): the worker's executor copies at the end, the api's sweep and the run record copy what a
  // dead worker left. The harness's files are read here only.
  registerTranscriptCopy({
    copyAttempt: async (changeRequestId, activityRecordId) => {
      await copyAttemptTranscripts(transcriptCopyDeps(), changeRequestId, activityRecordId);
    },
  });
  // The step-ins, in the CR store (one-cr-store 6.3): the api records requests and carry-ons, the
  // worker's executor stops, too-lates and claims them.
  registerStepIns(
    new CrStoreStepIns({
      store: getCrStore,
      checkpoints: new PrismaCrCheckpointWrites(prisma),
      history: findRunHistory,
    }),
  );
  // A run's asks of the person (_plans/mvp-rework/05-asking-the-person.md): the worker's run stores
  // and opens them, the api's routes and the reconciler's sweep answer them.
  // The asks of the person, in the CR store (one-cr-store Phase 4).
  registerPersonAskStore(new CrStorePersonAsks(getCrStore));
  // An ask on a claim the verifier still refutes after counter-evidence (verified-review-cycle 3.4):
  // kept for the review bench under `$DATA_DIR/review-bench/disputes/`.
  // Verifier disputes, in the CR store (one-cr-store 7.4).
  registerClaimDisputes(new CrStoreClaimDisputes(getCrStore, getLogger()));
  // The functional area list, in the CR store (one-cr-store 6.4).
  registerFunctionalAreaListStore(new CrStoreFunctionalAreaList(getCrStore));
  registerPersonAskService(
    new PersonAskService({
      store: getPersonAskStore,
      tickets: getInteractiveTicketService,
      states: getCrStateReader,
      input: requireCrInput,
      events: getEventPublisher,
      notifier: getCrChangeNotifier,
      chat: findPersonAskChat,
      logger: log,
    }),
  );
  registerIntakeStore(
    new SignallingIntakeStore(new PrismaIntakeStore(prisma), workSignal, (message, fields) => {
      log.warn(fields, message);
    }),
  );
  registerReviewPins(intakePinsReader(() => getIntakeStoreForPlaceEvents()));
  log.info('infrastructure.redis.wired');

  // Agent system (Phase 4). Tracker + gatherer + resolver + factory feed
  // the executor; executor publishes activity lifecycle events (Phase 6).
  registerSessionTracker(new PrismaSessionTracker(prisma));
  // G1 — per-turn agent trace store (agent_turns). The capture seam in the
  // executor redacts (G7) + audits (G5) before handing turns here.
  registerAgentTraceRepository(new PrismaAgentTraceRepository(prisma));
  // pipeline-efficiency #15 — each model request priced by its provider route
  // after the run. Not under replay: a cassette's response ids are old runs'
  // and must not reach a real gateway; the replayed figure stands.
  if (env.CLAUDE_RUN_REPLAY_DIR === undefined) {
    registerModelRequestPricer(
      new RouteRequestPricer({
        registry: getProviderRegistry(),
        env: process.env,
        logger: log,
        // CR-14: subscription requests at API-equivalent model rates.
        modelRates: getModelRates(),
      }),
    );
  }
  registerContextGatherer(new ContextGatherer());
  // Every producer and reviewer of a gate that cycles opens with the gate's
  // round-by-round history (_plans/gate-cycle-history.md).
  const gateHistory = new GateHistoryBuilder();
  for (const type of gateActivityTypes()) registerCrHistoryBuilderForActivity(type, gateHistory);
  const promptResolver = new PromptResolver(env.PROMPT_ROOT);
  registerPromptResolver(promptResolver);
  // Phase 9 — interactive tickets + notifications. Registered before the
  // agent factory so the human-loop agents resolve them via the ports at run
  // time (P9-D6 wiring note).
  registerInteractiveTicketService(new PrismaInteractiveTicketService(prisma));
  registerNotificationService(new PrismaNotificationService(prisma));
  // Phase 7 — real Claude Code agent. The SDK is lazy-loaded inside the
  // adapter, so wiring it here costs nothing until an activity actually runs.
  // H1 — record/replay cassette selection (explicit, fail-loud, no silent
  // fallback): REPLAY wins and never touches the SDK; RECORD wraps the real
  // runner; neither → the plain SDK runner. Both set is a misconfiguration.
  if (env.CLAUDE_RUN_REPLAY_DIR !== undefined && env.CLAUDE_RUN_RECORD_DIR !== undefined) {
    throw new Error(
      'CLAUDE_RUN_REPLAY_DIR and CLAUDE_RUN_RECORD_DIR are mutually exclusive — set at most one.',
    );
  }
  log.info({ root: harnessRoot() }, 'harness.root');
  const sessionToolHost = new SessionToolHttpHost(log);
  await sessionToolHost.start();
  const dshRunner = registerDshHarness(log, sessionToolHost);
  const codexRunner = registerCodexHarness(log, sessionToolHost);
  const grokRunner = registerGrokHarness(log, sessionToolHost);
  // execution-profiles Phase 4 — the harness registry. Replay shadows every
  // harness through the OVERRIDE slot: the replayer wraps nothing and a
  // cassette is a cassette whichever harness recorded it. Recording wraps each
  // harness's OWN runner (DD8) — the decorator takes any `IHeadlessAgentRunner`;
  // only its construction used to be Claude-shaped.
  if (env.CLAUDE_RUN_REPLAY_DIR !== undefined) {
    log.warn(
      { dir: env.CLAUDE_RUN_REPLAY_DIR },
      'claude.run.replay — SDK disabled, replaying recorded cassettes',
    );
    registerHeadlessRunnerOverride(new RecordedClaudeCodeRunner(env.CLAUDE_RUN_REPLAY_DIR));
  } else if (env.CLAUDE_RUN_RECORD_DIR === undefined) {
    registerHeadlessRunner(
      'claude_code',
      subscriptionGate('claude_code', new ClaudeAgentSdkRunner(log), log),
    );
    registerHeadlessRunner('codex', subscriptionGate('codex', codexRunner, log));
    registerHeadlessRunner('grok', subscriptionGate('grok', grokRunner, log));
  } else {
    const dir = env.CLAUDE_RUN_RECORD_DIR;
    const now = (): string => new Date().toISOString();
    log.info({ dir }, 'claude.run.record — teeing run cassettes');
    // The gate sits outside the recorder: a cassette is the harness's run.
    registerHeadlessRunner(
      'claude_code',
      subscriptionGate(
        'claude_code',
        new RecordingClaudeCodeRunner(new ClaudeAgentSdkRunner(log), dir, log, now),
        log,
      ),
    );
    registerHeadlessRunner('dsh', new RecordingClaudeCodeRunner(dshRunner, dir, log, now));
    registerHeadlessRunner(
      'codex',
      subscriptionGate('codex', new RecordingClaudeCodeRunner(codexRunner, dir, log, now), log),
    );
    registerHeadlessRunner(
      'grok',
      subscriptionGate('grok', new RecordingClaudeCodeRunner(grokRunner, dir, log, now), log),
    );
  }
  registerSubscriptionStub(log);

  // One-shot text completion (triage refinement, the plan-adherence judge).
  // Lazy like the runners — nothing loads until a caller asks for a verdict.
  // Claude's plan pays for it, so it takes a slot on the subscription (D8).
  registerTextCompletion(
    new LeasedTextCompletion({
      harness: 'claude_code',
      inner: new ClaudeTextCompletion(),
      store: getSubscriptionStore,
      logger: log,
    }),
  );
  // No-ops outside a Temporal activity; the worker's executeActivityFn is the
  // only place a beat lands anywhere.
  registerActivityHeartbeat(new TemporalActivityHeartbeat());
  const agentFactory = new AgentFactory();
  // Keyed on `<mode>:<harness>` from the resolved profile, never on the Agent
  // row's type (execution-profiles Phase 4). The pairs come from the harness
  // CAPABILITIES, not from a list written here (harness-session-modes Phase 2):
  // adding a harness is adapters + a capability declaration + catalog entries,
  // and this file does not change.
  //
  // Registered UNCONDITIONALLY, whether or not the harness's runners are
  // configured. An announce agent needs no runner; a `user_session` never
  // does; an `auto_session` on an unconfigured harness fails at session start
  // with "No session runner registered for harness '…'" — the true thing, at
  // the moment it matters.
  //
  //   headless      → the one headless agent class; it resolves the prompt,
  //                   builds the user message and parses the result, none of
  //                   which is provider-specific. The runner is looked up per
  //                   run by `config.harness`.
  //   auto_session  → the announce agent; the ticket kind is the mode.
  //   user_session  → the same announce agent, same reason.
  registerModelCreators(
    agentFactory,
    promptResolver,
    new CrStoreProgressMarks(() => getCrStore().attempts),
  );
  // Phase 8 — the `system` agent: deterministic activities dispatched by an
  // injected handler registry keyed on activity type (P8-D13). Deps captured
  // by closure, same pattern as the headless creator above.
  const systemHandlers = new Map<string, SystemHandler>([
    // pipeline-efficiency #3 — the phase plan is the plan file's slice, rendered.
    ['phase_planner', (ctx) => phasePlanHandler(ctx, getPlanFileStore())],
    ['local_verification', (ctx) => verifyHandler(ctx, verificationRunner)],
    // early-lint-and-lint-limits Phase 4 — the repository's checks on the base, beside the design.
    [
      'base_verification',
      (ctx) =>
        baseVerificationHandler(ctx, {
          runner: verificationRunner,
          store: getCrStore(),
          changeRequests: getChangeRequestService(),
        }),
    ],
    ['preview_deploy', (ctx) => previewDeployHandler(ctx, previewDeployer)],
    ['phase_committer', (ctx) => commitHandler(ctx, gitService)],
    ['phase_closer', (ctx) => closePhaseHandler(ctx)],
    ['cr_closer', (ctx) => closeCrHandler(ctx, integratorResolver)],
  ]);
  wireSampleRegression(systemHandlers, verificationRunner);
  agentFactory.registerCreator('system', (config) => new SystemAgent(config, systemHandlers));
  // A person runs no model, so they are keyed on type — there is no mode or
  // harness to key on. Same announce agent; its ticket kind is `human` because
  // the profile runs no harness.
  agentFactory.registerCreator('human', (config) => new HumanLoopAgent(config));
  // `user_session` (execution-profiles Phase 8) — what a developer is told to
  // start. Per-harness like the runners; nothing branches on harness id
  // outside the registry.
  registerUserSessionLauncher('claude_code', new ClaudeUserSessionLauncher());
  registerAgentFactory(agentFactory);
  // The one save path (request-intake §8.1): executor artifact/step-output
  // writes AND interactive session results persist through this seam.
  // The persister keeps every produced document in `produced_documents` on
  // the way past (activity-cards-rework Phase 3) — registered first, since
  // `writeArtifact` reaches for it.
  registerProducedDocumentRepository(new PrismaProducedDocumentRepository(prisma, blobStore));
  registerCrDocumentRetention(
    new CrDocumentRetention({
      git: getGitService(),
      documents: getProducedDocumentRepository(),
      changeRequests: getChangeRequestService(),
    }),
  );
  // The CR folder is the store's export (one-cr-store 9.1).
  registerCrFolderExport(new CrFolderExport());
  registerRequestFiles(new RequestFilesService());
  // Through the CR store (one-cr-store 6.5): `doc.inputs`, the sweep on its index column.
  registerCrControlInputs(new CrStoreControlInputs(getCrStore));
  registerArtifactPersister(new PrismaArtifactPersister(prisma));
  // cr:test seeds (_plans/cr-test-seeds.md) — records as rows, and the seed
  // service over the ports. The store sits under DATA_DIR beside the git
  // data; the fingerprints read this checkout's own source and prompts.
  registerActivityRecordRepository(new PrismaActivityRecordRepository(prisma));
  // Never null: the declaration has a default, so an override of null is refused.
  const seedJudgeModel = boot.get(SEED_JUDGE_MODEL);
  if (seedJudgeModel === null) throw new Error(`setting '${SEED_JUDGE_MODEL.key}' has no model`);
  // A redo's request (stage 4, 9a): the api writes it, the worker's
  // `prepareRedo` stamps it, the executor and the context gatherer read it — in the CR store
  // (one-cr-store 6.3).
  registerRedoRequests(new CrStoreRedoRequests(getCrStore));
  registerRestartCloser(new PrismaRestartCloser(prisma));
  // Run history (_plans/activity-data-model.md 1.4): runs, steps and rounds as stored facts —
  // `RecordPlacement` writes them (a start or start-over opens a run, the executor places each
  // record), `RunHistory` reads them.
  registerRecordPlacement(new CrStoreRecordPlacement(getCrStore));
  registerRunHistory(new CrStoreRunHistory(getCrStore));
  // What a step usually costs (_plans/activity-view-rework/implementation-plan.md, 5.1): the
  // window's runs and everything below them, for `GET /api/run-baselines`.
  registerRunBaselineSource(new PrismaRunBaselineSource(prisma));
  // Preview leases (_plans/rogo-preview-cap-and-build.md, Phase 1): the worker's
  // `preview_deploy` wait acquires one and every cleanup path releases it; the
  // api's CR snapshot reads the wait and its operator release frees one.
  // Through the CR store (one-cr-store 6.7): `cr_leases`.
  registerPreviewLeaseStore(new CrStorePreviewLeases(getCrStore));
  // Review threads (design-review-convergence 8.1) and the follow-up list (8.5): the engine keeps
  // a gate's thread fold after every accepted submit, and files an out-of-scope finding as a
  // pending Tech debt proposal linked to its change request, in the change request's customer.
  registerReviewFollowUps(
    new WorkItemReviewFollowUps({
      proposals: {
        propose: (system, input, viewer) => getWorkItemProposals().propose(system, input, viewer),
      },
      customerOf: async (changeRequestId, viewer: Viewer) => {
        const [summary] = await getChangeRequestGateway().summaries([changeRequestId], viewer);
        return summary === undefined
          ? null
          : await getOrgDirectory().customerOfRepository(summary.repositoryId);
      },
      // CR-12: each finding's title and summary through the Model uses page's
      // `ask.review_follow_up_summary`, read once per batch; Ask checks the answer with the
      // filer's own rules, so a refused one moves on to the next fallback.
      summariser: async (signal) => {
        const asker = await prepareModelUse('ask.review_follow_up_summary', signal);
        return (input) =>
          asker({
            purpose: 'review_follow_up_summary',
            prompt: input.prompt,
            output: {
              description: FOLLOW_UP_SUMMARY_DESCRIPTION,
              schema: FOLLOW_UP_SUMMARY_SCHEMA,
            },
            scope: { changeRequestId: input.changeRequestId },
            accept: checkFollowUpSummary,
          });
      },
      info: (fields, message) => {
        getLogger().info(fields, message);
      },
      warn: (fields, message) => {
        getLogger().warn(fields, message);
      },
      // One child span of the reviewer activity's per batch, with the outcome's numbers only.
      traceEnrichment: (run) =>
        getTracer().startActiveSpan('review_follow_up.enrich', async (span) => {
          try {
            return await run({
              outcome: (outcome) => {
                span.setAttributes({
                  'review_follow_up.findings': outcome.findings,
                  'review_follow_up.enriched': outcome.enriched,
                  'review_follow_up.legacy': outcome.legacy,
                  'review_follow_up.timed_out': outcome.timedOut,
                  'review_follow_up.duration_ms': outcome.durationMs,
                });
              },
            });
          } finally {
            span.end();
          }
        }),
    }),
  );
  // A merge conflict with the target branch (_plans/merge-conflict-with-main.md): the worker's
  // executor and closer open one, the api reads it, proposes and resolves.
  // In the CR store (one-cr-store 6.4).
  registerBaseConflicts(
    new CrStoreBaseConflicts({
      store: getCrStore,
      checkpoints: new PrismaCrCheckpointWrites(prisma),
    }),
  );
  // Both roots by a marker walk, NOT by counting levels: this file is two
  // directories deeper in the image (`dist/src/…`) than in a checkout
  // (`src/…`), and `dist/` carries its own `prisma/` and `scripts/`, so a
  // fixed count lands on `apps/api/dist` there and silently reads the
  // compiled output — see `./seeds/source-roots.ts`.
  const { apiRoot, repoRoot } = findSourceRoots();
  registerSeedService(
    new SeedService({
      store: new FsSeedStore(env.DATA_DIR),
      fingerprints: new SourceFingerprints(
        {
          apiRoot,
          promptRoot: env.PROMPT_ROOT,
          repoRoot,
        },
        processGitExecution,
      ),
      readScenario: (repo, name) =>
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- validated path segments under this checkout's scenarios dir
        readFile(path.join(apiRoot, 'scripts', 'scenarios', repo, `${name}.json`), 'utf8').catch(
          // No such scenario reads as none; any other failure is thrown, not read as none.
          (error: unknown) => {
            absentOn(error, ['ENOENT']);
            return null;
          },
        ),
      judge: { model: seedJudgeModel },
    }),
  );
  // The comments filed on attempts, in the CR store (one-cr-store 6.3).
  registerStepCommentService(new CrStoreStepComments(getCrStore));
  // J3 — faultable: fail or delay `execute` to prove a failed step PARKS the
  // CR (e2e failure-parks) and that cancel reaches a running attempt (e2e
  // cancel-mid-activity).
  registerActivityExecutor(
    faults.wrap(
      'ActivityExecutor',
      new ActivityExecutor(
        eventPublisher,
        developmentAttemptCapture(
          env,
          (cr, agentId, activityType) => exportReplayParents(prisma, cr, agentId, activityType),
          captureWorkspace,
        ),
        claimVerifierAgent,
      ),
    ),
  );

  log.info('infrastructure.db.wired');

  const temporalConnection = await Connection.connect({ address: env.TEMPORAL_ADDRESS });
  registerTemporalClient(new TemporalClientAdapter(temporalConnection));
  // Ask shell commands execute on the worker; the API receives no Docker socket. The existing
  // session lease and process leash supervise the sandbox, and hotfix actions use a separate key.
  const askWorkspaceLease = (key: string, signal?: AbortSignal) =>
    acquireSessionLease(key, {
      store: getSessionLeaseStore(),
      holder: leaseHolderFor('worker'),
      logger: log,
      ...(signal !== undefined && { signal }),
    });
  registerAskSandboxExecution(
    new GitAskSandbox({
      git: getGitService(),
      runtime: new DockerAskSandboxRuntime(),
      supervisorScript: LEASH_SCRIPT,
      environment: repoEnvForChangeRequest,
      objectsDirectory: async (repositoryId) =>
        path.join(barePath(env.SOURCE_ROOT, await resolveRepoRoot(repositoryId)), 'objects'),
      lease: askWorkspaceLease,
    }),
  );
  // Ask's sandbox runs on the worker; the api reaches it through Temporal, for a check and for a
  // hotfix's formatting alike (7.2).
  const askSandbox = new TemporalAskSandbox(
    new Client({ connection: temporalConnection, namespace: env.TEMPORAL_NAMESPACE }),
    env.TEMPORAL_TASK_QUEUE,
  );
  registerAskHotfix(
    new GitAskHotfix({
      execution: processGitExecution,
      git: getGitService(),
      auth: gitAuth,
      sourceRoot: env.SOURCE_ROOT,
      stack: env.ROGO_STACK,
      repositoryRoot: resolveRepoRoot,
      lease: askWorkspaceLease,
      fixCommands: async (repositoryId) => {
        const repository = await getRepositoryService().findById(repositoryId);
        return readRunCheckSettings(repository?.settings ?? {}).fixCommands;
      },
      formatter: askSandbox,
    }),
  );
  registerAskSandbox(askSandbox);

  // system-processing-status Phase 4 — the ONE seam that refuses new work while
  // the system is `down`. Wrapping the port here means every start site, present
  // and future, is gated without knowing it.
  registerWorkflowEngine(
    new ReadinessGuardedWorkflowEngine(
      new TemporalWorkflowEngine(temporalConnection, {
        namespace: env.TEMPORAL_NAMESPACE,
        taskQueue: env.TEMPORAL_TASK_QUEUE,
      }),
      API_VERSION,
    ),
  );
  log.info('infrastructure.temporal.wired');

  // Phase 5 — workflow definition + phase + state + scope.
  // Phase 6 — the pipeline definition is code; a started CR runs its snapshot.
  registerWorkflowDefinitionService(new CodeWorkflowDefinitionService());
  const redoPhaseEffects = new PrismaRedoPhaseEffects(prisma);
  registerPhaseService(new CrStorePhases(getCrStore, () => redoPhaseEffects));
  registerPhaseSynthesizer(new PhaseSynthesizer());
  // `cr.status_changed` after every committed status write (cr-retro 1.1).
  // The workflow's progress through the CR store (one-cr-store 8.6): `doc.progress`.
  const crProjection = new CrStoreStateProjection(
    getCrStore,
    async (crId) => {
      const row = await prisma.changeRequest.findUnique({
        where: { id: crId },
        select: { title: true, startedBy: true },
      });
      return row === null ? null : { title: row.title, startedBy: row.startedBy };
    },
    (crId) => getChangeRequestService().readDefinition(crId),
  );
  registerCrStateProjection(new AuditingCrStateProjection(crProjection, getScopeContextResolver));
  registerCrStateReader(crProjection);
  // Through the CR store (one-cr-store 6.6): `doc.evidence`, the contents as blobs.
  registerCrEvidence(new CrStoreEvidence(getCrStore));
  // The CR store (one-cr-store Phase 3): the one reader and writer of every CR fact as each moves in.
  registerCrStore(
    new PrismaCrStore(prisma, { records: getActivityRecordRepository, blobs: blobStore }),
  );
  const continuationAccess = budgetContinuationAccess({
    states: getCrStateReader(),
    evidence: getCrEvidence(),
    frozen: getFrozenSettings(),
    workflow: getWorkflowEngine(),
    records: getActivityRecordRepository(),
    asks: getPersonAskStore(),
    stepIns: getStepIns(),
    definitions: { readDefinition: (crId) => getChangeRequestService().readDefinition(crId) },
  });
  registerBudgetContinuationResolver(continuationAccess.resolve);
  registerBudgetContinuationHandoffResolver(continuationAccess.handoff);
  registerScopeContextResolver(new PrismaScopeContextResolver(prisma));
  log.info('infrastructure.phase5.wired');

  // Phase 6 — event log + snapshot read model. RealtimeBroadcaster is
  // registered from index.ts after Socket.io attaches to http.Server.
  registerEventLogRepository(new PrismaEventLogRepository(prisma));
  // One health memo for every reader of it: the CR page and PipelineView.
  const workflowHealth = new WorkflowHealthCache(getWorkflowEngine);
  registerCrSnapshotService(new PrismaCrSnapshotService(prisma, workflowHealth, getCrStore));
  // Stage 3 (6a) — PipelineView, the CR workflow's one derivation of where
  // each change request is and what it waits on. Shared: the gateway's
  // summaries read it, and a headless intake in the worker reads those.
  const pipelineFacts = new PrismaPipelineFacts(prisma, getCrStore);
  registerCustomerReleaseStore(new PrismaCustomerReleaseStore(prisma));
  const customerReleases = new CustomerReleases({
    store: getCustomerReleaseStore,
    git: getGitService,
    merges: () => new PipelineChangeMerges({ facts: pipelineFacts, states: getCrStateReader }),
    marked: releaseAnnouncer({
      changesOf: async (repositoryId, limit) => {
        const page = await getChangeRequestService().list({ repositoryIds: [repositoryId], limit });
        return page.data.map((change) => change.id);
      },
      changed: (ids, viewer: Viewer) => getRequestSignals().changes(ids, viewer),
      warn: (message, fields) => {
        getLogger().warn(fields, message);
      },
    }),
  });
  customerReleases.registerSource(OPERATOR_RELEASE_SOURCE);
  customerReleases.registerSource(GITHUB_RELEASE_SOURCE);
  registerCustomerReleases(customerReleases);
  registerCustomerReleaseAnswers(customerReleases);
  registerFinishedActivities(
    new PipelineFinishedActivities({ facts: pipelineFacts, states: getCrStateReader }),
  );
  const typicalTimes = new TypicalTimes(pipelineFacts);
  // Stage 4 (7b) — what landed on a default branch since a commit or a time,
  // read from the bare clone the functional area store reads and fetched
  // through its refresh. Shared: the Dispatcher (7c) and the inputs check (8)
  // read it in the api, and a headless rework intake in the worker reads it for
  // what landed since the plan it reworks (`cr-intake/run.ts` `reworkInput`).
  registerBaseMoves(
    new GitBaseMoves({
      execution: processGitExecution,
      sourceRoot: env.SOURCE_ROOT,
      resolveRepoRoot,
      repositories: new PrismaRepositoryService(prisma),
      areas: getFunctionalAreaStore(),
      merges: (repositoryId, shas) => pipelineFacts.mergedBy(repositoryId, shas),
      // A pull request a person merged on the host (Phase 5 of
      // _plans/functional-areas/functional-area-hierarchy.md, "Merge seen").
      hostMerges: (repositoryId, merges) => pipelineFacts.mergedOnHost(repositoryId, merges),
    }),
  );
  const lazyBase = new LazyBase({
    parentOf: (repositoryId, sha) => getGitService().commitParent(repositoryId, sha),
    record: (changeRequestId, sha) => getChangeRequestService().recordBaseSha(changeRequestId, sha),
    warn: (message, fields) => {
      getLogger().warn(fields, message);
    },
  });
  registerPipelineView(
    new CorePipelineView({
      facts: pipelineFacts,
      dispatcherActs: async (changeRequestId) => {
        const scope = await getScopeContextResolver().resolve(changeRequestId);
        return getSettings().get(DISPATCH_ACTS, { level: 'customer', id: scope.customerId });
      },
      health: (changeRequestId) => workflowHealth.health(changeRequestId),
      systemStatus: () => systemStatus(API_VERSION),
      areaIndex: async (repositoryId) => {
        const map = await getFunctionalAreaStore().get(repositoryId);
        return map?.index ?? null;
      },
      activityNames: async () => {
        const catalog = await getActivityCatalog().list({ limit: 500 });
        return new Map(catalog.data.map((a) => [a.activityType, a.displayName]));
      },
      pendingTickets: () => getInteractiveTicketService().listPending(),
      vscodeLinks: vscodeDeepLinksForTickets,
      typical: typicalTimes,
      now: () => new Date(),
      thresholds: {
        quietAfterMs: boot.get(IN_FLIGHT_QUIET_AFTER_MS),
        notPickedUpAfterMs: boot.get(IN_FLIGHT_NOT_PICKED_UP_AFTER_MS),
        waitOverdueMs: boot.get(IN_FLIGHT_WAIT_OVERDUE_MS),
      },
      // Stage 4 (7b): the base of a CR started before `base_sha` was recorded,
      // read once from its start commit's parent and stored.
      baseOf: (cr) => lazyBase.baseOf(cr),
    }),
  );
  // `recover_cr`'s operation (_plans/change-request-agent-interface.md 4.4): the in-flight rules on
  // the same facts and thresholds, asked live.
  registerCrRecovery(
    new CoreCrRecovery({
      facts: pipelineFacts,
      activityNames: async () => {
        const catalog = await getActivityCatalog().list({ limit: 500 });
        return new Map(catalog.data.map((a) => [a.activityType, a.displayName]));
      },
      thresholds: {
        quietAfterMs: boot.get(IN_FLIGHT_QUIET_AFTER_MS),
        notPickedUpAfterMs: boot.get(IN_FLIGHT_NOT_PICKED_UP_AFTER_MS),
        waitOverdueMs: boot.get(IN_FLIGHT_WAIT_OVERDUE_MS),
      },
      now: () => new Date(),
    }),
  );
  // I4 (Phase 6) — behaviour-fingerprint source (agent_sessions + turns).
  log.info('infrastructure.phase6.wired');

  // system-processing-status — the readiness checks behind `SystemStatus`.
  // They are registered HERE, in the root BOTH processes run (`index.ts` and
  // `worker.ts` each call `wireSharedPorts()`), because a check missing from
  // the worker's registry is a gate that always passes. The reset makes
  // re-wiring in one process idempotent against the registry's unique-id guard.
  resetReadinessChecks();
  const processDiagnostics = diagnostics;
  registerReadinessCheck(
    new RuntimeDiagnosticsReadinessCheck(
      'runtime.node',
      'Process runtime samples',
      processDiagnostics.runtime,
    ),
  );
  registerReadinessCheck(
    new RuntimeDiagnosticsReadinessCheck(
      'runtime.transactions',
      'Process transaction samples',
      processDiagnostics.database,
    ),
  );
  // The one BLOCKING check: an activity nobody is assigned to at global scope
  // stalls the change request that reaches it.
  registerReadinessCheck(new PrismaGlobalAssignmentsCheck(prisma));
  registerReadinessCheck(
    new RepoEnvReadinessCheck({
      repositories: async () => {
        const repos = await prisma.repository.findMany({
          where: { isActive: true },
          select: { id: true, name: true, clonePath: true, defaultBranch: true, settings: true },
        });
        return repos.map((repo) => ({
          ...repo,
          settings:
            repo.settings !== null &&
            typeof repo.settings === 'object' &&
            !Array.isArray(repo.settings)
              ? (repo.settings as Record<string, unknown>)
              : {},
        }));
      },
      requiredKeys: (repo) => repoEnvKeys.requiredKeys(repo),
      readEnv: (repo) => repoEnvKeys.readEnv(repo),
    }),
  );
  const readDisks = () => freeDiskSpace([tmpdir(), env.DATA_DIR]);
  registerReadinessCheck(
    new FreeDiskReadinessCheck(
      { id: 'disk.full', title: 'Room to take new work', blocking: true, minFreeGb: DISK_FULL_GB },
      readDisks,
    ),
  );
  registerReadinessCheck(
    new FreeDiskReadinessCheck(
      { id: 'disk.low', title: 'Disk space', blocking: false, minFreeGb: DISK_LOW_GB },
      readDisks,
    ),
  );
  registerReadinessCheck(new BackupReadinessCheck(() => readBackupReport(env.DATA_DIR)));
  // The infrastructure probes, non-blocking: they report `degraded`, never
  // refuse work. Bound to the port getters here, so the check itself holds no
  // adapter.
  registerReadinessCheck(
    new PingReadinessCheck('probe.db', 'Database reachable', () => getDb().ping()),
  );
  registerReadinessCheck(
    new PingReadinessCheck('probe.redis', 'Redis reachable', () => getRedis().ping()),
  );
  registerReadinessCheck(
    new PingReadinessCheck('probe.temporal', 'Temporal reachable', () =>
      getTemporalClient().ping(),
    ),
  );
  // The schema this code expects vs the schema that is there, and whether
  // anything is polling the queue this api starts workflows on. Both
  // non-blocking: they report, they never refuse.
  registerReadinessCheck(new PrismaPendingMigrationsCheck(prisma));
  registerReadinessCheck(
    new TemporalWorkerQueueCheck(
      temporalConnection,
      env.TEMPORAL_NAMESPACE,
      env.TEMPORAL_TASK_QUEUE,
    ),
  );
  // D11 — every provider this box runs on answers its probe and has its key.
  // Non-blocking: a provider that is down fails the steps on it, not the
  // system.
  const providersCheck = new ProvidersReadinessCheck({
    registry: getProviderRegistry(),
    probe: getProviderProbe(),
    discovery: getProviderDiscovery(),
    env: process.env,
  });
  registerReadinessCheck(providersCheck);
  // dispatcher-keeps-work-moving 1.1, 1.4, 1.5 — every model use (Ask's, Decide's) reaches a
  // model whose provider answers, through the providers check's own probes; a required Ask
  // purpose's recent questions are not all failures. Non-blocking: a model that cannot answer
  // fails what asks it, not the system. The deploy's verify fails on a required use that resolves
  // to nothing (`_rogo/deploy.sh`).
  registerReadinessCheck(
    new ModelUsesReadinessCheck({
      askResolution,
      askExecution: (purpose, ref) => getAskPolicy().execution(purpose, ref),
      modelUses: { get: (useId) => getModelUses().get(useId) },
      // Ask policy already resolved and validated the exact assignment.
      providerReady: (providerId) =>
        providerId === ASSIGNED_ROUTE
          ? Promise.resolve({ ready: true })
          : providersCheck.readiness(providerId),
      askLog: { recent: (purpose, limit) => getAskLog().recent(purpose, limit) },
      historyWindow: () => getSettings().get(ASK_NEVER_SUCCEEDED_WINDOW),
    }),
  );
  // Non-blocking too (subscription-fallback D11): a subscription with no login
  // parks the steps on it, not the system.
  registerReadinessCheck(
    new SubscriptionsReadinessCheck({
      store: getSubscriptionStore(),
      hasLogin: hasSubscriptionLogin,
      inUse: () => subscriptionHarnessesInUse(prisma),
    }),
  );
  // Non-blocking (settings-registry 2.7): an override that resolves for nothing — undeclared,
  // shadowed by a renamed key's, of a scope that is gone, or refused by its declaration — is
  // reported, never silently dropped, and never stops work.
  registerReadinessCheck(new SettingsReadinessCheck({ settings: getSettings() }));
  // Non-blocking (developer-loop-speed-and-judge-convergence 7.3): the invariant monitor's last
  // sweep found a workflow task that cannot replay, or stopped sweeping. A wedged workflow strands
  // its own change request, never the system. Reads this process's sweep: the api's monitor.
  registerReadinessCheck(
    new WorkflowTaskSweepReadinessCheck({
      lastSweep: lastWorkflowTaskSweep,
      intervalMs: env.INVARIANT_MONITOR_INTERVAL_MS,
    }),
  );
  // Published read models are used by both the API and background scoring worker.
  registerWorkItemsInFlight(new WorkItemsInFlightService());
  registerIntakesInFlight(new IntakesInFlightService());
  log.info('infrastructure.readiness.wired');

  // Git-derived done-ness: every active activity must declare its deliverable
  // (core/deliverables/roster.ts). A missing or mismatched spec refuses boot.
  const catalog = await getActivityCatalog().list({ limit: 500 });
  assertDeliverableRoster(catalog.data);

  wireProduct(prisma, settings, publishedAreaRefresh, suggest);
  return {
    prisma,
    database,
    diagnostics,
    redisClient,
    stopEventDelivery,
    temporalConnection,
    sessionToolHost,
    typicalTimes,
    runAnalysisCheckouts,
    conversationCheckouts,
    settings,
    boot,
  };
}

// The stack's Loki retention, in ms: the run record's logs part and `cr_logs` read it live.
async function logRetentionMs(): Promise<number> {
  return (await getSettings().get(RUN_RECORD_LOG_RETENTION_HOURS)) * 3_600_000;
}

function dispatchSettingsOf(boot: BootValues) {
  return {
    judgeMaxPerDay: boot.get(DISPATCH_JUDGE_MAX_PER_DAY),
    scoreMaxPerDay: boot.get(DISPATCH_SCORE_MAX_PER_DAY),
    churnFreshnessMs: boot.get(DISPATCH_CHURN_FRESHNESS_MS),
    judgeRetryMs: boot.get(DISPATCH_JUDGE_RETRY_MS),
    maxStartsPerHour: boot.get(DISPATCH_MAX_STARTS_PER_HOUR),
    actedWindowMs: boot.get(DISPATCH_ACTED_WINDOW_MS),
    checkFetchMs: boot.get(DISPATCH_CHECK_FETCH_MS),
    fetchMs: boot.get(DISPATCH_FETCH_MS),
  };
}

function wireImpactScoring(
  prisma: PrismaClient,
  boot: BootValues,
  facts: (customerId: string) => Promise<import('../dispatch/core/facts/facts.js').DispatchFacts>,
) {
  const jobs = new PrismaImpactJobs(prisma);
  const sources = new PrismaPriorOutputReader(prisma);
  const publication = new SelectedSourcePublication(
    sources,
    new PrismaCodeMapRevisionStore(prisma),
  );
  const service = new ImpactJobService({
    jobs,
    facts,
    evidence: new ImpactEvidenceService(
      new SelectedEvidenceDocuments(getProducedDocumentRepository(), sources),
      getChangeRequestGateway(),
    ),
    // The judgement's on-demand reads of what landed (model-step-tools 10.4).
    landedChanges: new GitLandedChanges(getGitService()),
    availability: async (input) => {
      const policy = getAskPolicy();
      const selected = await policy.selection(CHANGE_IMPACT);
      if (selected.from === 'unread') return { kind: 'unread', failureClass: 'use_unread' };
      const ref = selected.refs[0];
      if (ref === undefined) return { kind: 'no_model' };
      const resolved = await policy.execution(
        CHANGE_IMPACT,
        ref,
        { evidence: true, dataOnly: true },
        {
          customerId: input.customerId,
          repositoryId: input.repositoryId,
        },
      );
      if (resolved.ok) return { kind: 'ready' };
      if (resolved.failure === 'no_model') return { kind: 'no_model' };
      return {
        kind: resolved.failure === 'route_unread' ? 'unread' : 'unsupported',
        failureClass: resolved.failure,
      };
    },
    publishIfCurrent: (input, write) =>
      publication.publish(input.repositoryId, input.codeMapVersion, [input.sourceIdentity], write),
    signal: getWorkSignal(),
    owner: `impact:${String(process.pid)}:${randomUUID()}`,
    settings: {
      concurrency: boot.get(DISPATCH_IMPACT_CONCURRENCY),
      perCustomer: boot.get(DISPATCH_IMPACT_PER_CUSTOMER),
      maxPerPass: boot.get(DISPATCH_IMPACT_MAX_PER_PASS),
      runtimeMs: boot.get(DISPATCH_IMPACT_RUNTIME_MS),
      leaseMs: boot.get(DISPATCH_IMPACT_LEASE_MS),
      pollMs: boot.get(DISPATCH_IMPACT_POLL_MS),
      maxPerDay: boot.get(DISPATCH_JUDGE_MAX_PER_DAY),
      retryMs: boot.get(DISPATCH_JUDGE_RETRY_MS),
      maxAttempts: 2,
    },
    shadow: (input) => {
      askChangeImpactShadow({
        customerId: input.customerId,
        repositoryId: input.changeRequest.ref.repositoryId,
        changeRequestId: input.changeRequest.ref.id,
        sinceKey: input.sinceKey,
        headSha: input.headSha,
        brief: input.brief,
        documents: input.documents,
        landed: input.landed.map((commit) => `${commit.sha.slice(0, 12)} ${commit.subject}`),
        clientId: null,
      });
    },
    info: (message, fields) => {
      getLogger().info(fields, message);
    },
    warn: (message, fields) => {
      getLogger().warn(fields, message);
    },
  });
  return { jobs, service };
}

// Worker-only loop: read models and durable claims, no API/session composition.
export async function wireScoringWorkers(shared: SharedHandles) {
  const { prisma, boot } = shared;
  const { capabilities, inFlight } = wireDispatchReadModels(prisma, boot, false);
  const reader = new DispatchFactsReader({
    work: inFlight,
    capabilities,
    baseMoves: getBaseMoves(),
    store: new PrismaDispatchStore(prisma),
    gateway: getChangeRequestGateway(),
    now: () => new Date(),
    settings: dispatchSettingsOf(boot),
    impactJobs: new PrismaImpactJobs(prisma),
  });
  const impact = wireImpactScoring(prisma, boot, async (customerId) => {
    const read = await reader.factsOf(customerId, SCORING);
    return read.facts;
  });
  const holder = `overlap-poll:${String(process.pid)}:${randomUUID()}`;
  const sources = new PrismaPriorOutputReader(prisma);
  const preparation = new OverlapSourcePreparation({
    customers: async () => {
      const customers: string[] = [];
      for (const client of await getOrgDirectory().clients()) {
        for (const customer of await getOrgDirectory().customers(client.id))
          customers.push(customer.id);
      }
      return customers;
    },
    facts: async (customerId, viewer: Viewer) => {
      const read = await reader.factsOf(customerId, viewer);
      return read.facts;
    },
    prepare: (id) => sources.prepare(id),
    invalidate: (id) => {
      inFlight.invalidate(id);
    },
    enqueue: (facts) => impact.service.enqueueNeeded(facts),
    maxPerPass: boot.get(DISPATCH_OVERLAP_MAX_PER_PASS),
    warn: (message, fields) => {
      getLogger().warn(fields, message);
    },
  });
  const loop = startScoringLoop(
    {
      // Overlap scores are worked out in sync by the decision (`decide.ts`); this loop only
      // prepares the sources the change-impact jobs read.
      pass: async (viewer: Viewer) => {
        await preparation.pass(viewer);
        return 0;
      },
      drain: () => Promise.resolve(),
    },
    {
      name: 'overlap_scoring',
      leaseKey: 'dispatch.overlap_scoring.poll',
      failureLine: 'dispatch.score.poll_failed',
      intervalMs: boot.get(DISPATCH_OVERLAP_POLL_MS),
      leases: new PrismaSweepLeases(prisma),
      holder,
      warn: (message, fields) => {
        getLogger().warn(fields, message);
      },
    },
    SCORING,
  );
  const impactLoop = startScoringLoop(
    impact.service,
    {
      name: 'change_impact_scoring',
      leaseKey: 'dispatch.change_impact.poll',
      failureLine: 'dispatch.impact.poll_failed',
      intervalMs: boot.get(DISPATCH_IMPACT_POLL_MS),
      leases: new PrismaSweepLeases(prisma),
      holder,
      warn: (message, fields) => {
        getLogger().warn(fields, message);
      },
    },
    SCORING,
  );
  const client = attachRedisLogging(shared.redisClient.duplicate(), 'overlap_scoring_signals');
  const group = 'overlap-scoring';
  try {
    await client.xgroup('CREATE', WORK_SIGNALS_STREAM, group, '$', 'MKSTREAM');
  } catch (error) {
    if (!errorMessage(error).includes('BUSYGROUP')) {
      await Promise.all([loop.stop(), impactLoop.stop()]);
      client.disconnect();
      throw error;
    }
  }
  const signals = new StreamConsumerLoop(
    client,
    WORK_SIGNALS_STREAM,
    group,
    holder,
    {
      parse: parseWorkSignal,
      consumer: {
        consume: () => {
          loop.wake();
          impactLoop.wake();
          return Promise.resolve();
        },
      },
    },
    { blockMs: 1000, count: 50 },
  );
  signals.start();
  let stopping: Promise<void> | undefined;
  return {
    stop() {
      stopping ??= (async () => {
        await Promise.all([loop.stop(), impactLoop.stop()]);
        await signals.stop();
        client.disconnect();
      })();
      return stopping;
    },
  };
}

function wireDispatchReadModels(prisma: PrismaClient, boot: BootValues, forApi: boolean) {
  // Capabilities (stage 4, 10): the store, the service, and the map the Dashboard and the
  // Dispatcher read.
  const capabilities = new CapabilityService({
    store: new PrismaCapabilityStore(prisma),
    org: getOrgDirectory(),
    tree: async (repositoryId) => {
      const map = await currentAreaMap(
        repositoryId,
        getFunctionalAreaStore(),
        new PrismaCodeMapRevisionStore(prisma),
      );
      return map === null ? null : areaTreeOf(map);
    },
  });
  registerCapabilityService(capabilities);
  registerCapabilityMap(capabilities);

  // The Dashboard (stage 3, 6c): it owns no data; it composes what the CR
  // workflow, change request intake and work items publish for one customer.
  const inFlight = new InFlightService({
    // The Dashboard's buttons are what each change request's subject offers (next-actions 6.1).
    ...(forApi
      ? {
          offers: {
            offersOf: async (item) => {
              const subject = subjectOfCause(item);
              if (subject === null) return [];
              const view = await getNextActions().offers(subject);
              return view.offers;
            },
          },
        }
      : {}),
    pipeline: getPipelineView(),
    capabilities,
    intakes: getIntakesInFlight(),
    workItems: getWorkItemsInFlight(),
    org: getOrgDirectory(),
    areaMaps: {
      get: async (repositoryId) => {
        const map = await currentAreaMap(
          repositoryId,
          getFunctionalAreaStore(),
          new PrismaCodeMapRevisionStore(prisma),
        );
        return map === null ? null : areaTreeOf(map);
      },
    },
    systemStatus: () => systemStatus(API_VERSION),
    now: () => new Date(),
    settings: {
      doneWindowMs: boot.get(IN_FLIGHT_DONE_WINDOW_MS),
      waitLateMs: boot.get(IN_FLIGHT_WAIT_LATE_MS),
      waitOverdueMs: boot.get(IN_FLIGHT_WAIT_OVERDUE_MS),
    },
  });
  registerInFlightService(inFlight);
  // What the Dispatcher reads of it (stage 4, 7c): the customer's work, as a port.
  registerWorkInFlight(inFlight);
  registerInFlightItems(new ServiceInFlightItems(inFlight));
  registerRequestProgress(
    new ProductProgress({
      inFlight: (customerId, viewer: Viewer) => inFlight.snapshot(customerId, viewer),
      finished: getFinishedActivities,
      releases: getCustomerReleaseAnswers,
      changedAreas: (ids) => getPipelineView().changedAreas(ids),
      repositories: (customerId) => getOrgDirectory().repositoriesOfCustomer(customerId),
      verdictOf: (customerId, intakeId) =>
        getIntakeActions()
          .read(intakeId, customerId)
          .then((intake) => intake.verdict),
      warn: (message, fields) => {
        getLogger().warn(fields, message);
      },
    }),
  );

  return { capabilities, inFlight };
}

function wireSites(prisma: PrismaClient, people: PeopleStore): SiteStore {
  const sites = new PrismaSiteStore(prisma);
  registerSiteStore(sites);
  registerAuthorPeople(new StoredAuthorPeople(people));
  registerSitePeople(
    new SitePeople({
      sites,
      people,
      allowList:
        env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN
          ? new CloudflareAccessAllowList({
              accountId: env.CLOUDFLARE_ACCOUNT_ID,
              apiToken: env.CLOUDFLARE_API_TOKEN,
            })
          : new UnconfiguredAccessAllowList(),
      directory: getOrgDirectory(),
    }),
  );
  return sites;
}

function wireSiteGrants(sites: SiteStore, people: PeopleStore): Grants {
  const callers = new SiteCallerResolver({
    sites,
    tokens: new CloudflareAccessTokens(
      env.SITE_ACCESS_KEYS_FILE ? { keys: FileAccessKeys(env.SITE_ACCESS_KEYS_FILE) } : {},
    ),
    people,
    directory: getOrgDirectory(),
  });
  registerSiteCallers(callers);
  return new SiteGrants(new StoredGrants(people), callers);
}

export function wireApiPorts({
  prisma,
  temporalConnection,
  runAnalysisCheckouts,
  conversationCheckouts,
  settings,
  boot,
}: SharedHandles): ApiHandles {
  const log = getLogger();

  // Phase 2 (interactive SDK session) — the steerable, multi-turn session
  // runner + the orchestrator that binds it to an interactive ticket and
  // resolves the ticket through the existing submitHumanVerdict path. The SDK
  // is lazy-loaded inside the runner, so wiring it here costs nothing until a
  // session opens.
  //
  // C4 — record/replay selection (explicit, fail-loud, no silent fallback):
  //   SCRIPTED plays scripts (the e2e stack) and never touches the SDK; REPLAY
  //   plays one recorded trace; RECORD wraps the real runner; none → the plain
  //   SDK runner. More than one set is a misconfiguration.
  const sessionOverrides = [
    env.AGENT_SESSION_REPLAY !== undefined && 'AGENT_SESSION_REPLAY',
    env.AGENT_SESSION_RECORD_DIR !== undefined && 'AGENT_SESSION_RECORD_DIR',
    env.AGENT_SESSION_SCRIPTED && 'AGENT_SESSION_SCRIPTED',
  ].filter((name) => name !== false);
  if (sessionOverrides.length > 1) {
    throw new Error(`${sessionOverrides.join(', ')} are mutually exclusive — set at most one.`);
  }
  if (env.AGENT_SESSION_SCRIPTED) {
    log.warn(
      { dir: `${env.DATA_DIR}/e2e-scripts/sessions` },
      'agent_session.scripted — SDK disabled, hosted sessions play scripts',
    );
    // The override slot, as replay takes it: it shadows every harness. Throws in production.
    registerAgentSessionRunner(
      new ScriptedAgentSessionRunner({
        dataDir: env.DATA_DIR,
        production: env.NODE_ENV === 'production',
      }),
    );
  } else if (env.AGENT_SESSION_REPLAY !== undefined) {
    log.warn(
      { trace: env.AGENT_SESSION_REPLAY },
      'agent_session.replay — SDK disabled, replaying a recorded trace',
    );
    // The OVERRIDE slot, deliberately: `AGENT_SESSION_REPLAY` is set for the
    // whole e2e api and has to shadow EVERY harness, or a profile naming
    // another one would reach for a real SDK in a suite with no credentials
    // (execution-profiles Phase 4 risk note).
    registerAgentSessionRunner(
      new RecordedAgentSessionRunner(env.AGENT_SESSION_REPLAY, env.AGENT_SESSION_REPLAY_DELAY_MS),
    );
  } else if (env.AGENT_SESSION_RECORD_DIR === undefined) {
    registerSessionRunner('claude_code', new ClaudeSdkInteractiveSessionRunner(log));
  } else {
    log.info({ dir: env.AGENT_SESSION_RECORD_DIR }, 'agent_session.record — teeing session traces');
    // Recording tees a Claude session but writes a harness-neutral trace, so it
    // shadows like replay does.
    registerAgentSessionRunner(
      new RecordingAgentSessionRunner(
        new ClaudeSdkInteractiveSessionRunner(log),
        env.AGENT_SESSION_RECORD_DIR,
        log,
        () => new Date().toISOString(),
      ),
    );
  }
  // Phase 5b — the global concurrency cap is resolved here from env and injected
  // (no env read inside the host). Phase 11 — so is the idle timeout: the host
  // owns the idle clock and the park; the bridge only hears about it.
  //
  // Chunk 4b (_plans/initiatives-and-epics/detailed-design-stage2.md) — ONE
  // host per process holds every owner's hosted sessions, a CR ticket's and a
  // feature's, under the one cap; what resume needs is kept per key in
  // `hosted_sessions`. The ticket orchestrator binds its tickets on top of it.
  const hostedSessionStore = registerSessionStores(prisma);
  const hostedSessions = new HostedSessions(
    log,
    boot.get(AGENT_SESSION_MAX_CONCURRENT),
    boot.get(AGENT_SESSION_IDLE_TIMEOUT_MS),
    hostedSessionStore,
  );
  registerHostedSessions(hostedSessions);
  registerSessionHost(hostedSessions);
  registerAgentSessionService(
    new AgentSessionService(
      log,
      boot.get(AGENT_SESSION_MAX_CONCURRENT),
      boot.get(AGENT_SESSION_IDLE_TIMEOUT_MS),
      createInteractiveHost(),
      hostedSessions,
    ),
  );
  // agent-session Phase A — the persisted session transcript the bridge
  // appends to before it emits, and every viewer projects.
  registerAgentSessionLog(
    new SiteConversationAnnouncer({
      store: findConversationStore,
      events: getPlaceEvents,
      logger: log,
    }).over(new PrismaAgentSessionLog(prisma)),
  );
  // The base conversation's record (_plans/mvp-rework/02-base-conversation.md, A1): every purpose's
  // rows in `agent_execution.conversations`.
  registerConversationStore(new PrismaBaseConversationStore(prisma));
  // The base conversation's one inbound path (A2) and its fallback purpose, `plain`. Every socket
  // message goes through it (A3); the routes in A4.
  registerConversationPurpose(plainPurpose);
  // A3 — a CR step's hosted session is a conversation too (its key is the ticket id), so a
  // socket message to a parked step re-opens it with the message.
  registerConversationPurpose(crStepPurpose);
  const conversationService = new ConversationService({
    host: getSessionHost,
    log: getAgentSessionLog,
    store: getConversationStore,
    room: findConversationRoom,
    logger: log,
  });
  registerConversations(conversationService);
  // The code a conversation reads (_plans/chats-read-code.md, 1.4, 1.6): its purpose's needs
  // checked out read-only, mounted by its open path and released by the base — on close, on a
  // park other than `shutdown` (this listener), at boot and by the sweep (`index.ts`).
  const conversationWorkspaces = new ConversationWorkspacesService({
    checkouts: conversationCheckouts,
    store: getConversationStore,
    logger: log,
  });
  registerConversationWorkspaces(conversationWorkspaces);
  hostedSessions.onParked((key, reason) => {
    conversationService.releaseOnPark(key, reason);
  });
  // Who may open, read, write, join and call tools in a conversation
  // (_plans/mvp-rework/12-authorize-by-permissions.md, A2): every purpose's rules over the
  // registered `Grants` (`EveryoneGrants` until the authorization work lands).
  registerConversationAccess(new ConversationAccessService({ conversations: getConversations }));
  // Whose turn each hosted session runs (12, A3): set as the harness consumes a message.
  registerConversationCallers(new InMemoryConversationCallers(getAgentSessionLog));
  // The Rogo toolsets a conversation's session mounts at each open (11 R5), through 12's guard.
  registerConversationToolsets(
    new ConversationToolsetsService({
      coreActivity: coreActivity({
        org: getOrgDirectory(),
        moves: getBaseMoves,
        requests: getRequestReads(),
        viewer: sessionViewer,
        placeOf: (id) => getSubjectCustomers().placeOf('conversationId', id),
        intake: (id) => getIntakeStoreForPlaceEvents().get(id),
        owner: (id) => getWorkItemStore().ownerOf(id),
      }),
      access: getConversationAccess,
      callers: findConversationCallers,
      log: getAgentSessionLog,
    }),
  );

  // Phase 2 (B3) — the in-memory flight recorder. Capacity read at boot (settings-registry 6.2);
  // the bridge (in setupRealtime) and the debug routes resolve it via the port.
  registerFlightRecorder(new InMemoryFlightRecorder(boot.get(FLIGHT_RECORDER_BUFFER)));

  // K2 — the Operator's remediation catalog + its in-memory proposal store
  // (v1: single-process, approval-gated). The wired catalog reuses control.ts +
  // the session service; nothing runs without a human approving a proposal.
  registerRemediation(new WiredRemediation());
  registerRemediationProposalStore(new InMemoryRemediationProposalStore());

  // audit-pipeline Phase 2 — the audit channel. Constructed with the process
  // name because the line cannot say which process wrote it otherwise.
  registerAuditEmitter(
    new PinoAuditEmitter({ process: 'api', deploySha: env.DEPLOY_SHA, stack: env.ROGO_STACK }),
  );

  // What the work items' routes read beside their store: the functional
  // areas each repository declares.
  registerFunctionalAreaCatalog(new FunctionalAreaCatalog(getFunctionalAreaStore));
  // A repository's areas as product's plans read them, and the comes-after edges they write
  // (_plans/plans-in-rogo-work-units.md, 4.1 and 5.3).
  registerRepositoryFunctionalAreas(new RepositoryFunctionalAreasService(getFunctionalAreaStore));
  registerWorkItemOrders(new WorkItemOrdersService());
  registerWorkItemEdits(new WorkItemEditsService());
  // What the Dashboard reads of the work items (stage 3, 6b): the work items
  // it groups by, each change request's link and whether its turn has come,
  // and the areas open work targets.

  // Change request intake (stage 2, chunk 4e): the service the routes call,
  // the launcher of a headless intake's workflow, what it does when one of its
  // sessions is parked, and who may join a session's room.
  const intakeService = new IntakeService({
    production: env.NODE_ENV === 'production',
    logWarn: (message, fields) => {
      log.warn(fields, message);
    },
    logInfo: (message, fields) => {
      log.info(fields, message);
    },
  });
  registerIntakeService(intakeService);
  // What the change request agent interface's intake tools call (4.8): the routes' operations.
  registerIntakeActions(new ServiceIntakeActions());
  // What the Dashboard reads of it (stage 3, 6b): the customer's open intakes.
  // Whether a headless intake's run is live (_plans/intake-reruns-and-ask-about-intake.md, 2.1).
  registerIntakeRunState(
    new TemporalIntakeRunState(temporalConnection, {
      namespace: env.TEMPORAL_NAMESPACE,
      heartbeatTimeoutMs: () => settings.service.get(INTAKE_HEADLESS_HEARTBEAT_TIMEOUT_MS),
    }),
  );
  registerHeadlessIntakeLauncher(
    new TemporalHeadlessIntakeLauncher(temporalConnection, {
      namespace: env.TEMPORAL_NAMESPACE,
      taskQueue: env.TEMPORAL_TASK_QUEUE,
      version: API_VERSION,
      // Live: read at each launch and carried in the run's input
      // (_plans/settings-registry/step-execution-limits.md, 2.4).
      timeouts: async () => ({
        startToCloseTimeoutMs: await settings.service.get(
          INTAKE_HEADLESS_START_TO_CLOSE_TIMEOUT_MS,
        ),
        heartbeatTimeoutMs: await settings.service.get(INTAKE_HEADLESS_HEARTBEAT_TIMEOUT_MS),
      }),
      limits: async (input) => {
        const intake = await new PrismaIntakeStore(prisma).get(input.intakeId);
        const at: SettingScope =
          intake === null ? GLOBAL_SCOPE : { level: 'customer', id: intake.customerId };
        const captured = await settings.service.snapshot(at);
        return {
          maximumAttempts: frozenValue(captured, INTAKE_HEADLESS_MAXIMUM_ATTEMPTS),
          caps: headlessRunCapsOf((setting) => frozenValue(captured, setting)),
        };
      },
    }),
  );
  hostedSessions.onParked(CR_INTAKE_FEATURE, (key, why) => intakeService.onParked(key, why));
  // A purpose of the base conversation (_plans/mvp-rework/03-move-chats-onto-base.md, step 1): every
  // write the person makes goes through the base, which holds it while a batch waits.
  registerConversationPurpose(
    buildIntakePurpose(intakeService, getSessionHost, (conv) =>
      getSubjectCustomers().placeOf('intakeId', conv.id),
    ),
  );
  // Who joins its room (12, A2): while the intake is open, whom its join rule admits.
  registerSessionJoinRule(
    CR_INTAKE_FEATURE,
    purposeJoinRule(
      CR_INTAKE_FEATURE,
      (id) => intakeService.joinAllowed(id),
      'the intake is not open',
    ),
  );
  // A headless run's thread (04-join-any-session): `step:<id>` is joined while a `headless_run`
  // conversation names the key. Any person may watch until 12 decides who may (the posture of
  // the ticket rule); writes come only through the step-in conversation.
  registerSessionJoinRule(
    STEP_SESSION_FEATURE,
    purposeJoinRule(
      STEP_SESSION_FEATURE,
      async (id) => {
        const row = await getConversationStore().get(id);
        return row?.purpose === HEADLESS_RUN_PURPOSE;
      },
      'no headless run is known by that key',
    ),
  );
  // A copy of a run (04 step 9): `run-copy:<id>` is joined while a `run_copy` conversation names it.
  registerSessionJoinRule(
    RUN_COPY_FEATURE,
    purposeJoinRule(
      RUN_COPY_FEATURE,
      async (id) => {
        const row = await getConversationStore().get(id);
        return row?.purpose === RUN_COPY_PURPOSE;
      },
      'no copy of a run is known by that key',
    ),
  );

  const { capabilities, inFlight } = wireDispatchReadModels(prisma, boot, true);

  // Who is calling (stage 4, 11): the systems that may, and the resolver the actor middleware
  // turns every verified token's subject into an actor with.
  const systemStore = new PrismaSystemStore(prisma);
  registerSystemStore(systemStore);
  const ticketBoards = wireTicketBoards(prisma, systemStore);
  const people = new PrismaPeopleStore(prisma);
  registerPeopleStore(people);
  const sites = wireSites(prisma, people);
  const stored = env.ROGO_GRANTS === 'stored';
  registerActors(new ActorResolver(systemStore, stored ? people : undefined));
  const everyone = new EveryoneGrants();
  if (stored) registerGrants(wireSiteGrants(sites, people));
  else
    registerGrants(
      env.ROGO_DEV_GRANTS_FILE === undefined
        ? everyone
        : new DevGrants(env.ROGO_DEV_GRANTS_FILE, everyone),
    );
  // Whose a call's subject is (12-authorize-by-permissions, B2): each domain's lookups, read by the
  // systems middleware and the conversation tool guard alike; and the intake's kind, which decides
  // whether approving it starts a change request.
  registerSubjectResolvers(changeRequestSubjectResolvers());
  registerSubjectResolvers(organizationSubjectResolvers());
  registerSubjectResolvers(conversationSubjectResolvers());
  registerSubjectResolvers(attachmentSubjectResolvers(getSubjectCustomers));
  registerSubjectResolvers(productSubjectResolvers());
  registerSubjectResolvers(workItemSubjectResolvers());
  registerSubjectResolvers(intakeSubjectResolvers(getSubjectCustomers));
  registerSubjectResolvers(runInsightsSubjectResolvers());
  registerSubjectFact('intake.kind', intakeKindOf);
  registerSubjectFact('ticket.activity', ticketActivityOf);

  // The Dispatcher's pause and resume of a running change request that came to overlap earlier
  // work (functional-area-hierarchy 1.10): the control route's own signals, park-safe.
  registerDispatcherControl(new ControlDispatcherControl());

  // The Dispatcher (stage 4, 7c and 8): its store, and the service over the ports it reads.
  // Its switch is the registry's `dispatcher.acts` (settings-registry 6.1): written
  // with its action on the store's own transaction, then the settings reader's cache dropped.
  const dispatchStore = new PrismaDispatchStore(prisma, {
    overridesWritten: () => {
      settings.overrides.invalidate();
    },
  });
  registerDispatchStore(dispatchStore);
  // Who paused a change request, for the read tools (_plans/dispatcher-keeps-work-moving.md 5.3).
  registerDispatcherPauses(dispatchStore);
  // What `next_to_run` and `unblock_cr` did (_plans/dispatcher-keeps-work-moving.md 2.1): history
  // rows of the same `dispatch.actions` table, read back with `getActionHistory()`.
  registerActionHistory(new PrismaActionHistory(prisma));
  // The start admission (functional-area-hierarchy 1.13, 5.3): every start's claim, held beside
  // overlapping started work, decided and claimed under a per-customer lock of its own.
  // What each change request's changes touch, read from git in process for the in-sync conflict
  // score (`decide.ts`): one read per head, shared by the Dispatcher's facts and the admission.
  const conflictResources = new GitConflictResources(getGitService());
  registerStartAdmission(
    new PrismaStartAdmission(prisma, {
      resources: async (customerId, viewer: Viewer) => {
        const { facts } = await getDispatchService().factsOf(customerId, viewer);
        return new Map(
          [...facts.changeRequests, ...facts.unmerged].map((cr) => [
            cr.ref.id,
            {
              baseSha: cr.overlapIdentity?.baseSha ?? null,
              headSha: cr.overlapIdentity?.headSha ?? null,
              resources: cr.resources ?? null,
              ...(cr.changedLines === undefined ? {} : { changedLines: cr.changedLines }),
            },
          ]),
        );
      },
      mapRevisions: new PrismaCodeMapRevisionStore(prisma),
      churnFreshnessMs: boot.get(DISPATCH_CHURN_FRESHNESS_MS),
      areaMap: (repositoryId) => getFunctionalAreaStore().get(repositoryId),
      workItems: getWorkItemsInFlight(),
      pipeline: getPipelineView(),
      capabilities,
      // The stop a start is given (_plans/mvp-rework/10-cr-orchestration.md), at its repository.
      stopAfter: async (repositoryId: string) =>
        stopSettingOf(
          await getSettings().get(DISPATCH_STOP_AFTER, { level: 'repository', id: repositoryId }),
        ),
    }),
  );
  registerParallelWork({
    forDesign: (changeRequestId, viewer: Viewer) =>
      getDispatchService().parallelWorkForDesign(changeRequestId, viewer),
  });
  const mergeOrders = new MergeOrderService({
    store: getCrStore(),
    notify: (notice) => writeMergeOrderSignal(getSignalOutbox(), notice),
  });
  const impactScoring = wireImpactScoring(prisma, boot, async (customerId) => {
    const read = await getDispatchService().factsOf(customerId, SCORING);
    return read.facts;
  });
  registerDispatchService(
    new DispatchService({
      impactScoring: impactScoring.service,
      impactJobs: impactScoring.jobs,
      work: inFlight,
      resources: conflictResources,
      resourcesFailed: (changeRequestId, error) => {
        getLogger().error(
          { changeRequestId, err: error },
          'dispatch.conflict.resources_unreadable',
        );
      },
      recordMergeOrder: (facts) => recordOverlapMergeOrders(facts, mergeOrders),
      baseMoves: getBaseMoves(),
      capabilities,
      store: dispatchStore,
      gateway: getChangeRequestGateway(),
      org: getOrgDirectory(),
      signal: getWorkSignal(),
      starter: getWorkItemChangeRequests(),
      // Its pause and resume of work that came to overlap (act.ts, rule 2).
      control: getDispatcherControl(),
      // Which change requests are parked, for `unblock_cr` each pass: park triage's published port.
      parks: { blocked: () => getParkFacts().blocked() },
      // `unblock_cr` and `next_to_run` in every pass (_plans/dispatcher-keeps-work-moving.md 5.1),
      // read at each call: both are registered just below.
      unblock: { unblock: (input) => getUnblock().unblock(input) },
      nextToRun: {
        runLocked: (customerId, options, given) =>
          nextToRunService().runLocked(customerId, options, given),
      },
      // Each repository's stop and implementation cap (_plans/mvp-rework/10-cr-orchestration.md).
      repositorySettings: async (repositoryId) => {
        const at = { level: 'repository' as const, id: repositoryId };
        return {
          stopAfter: stopSettingOf(await getSettings().get(DISPATCH_STOP_AFTER, at)),
          maxImplementing: await getSettings().get(DISPATCH_MAX_IMPLEMENTING, at),
          decision: (await getSettings().get(DISPATCH_DECISION, at)) as
            | 'hold'
            | 'shadow'
            | 'degree',
        };
      },
      withActingLock: actingLock(prisma),
      // Each evaluation's `held`, for the `dispatch.held` check below.
      recordHeld: (customerId, held, at) => {
        getDispatchPulse().recordHeld(customerId, held, at);
      },
      // A stall, for the `dispatch.progress` check, and a `cr.signal.stuck` on its root when new
      // (_plans/dispatcher-keeps-work-moving.md 5.4).
      recordStall: (customerId, stall, at) => getDispatchPulse().recordStall(customerId, stall, at),
      notifyStall: (stall) => writeStallSignal(getSignalOutbox(), stall),
      now: () => new Date(),
      settings: dispatchSettingsOf(boot),
      warn: (message, fields) => {
        log.warn(fields, message);
      },
      // `dispatch.evaluated`, `dispatch.act` (run-logging 11.2).
      info: (message, fields) => {
        log.info(fields, message);
      },
      // `dispatch.act.failed`, `dispatch.evaluate.failed`, `dispatch.action.settle_failed`.
      error: (message, fields) => {
        log.error(fields, message);
      },
      // An agent's grant, revoke or dismiss, with its audit context.
      note: (message, fields) => {
        log.info(fields, message);
      },
    }),
  );
  // `next_to_run` and `unblock_cr` (_plans/dispatcher-keeps-work-moving.md Phases 2–5): the
  // services the Dispatcher's pass, the tools and the routes call. Both write their history to
  // `dispatch.actions` through `getActionHistory()`.
  registerNextToRun(nextToRunService(actingLock(prisma)));
  registerUnblock({
    unblock: async (input) => {
      const service = await unblockService();
      return service.unblock(input);
    },
    noteMoved: async (changeRequestId) => {
      const service = await unblockService();
      await service.noteMoved(changeRequestId);
    },
  });
  // The Dispatcher's own record in this process (_plans/dispatcher-keeps-work-moving.md 6.3, 6.5),
  // registered here, not with the shared checks: only the api constructs the Dispatcher, runs its
  // sweep loop (`index.ts`) and serves the status, so a worker has nothing of it to report. Both
  // non-blocking: a stalled or held Dispatcher starts nothing new, and running work goes on.
  registerReadinessCheck(
    new DispatchHeartbeatReadinessCheck({
      beat: () => getDispatchPulse().sweep(),
      staleIntervals: () => getSettings().get(HEARTBEAT_STALE_INTERVALS),
    }),
  );
  registerReadinessCheck(
    new DispatchProgressReadinessCheck({
      stalls: () => getDispatchPulse().stalls(),
      customerName: async (customerId) => {
        const customer = await getOrgDirectory().customer(customerId);
        return customer?.name ?? null;
      },
    }),
  );
  registerReadinessCheck(
    new DispatchHeldReadinessCheck({
      held: () => getDispatchPulse().held(),
      customerName: async (customerId) => {
        const customer = await getOrgDirectory().customer(customerId);
        return customer?.name ?? null;
      },
    }),
  );
  // The settings page saves the switch through the Dispatcher, never past it (6.1): its action
  // row, and an evaluation on switch-on.
  settings.service.registerWriter(DISPATCH_ACTS.key, {
    set: (at, value, by) => getDispatchService().setActs(customerOf(at), value === true, by),
    reset: (at, by) => getDispatchService().setActs(customerOf(at), null, by),
  });

  // One Loki source: the run record's logs part, and `cr_logs` through change requests' own
  // port (_plans/change-request-agent-interface.md, 1.5), with the stack's Loki retention. Both
  // match a line by the CR id, the workflow id or a correlation id
  // (_plans/failure-logging-and-diagnosis.md, 6.1); `CrLogQuery` is a `RunLogQuery` as it stands.
  // `cr_logs` alone reads a parked attempt's own lines at any level beside them
  // (_plans/cr-diagnosis-finds-the-cause.md, 3.2); the run record's read is unchanged.
  // `cr_logs { level, narrative }` reads the run's story through `narrativeLines`, and every read
  // keeps this stack's own lines plus the shared Temporal server's
  // (_plans/run-logging/run-logging-and-error-handling.md, 1.3): `ROGO_STACK` is the compose
  // project Alloy labels them with; a process not told it reads every project, as before.
  const runLogs = new LokiRunLogSource({
    url: env.LOKI_URL,
    project: env.ROGO_STACK === 'unknown' ? undefined : env.ROGO_STACK,
  });
  registerCrLogSource({
    lines: (query) => runLogs.warnAndErrorLines(query),
    attemptLines: (query) => runLogs.attemptLines(query),
    narrativeLines: (query) => runLogs.narrativeLines(query),
    // A paged read in time order (_plans/cr-assist-tool-limits.md, 2.3).
    pageLines: (query) => runLogs.pageLines(query),
    retentionMs: logRetentionMs,
  });
  const runRecording = wireRunRecording(prisma, temporalConnection, boot, {
    runLogs,
    logRetentionMs,
  });
  const analyses = systemAnswersAnnounced(new PrismaAnalysisStore(prisma));
  // Conversations about runs (_plans/cr-retro/run-analysis-service.md, 7.2): hosted sessions in
  // the api, on the agent assigned to `run_conversation`; no subscription slot.
  const conversations = new RunConversations({
    conversations: new PrismaConversationStore(prisma),
    rows: getConversationStore,
    base: getConversations,
    analyses,
    host: getSessionHost,
    reads: getRunAnalysisReads,
    checkouts: runAnalysisCheckouts,
    agentFor: async (repositoryId) => {
      if (repositoryId === null) return null;
      const resolved = await getEffectiveAgentResolver().resolve({
        activityType: RUN_CONVERSATION_ACTIVITY,
        repositoryId,
      });
      return resolved?.assignment.agentId ?? null;
    },
    agentOf: (agentId) => getAgentService().findById(agentId),
    readBudget: boot.get(RUN_ANALYSIS_READ_BUDGET),
    logger: log,
  });
  hostedSessions.onParked(RUN_ANALYSIS_SESSION_FEATURE, (key, why) =>
    conversations.parked(key, why),
  );
  // A purpose of the base conversation (_plans/mvp-rework/03-move-chats-onto-base.md, step 4): a
  // question goes through the base, queued, and a parked session re-opens in the background.
  registerConversationPurpose(buildRunConversationPurpose(conversations, getSessionHost));
  registerSessionJoinRule(
    RUN_ANALYSIS_SESSION_FEATURE,
    purposeJoinRule(
      RUN_ANALYSIS_SESSION_FEATURE,
      (id) => conversations.joinAllowed(id),
      'the conversation is closed',
    ),
  );
  registerRunAnalysisService(
    new RunAnalysisService({
      conversations,
      reader: new PrismaRunRecordReader(prisma),
      catalog: new PrismaRunRecordCatalog(prisma),
      snapshots: runRecording.recorder,
      launcher: new TemporalAnalysisLauncher(temporalConnection, {
        namespace: env.TEMPORAL_NAMESPACE,
        taskQueue: env.TEMPORAL_TASK_QUEUE,
        // Live: read at each launch and carried in the analysis's input
        // (_plans/settings-registry/step-execution-limits.md, 2.5).
        timeouts: async () => ({
          startToCloseTimeoutMs: await settings.service.get(RUN_ANALYSIS_START_TO_CLOSE_TIMEOUT_MS),
          heartbeatTimeoutMs: await settings.service.get(RUN_ANALYSIS_HEARTBEAT_TIMEOUT_MS),
        }),
        limits: async (analysisId) => {
          const analysis = await analyses.get(analysisId);
          const recordId = analysis?.recordIds[0];
          const record =
            recordId === undefined
              ? null
              : await new PrismaRunRecordReader(prisma).record(recordId);
          const customerId = analysis?.customerId ?? record?.customerId;
          let at: SettingScope = GLOBAL_SCOPE;
          if (customerId != null) at = { level: 'customer', id: customerId };
          if (record?.repositoryId != null) at = { level: 'repository', id: record.repositoryId };
          const captured = await settings.service.snapshot(at);
          return {
            maximumAttempts: frozenValue(captured, RUN_ANALYSIS_MAXIMUM_ATTEMPTS),
            failureMaximumAttempts: frozenValue(captured, RUN_ANALYSIS_FAILURE_MAXIMUM_ATTEMPTS),
            retryInitialIntervalMs: frozenValue(captured, RUN_ANALYSIS_RETRY_INITIAL_INTERVAL_MS),
            retryBackoffCoefficient: frozenValue(captured, RUN_ANALYSIS_RETRY_BACKOFF_COEFFICIENT),
            retryMaximumIntervalMs: frozenValue(captured, RUN_ANALYSIS_RETRY_MAXIMUM_INTERVAL_MS),
            caps: headlessRunCapsOf((setting) => frozenValue(captured, setting)),
          };
        },
      }),
      kinds: analysisKinds(),
      analyses,
      findings: new PrismaFindingStore(prisma),
      // The rule checks are the Run Audit Service's (_plans/cr-retro/run-audit-service.md).
      // Every audit check, and the audit's sets: `audit@1` runs by name for any asker. The review
      // cycle's checks (`audit@10`) read a delivery's parts through the registered contracts.
      checks: registerAuditChecks(new CheckRegistry(), { reviewProtocol: reviewProtocolReads }),
      logger: log,
    }),
  );

  const runRetrospectives = wireRunRetrospectives(prisma, getRunAnalysisService(), boot);
  // The top improvements across retrospectives (_plans/tech-debt-from-retros/top-improvements-tool.md,
  // phase 6): the api's, beside the services it reads through.
  registerImprovementSuggestionService(
    new ImprovementSuggestionService({
      store: new PrismaImprovementSuggestionStore(prisma, new PrismaSweepLeases(prisma)),
      retrospectives: getRunRetrospectiveService(),
      analysis: getRunAnalysisService(),
      rogoRepository: rogoRepositoryOf(prisma),
      logger: getLogger(),
      holder: env.HOSTNAME,
    }),
  );
  const runAudit = wireRunAudit(prisma, getRunAnalysisService(), boot);
  const botHooks = wireBotHooks(prisma, systemStore, boot);
  const targetChat = wireTargetChat(prisma, hostedSessions, boot);
  wireAssist(prisma);
  const baseConflicts = wireBaseConflictProposals(boot);
  const decisions = wireDecisions();
  wireNextActions();

  // `cr_timing` (_plans/change-request-agent-interface.md, 1.4): the report `pnpm cr:timing` prints.
  registerCrTiming(new PrismaCrTiming(prisma));
  // `explain_cr`'s attempt and cause chain (_plans/cr-diagnosis-finds-the-cause.md 2.2-2.3).
  registerCrAttemptReader(new PrismaCrAttemptReader(prisma));

  const agentApprovals = wireAgentApprovals(prisma, boot);
  wireDeploymentInfo();
  wireBenchRuns(prisma);
  const agentSignals = wireAgentSignals(prisma, boot);
  const workSignals = wireWorkSignals(prisma, boot);
  const stepIns = wireStepIns(hostedSessions);

  log.info('infrastructure.api.wired');
  return {
    productAreaSynchronization: {
      start: () => startAreaSynchronization(getAreaSynchronizationService()),
    },
    productTicketStatus: { consumer: ticketBoards.statusConsumer },
    productWorkPolicy: {
      consumer: new WorkPolicyConsumer({
        policy: {
          intakeChanged: (customerId, intakeId) =>
            getWorkByPolicy().intakeChanged(customerId, intakeId),
          ticketOpened: (changeRequestId) => getWorkByPolicy().ticketOpened(changeRequestId),
          proposalCreated: (customerId, proposalId) =>
            getWorkByPolicy().proposalCreated(customerId, proposalId),
        },
        proposals: {
          announce: (customerId, proposalId, type, viewer: Viewer) =>
            getSiteWorkProposals().announce(customerId, proposalId, type, viewer),
        },
        logger: getLogger(),
      }),
      start: () => startWorkByPolicy(getWorkByPolicy()),
    },
    productTicketTriage: {
      start: () =>
        startTicketTriage({
          service: ticketBoards.triage,
          connections: getTicketBoardConnections(),
          leases: new PrismaSweepLeases(prisma),
          holder: `${env.HOSTNAME}:${String(process.pid)}:${randomUUID().slice(0, 8)}`,
          enabled: () => getSettings().get(PRODUCT_TICKETS_ENABLED),
          intervalMs: (customerId) =>
            getSettings().get(PRODUCT_TICKETS_INTERVAL_MS, { level: 'customer', id: customerId }),
        }),
    },
    productAttachments: {
      start: () =>
        startAttachmentOps(
          new AttachmentOpsWorker({
            ops: getAttachmentOps(),
            files: ownerFiles(getAttachments(), getWorkItemFiles),
            leases: new PrismaSweepLeases(prisma),
            logger: log,
          }),
          log,
        ),
    },
    runRecording,
    runRetrospectives,
    runAudit,
    botHooks,
    targetChat,
    baseConflicts,
    decisions,
    agentApprovals,
    agentSignals,
    workSignals,
    stepIns,
    conversationWorkspaces: {
      releaseRecovered: (keys) => {
        conversationService.releaseRecovered(keys);
      },
      startSweep: () => startWorkspaceSweep(conversationWorkspaces, log),
    },
    transcripts: {
      // On the run record sweep's interval: the same attempts, copied before they are recorded.
      startSweep: () =>
        startTranscriptSweep({
          copy: transcriptCopyDeps(),
          leases: new PrismaSweepLeases(prisma),
          intervalMs: boot.get(RUN_RECORD_SWEEP_INTERVAL_MS),
          logger: log,
        }),
    },
  };
}

// A person stepping into a running step (_plans/mvp-rework/04-join-any-session.md, "API"): the
// service the routes call, and the consumer that ends a step-in the change request moved past.
function wireStepIns(hostedSessions: HostedSessions): { consumer: IEventConsumer } {
  const log = getLogger();
  // The steer chat on a stopped run (step 7): the `headless_run` purpose on 02's base, the
  // `step_in` hold that keeps it writable, and its subscription slot released when its session
  // is parked.
  const chat = new StepInChat({
    host: getSessionHost,
    conversations: getConversationStore,
    anchors: findHostedSessionStore,
    log: getAgentSessionLog,
    stepIns: getStepIns,
    agentOf: (id) => getAgentService().findById(id),
    slots: () => new SubscriptionChatSlots(getSubscriptionStore, log),
    logger: log,
  });
  const purpose = chat.purpose();
  registerConversationPurpose(purpose);
  registerChatHold('step_in', (target) => chat.holdOpen(target));
  // A run's ask of the person (05-asking-the-person): the same chat on the asking session, open
  // while the ask is neither claimed nor answered; an answer ends the chat's hold on the session.
  registerPersonAskChat({
    closeDriverOf: async (sessionKey) => {
      const conversationId = headlessRunConversationId(sessionKey);
      if (conversationId !== null) await chat.closeDriverOf(conversationId);
    },
    chatOf: async (sessionKey) => {
      const talk = await chat.talkable(sessionKey);
      return talk.ok
        ? { available: true, conversationId: talk.conversationId }
        : { available: false, reason: talk.why };
    },
  });
  registerChatHold('ask', (target) =>
    getPersonAskService().holdOpen(
      target.changeRequestId,
      headlessRunSessionKey(target.conversationId),
    ),
  );
  // A park reaches the purpose's own `onParked`: 02 has no park-to-purpose path of its own (target
  // chat registers its park the same way), so the feature's park handler hands it on.
  hostedSessions.onParked(STEP_SESSION_FEATURE, (key, why) =>
    purpose.onParked === undefined ? Promise.resolve() : purpose.onParked(key, why),
  );
  // Ask a copy (step 9): the `run_copy` purpose, a fork of the run's session opened at once, its
  // slot released when its session is parked or closed.
  const copy = new RunCopyChat({
    host: getSessionHost,
    conversations: getConversationStore,
    base: findConversations,
    anchors: findHostedSessionStore,
    agentOf: (id) => getAgentService().findById(id),
    slots: () => new SubscriptionChatSlots(getSubscriptionStore, log),
    newId: () => randomUUID(),
    logger: log,
  });
  const copyPurpose = copy.purpose();
  registerConversationPurpose(copyPurpose);
  hostedSessions.onParked(RUN_COPY_FEATURE, (key, why) =>
    copyPurpose.onParked === undefined ? Promise.resolve() : copyPurpose.onParked(key, why),
  );
  const service = new StepInService({
    stepIns: getStepIns,
    interventions: getRunInterventions,
    records: getActivityRecordRepository,
    states: getCrStateReader,
    input: requireCrInput,
    assertCanAct: assertControllable,
    chat: () => chat,
    copy: () => copy,
    copyOffered: (harness) => RunCopyChat.offered(harness),
    logger: log,
  });
  registerStepInService(service);
  return { consumer: new StepInEndsConsumer(() => service) };
}

// Work signals (_plans/work-tracking-agent-interface.md, 4.2, 4.3): the watch over every work-item
// write and every change request ending or moving, the outbox (platform's, registered by
// `wireAgentSignals` above) written under each signal's cause key, the relay of `work.signal.*` to
// `rogo:events` on its own lane (bot hooks deliver them), and the sweep, under its lease, for what
// no event announces.
//
// The sweep's lease holder is this process, not this host: two api processes on one hostname each
// hold their own, so only one runs a pass. The relay is also handed to the proposals service
// (wired before it, in `wireSharedPorts`) through `workSignalRelay`.
function wireWorkSignals(prisma: PrismaClient, boot: BootValues): WorkSignalling {
  const log = getLogger();
  const signals = new WorkSignals({
    outbox: getSignalOutbox(),
    publish: (event) => getEventPublisher().publish(event),
    customers: async () => {
      const org = getOrgDirectory();
      const out: string[] = [];
      for (const client of await org.clients()) {
        for (const customer of await org.customers(client.id)) out.push(customer.id);
      }
      return out;
    },
    pendingApproval: async (workItemId) => {
      const service = getApprovalService();
      const [request] = await service.list({
        status: ['pending'],
        subject: { kind: 'work_item', id: workItemId },
        limit: 1,
      });
      return request === undefined
        ? null
        : { id: request.id, url: service.view(request).approveUrl };
    },
    lease: new PrismaWorkSignalSweepLease(new PrismaSweepLeases(prisma)),
    holder: `${env.HOSTNAME}:${String(process.pid)}:${randomUUID().slice(0, 8)}`,
    staleDays: boot.get(WORK_SIGNAL_STALE_DAYS),
    logger: log,
  });
  workSignalRelay = () => signals.relay();
  return {
    consumer: new WorkSignalWatchConsumer(signals, log),
    relay: () => signals.relay(),
    startSweep: () => startWorkSignalSweep(signals, boot.get(WORK_SIGNAL_SWEEP_MS), log),
  };
}

// Agent signals (_plans/change-request-agent-interface.md, 5.1–5.3): the outbox, the watch over
// the CR events and the in-flight read, the relay to `rogo:events` (bot hooks deliver them), and
// the sweep for what no event announces. The outbox is platform's, shared with the work tracking
// interface (_plans/work-tracking-agent-interface.md, 4.3), which reads it through
// `getSignalOutbox()` and relays its own `work.signal.*` rows on its own lane.
function wireAgentSignals(prisma: PrismaClient, boot: BootValues): AgentSignalling {
  const log = getLogger();
  const outbox = new PrismaSignalOutbox(prisma);
  registerSignalOutbox(outbox);
  const endings = new PrismaCrEndings(prisma);
  const signals = new AgentSignals({
    outbox,
    publish: (event) => getEventPublisher().publish(event),
    customerOf: async (changeRequestId) => {
      const cr = await getChangeRequestService().findById(changeRequestId);
      return cr === null ? null : getOrgDirectory().customerOfRepository(cr.repositoryId);
    },
    customers: async () => {
      const org = getOrgDirectory();
      const out: string[] = [];
      for (const client of await org.clients()) {
        for (const customer of await org.customers(client.id)) out.push(customer.id);
      }
      return out;
    },
    inFlight: async (customerId, viewer: Viewer) => {
      const work = await getWorkInFlight().of(customerId, viewer);
      return work.view.items.flatMap((item) => (item.type === 'change_request' ? [item] : []));
    },
    endingOf: (changeRequestId) => endings.of(changeRequestId),
    endedSince: (since, limit) => endings.since(since, limit),
    pendingApproval: async (changeRequestId) => {
      const service = getApprovalService();
      const [request] = await service.list({
        status: ['pending'],
        subject: { kind: 'change_request', id: changeRequestId },
        limit: 1,
      });
      return request === undefined
        ? null
        : { id: request.id, url: service.view(request).approveUrl };
    },
    factsExtra: portFactsExtraSources,
    logger: log,
  });
  return {
    consumer: new AgentSignalConsumer(signals),
    relay: () => signals.relay(),
    startSweep: () => startAgentSignalSweep(signals, boot.get(AGENT_SIGNAL_SWEEP_MS), log),
  };
}

// Ask (_plans/intake-reruns-and-ask-about-intake.md, Phases 4 and 6): the registry of starts — one
// entry per kind: `cr` ("Ask about this CR"), `intake` ("Ask about this intake"), `work_item`
// ("Ask about this work item") and `ask` (plain Ask) — the `assist` purpose, its open route's
// service, and its room's join rule (open, and the purpose's join rule) under its key prefix and
// the CR assistant's legacy one.
function wireAssist(prisma: PrismaClient): void {
  const resolveRoot = repoRootResolver(prisma);
  // Every Ask reads the customer's code (askCodeOf): each repository at its default branch, and
  // the folder that holds all its change requests' live worktrees, when it is there.
  const customerCode = async (customerId: string, viewer: Viewer): Promise<WorkspaceNeed[]> => {
    const repos = await getOrgDirectory().repositoriesOfCustomer(customerId, viewer.restrictedTo());
    const needs: WorkspaceNeed[] = [];
    for (const repo of repos) {
      needs.push({ repositoryId: repo.id, branch: repo.defaultBranch });
      // silent-catch-ok: a repository whose root cannot be resolved has no worktrees to read; its default branch is still mounted
      const root = await resolveRoot(repo.id).catch(() => null);
      if (root === null) continue;
      const live = worktreesRoot(env.SOURCE_ROOT, root);
      if (await isDirectory(live)) {
        needs.push({
          kind: 'folder',
          repositoryId: repo.id,
          name: `${repo.name} worktrees`,
          path: live,
        });
      }
    }
    return needs;
  };
  const starts = new AskStarts([
    ...productAskStarts(),
    intakeAskStart({
      intakeOf: intakeAskFacts,
      customerOfRepository: (repositoryId) => getOrgDirectory().customerOfRepository(repositoryId),
    }),
    workItemAskStart({
      workItemOf: workItemAskFacts,
      customerOfRepository: (repositoryId) => getOrgDirectory().customerOfRepository(repositoryId),
    }),
    plainAskStart({
      customersOf: (by, viewer: Viewer) =>
        askableCustomers(by, getOrgDirectory(), getConversationAccess(), viewer),
    }),
    crAskStart({
      customerOf: (changeRequestId) => getSubjectCustomers().of('changeRequestId', changeRequestId),
      subjectOf: async (changeRequestId) => {
        const cr = await getChangeRequestService().findById(changeRequestId);
        return cr === null ? null : { number: cr.crNumber, title: cr.title };
      },
      // The code its session reads (_plans/chats-read-code.md 2.2): the CR's repository and
      // branches, and that repository's customer now.
      crOf: async (changeRequestId) => {
        const cr = await getChangeRequestService().findById(changeRequestId);
        return cr === null
          ? null
          : {
              repositoryId: cr.repositoryId,
              featureBranchName: cr.featureBranchName,
              targetBranch: cr.targetBranch,
            };
      },
      customerOfRepository: (repositoryId) => getOrgDirectory().customerOfRepository(repositoryId),
      // The CR's live worktree, when it is on this stack.
      worktreeOf: async (changeRequestId) => {
        const cr = await getChangeRequestService().findById(changeRequestId);
        if (cr?.featureBranchName == null) return null;
        const dir = await getGitService()
          .resolveWorktreePath(cr.repositoryId, cr.id)
          // silent-catch-ok: a worktree that cannot be resolved is none; the CR's branch is read as committed
          .catch(() => null);
        return dir !== null && (await isDirectory(dir)) ? dir : null;
      },
    }),
  ]);
  const service = new AskService({
    sitePrimer: sitePrimerFromPorts((events) =>
      filesOf(events).map(({ name, format, version }) => ({ name, format, version })),
    ),
    fullAccessDirectories: [env.SOURCE_ROOT, env.DATA_DIR],
    customerCode,
    productCode: (customerId, productId, viewer: Viewer) =>
      productCode(getOrgDirectory(), getRepositoryFunctionalAreas(), customerId, productId, viewer),
    store: getConversationStore,
    host: getSessionHost,
    access: getConversationAccess,
    starts,
    agentFor: async (customerId) => {
      const resolved = await resolveAgentForCustomer(ASSIST_ACTIVITY, customerId);
      return resolved?.agentId ?? null;
    },
    agentOf: (agentId) => getAgentService().findById(agentId),
    // A conversation opened as the CR assistant keeps its folder: its harness transcript (the
    // hosted resume anchor) is under it.
    folderOf: (id, sessionKey) =>
      new FsChatFolders(
        path.join(
          env.DATA_DIR,
          sessionKey.startsWith(`${ASSIST_LEGACY_FEATURE}:`)
            ? ASSIST_LEGACY_FEATURE
            : ASSIST_FEATURE,
        ),
      ).prepare(id),
    deliver: (key, input) => getConversations().deliver(key, input),
    logger: getLogger(),
  });
  registerAskService(service);
  registerConversationPurpose(buildAssistPurpose(service));
  for (const feature of [ASSIST_FEATURE, ASSIST_LEGACY_FEATURE]) {
    registerSessionJoinRule(
      feature,
      purposeJoinRule(
        feature,
        async (id) => {
          const conversation = await service.conversationOf(id);
          return conversation?.state === 'open';
        },
        'the conversation is closed',
      ),
    );
  }
}

// Which instance this is and how its running build compares with the images rogo-admin built
// (_plans/deploy-instances.md, 3.2-3.3): the snapshot the admin's agent wrote onto the box, read
// from a file — never a call to the admin (Security boundary) — for `GET /api/deployment`.
function wireDeploymentInfo(): void {
  registerDeploymentInfo(
    new DeploymentInfoService(
      new FsDeploymentSnapshotReader(env.ROGO_DEPLOYMENT_FILE),
      {
        instanceId: env.ROGO_INSTANCE_ID,
        instanceName: env.ROGO_INSTANCE_NAME,
        stack: env.ROGO_STACK,
        deploySha: env.DEPLOY_SHA,
        staleAfterMs: env.ROGO_DEPLOYMENT_STALE_SECONDS * 1000,
      },
      { logger: getLogger() },
    ),
  );
}

// The bench as a service (_plans/post-deploy-bench.md, Phase 3): `bench_runs` rows and the runner
// that runs `scripts/design-bench.ts` as the api's child, read by `/api/dev/bench/runs` and the
// `bench_*` tools. Never on production — there neither the routes nor the runner exist. At boot,
// an open row has no child any more (`reconcile`, off the boot path).
function wireBenchRuns(prisma: PrismaClient): void {
  if (env.NODE_ENV === 'production') return;
  const log = getLogger();
  const storeRoot = path.join(env.DATA_DIR, 'bench');
  const processes = new ProcBenchProcesses();
  const reports = new FileBenchReportStore(storeRoot);
  const runner = new CliBenchRunner({
    store: new PrismaBenchRunStore(prisma),
    reports,
    owned: {
      async cancelChangeRequest(crId, by) {
        await sendControlSignal(crId, 'cancel', by);
      },
      async cancelIntake(intakeId, by) {
        const intake = await prisma.intake.findUnique({
          where: { id: intakeId },
          select: { customerId: true, status: true },
        });
        if (
          intake === null ||
          ['cancelled', 'closed', 'failed', 'approved'].includes(intake.status)
        )
          return;
        await getIntakeActions().cancel(intakeId, intake.customerId, by);
      },
    },
    processes,
    probe: (own) => new ProcAdmissionProbe(processes, own),
    spawn: spawnDetached,
    stack:
      env.ROGO_INSTANCE_NAME === 'develop' ||
      env.ROGO_STACK === 'rogo-develop' ||
      env.ROGO_STACK === 'rogo-core-develop'
        ? 'develop'
        : 'local',
    apiDir: apiDirOf(import.meta.dirname),
    storeRoot,
    childEnv: (runId) =>
      benchChildEnv(process.env, { port: env.PORT, dataDir: env.DATA_DIR, runId }),
    logger: log,
  });
  registerBenchRuns(runner);
  void runner.reconcile().then(
    (count) => {
      if (count > 0) log.warn({ count }, 'bench.runs.reconciled_at_boot');
    },
    (error: unknown) => {
      log.warn({ err: error }, 'bench.runs.reconcile_failed');
    },
  );
}

// Agent approvals (_plans/change-request-agent-interface.md, Phase 2): the store, the service every
// agent interface hands its gated calls to (each registers its tools' executors with
// `registerApprovalExecutor`), and the sweep that expires requests and recovers interrupted
// executions. A person opens a request at `<WEB_ORIGIN>/approvals/<id>`.
function wireAgentApprovals(prisma: PrismaClient, boot: BootValues): AgentApproving {
  const log = getLogger();
  const service = new ApprovalService({
    store: new PrismaApprovalRequests(prisma, new PrismaSweepLeases(prisma)),
    linkOf: (id) => new URL(`/approvals/${id}`, env.WEB_ORIGIN).toString(),
    holder: env.HOSTNAME,
    ttlMs: boot.get(AGENT_APPROVAL_TTL_MINUTES) * 60_000,
    logger: log,
  });
  registerApprovalService(service);
  // An act's card in a conversation (_plans/mvp-rework/11-rogo-toolsets.md, A3): every request a
  // person through a conversation filed gets one `approval.decided` in that conversation, however
  // it was decided; the next turn's text carries the outcomes the model was not told.
  const cards = new ConversationApprovalCardsService({
    host: getSessionHost,
    conversations: getConversations,
    approvals: () => service,
    logger: log,
  });
  registerConversationApprovalCards(cards);
  service.onSettled((request) => cards.settled(request));
  // The change request agent interface's act tools (_plans/change-request-agent-interface.md, 3.4).
  registerActExecutors();
  // The work tracking agent interface's (_plans/work-tracking-agent-interface.md, 1.3), subject
  // `work_item`.
  registerWorkActExecutors();
  // The `rogo` toolset's acts as conversation cards (_plans/cr-assist-all-tools.md).
  registerBotCardExecutors();
  // The toolset catalog (_plans/mvp-rework/11-rogo-toolsets.md, R3): the four agent-interface
  // toolsets' rows, which their HTTP MCPs serve and a conversation mounts (R5).
  registerRogoTools(new CatalogRogoTools());
  registerCrToolset();
  registerWorkToolset();
  registerEditorTools(EDITOR_TOOLS);
  registerBotToolsets();
  registerProductActExecutors();
  registerProductToolset(repositoryQuestionTools());
  registerSiteAskReads(siteAskReads);
  registerSiteMessageLedger(new PrismaSiteMessageLedger(prisma));
  registerDocumentRenderer(new LibraryDocumentRenderer());
  registerSiteFiles(
    siteFilesFromPorts((conversation, name, content) =>
      new FsChatFolders(
        path.join(
          env.DATA_DIR,
          conversation.sessionKey.startsWith(`${ASSIST_LEGACY_FEATURE}:`)
            ? ASSIST_LEGACY_FEATURE
            : ASSIST_FEATURE,
        ),
      ).write(conversation.id, name, content),
    ),
  );
  registerSiteConversations(siteConversationsFromPorts());
  registerConversationImageFiles(
    new CheckoutImageFiles(path.join(env.DATA_DIR, 'worktrees', 'conversations')),
  );
  // The editor's allow-list against that catalog (_plans/mvp-rework/14-skills-for-my-sessions.md,
  // 3.3): a name served twice, or none, stops the boot.
  checkEditorTools();
  // The answer blocks' reads in the api (model-step-tools 10.1): the catalog's own rows, each held
  // to the caller's guard.
  registerAnswerReads(catalogReadsFor);
  return {
    sweep: () => service.sweep(),
    startSweep: () => startApprovalSweep(service, boot.get(AGENT_APPROVAL_SWEEP_MS), log),
  };
}

// Park triage, advisory (_plans/jev/jev-pilots-implementation.md 4.2, 4.3): the api's consumer of
// `cr.blocked` (the park's row claimed, then asked) and of what answers a resumed park, and the
// boot backstop. Without a route for the use's model or a fallback every park abstains `no_route`:
// no row, no bump.
// The same consumer labels the gate comment ledger's rows from each gate's verdict (5.3).
function wireDecisions(): Deciding {
  const log = getLogger();
  // An automatic Resume, when `park_triage` acts (7.2): the control route's own Resume, as
  // `system:decisions`. Built and left off: nothing sends it while ROGO_DECIDE_ACT is unset.
  registerParkResumer(new ActParkResumer());
  const triage = new ParkTriage({ logger: log, captureContent: env.CAPTURE_AGENT_CONTENT });
  const outcomes = new ParkOutcomes({ logger: log });
  const ledger = new GateLedgerOutcomes({ logger: log });
  return {
    consumer: new DecisionsConsumer(triage, outcomes, ledger),
    backstop: () => triage.backstop(),
  };
}

// Next actions (_docs/features/next-actions.md): every subject that waits, registered once; the
// registry refuses a kind with no catalog entry or no executor, so a bad registration fails boot.
function wireNextActions(): void {
  registerNextActions(nextActionsService());
}

// Claude's proposals for a merge conflict with a CR's target branch
// (_plans/merge-conflict-with-main.md 2.3, 2.4): the proposer over the shared ports, and the api's
// loop that runs it under a lease held as this process (Open decision D).
function wireBaseConflictProposals(boot: BootValues): BaseConflictProposing {
  const log = getLogger();
  const proposer = new ConflictProposer({
    conflicts: getBaseConflicts,
    featureRuns: getFeatureHeadlessRuns,
    frozenSettings: (crId) => getFrozenSettings().read(crId),
    changeRequests: getChangeRequestService,
    git: getGitService,
    // The proposal's merge typechecked in a look-only copy (model-step-tools 9.1).
    runner: getVerificationRunner,
    notifier: getCrChangeNotifier,
    customerOf: (repositoryId) => getOrgDirectory().customerOfRepository(repositoryId),
    agentFor: async (repositoryId) => {
      const resolved = await getEffectiveAgentResolver().resolve({
        activityType: MERGE_RESOLUTION_ACTIVITY,
        repositoryId,
      });
      return resolved?.assignment.agentId ?? null;
    },
    engine: () => featureRunPorts('full'),
    newCopyId: () => randomUUID(),
    logger: log,
  });
  return {
    startPropose: () =>
      startProposeLoop(proposer, env.HOSTNAME, boot.get(BASE_CONFLICT_PROPOSE_MS), log),
  };
}

// Target chat (_plans/target-chat-and-attachments.md, phase 3): the engine over its store, the
// hosted sessions and the attachments; the form target and the work item's extension of it; its
// park handler, its join rule — the opener, while it is open — and its sweep's timer.
function wireTargetChat(
  prisma: PrismaClient,
  hostedSessions: HostedSessions,
  boot: BootValues,
): TargetChatting {
  const log = getLogger();
  const service = new TargetChatService({
    store: new PrismaTargetChatStore(prisma, new PrismaSweepLeases(prisma)),
    host: getSessionHost,
    attachments: getAttachments,
    folders: new FsChatFolders(path.join(env.DATA_DIR, 'target-chat')),
    agentFor: async (activityType, customerId) => {
      const resolved = await resolveAgentForCustomer(activityType, customerId);
      return resolved?.agentId ?? null;
    },
    agentOf: (agentId) => getAgentService().findById(agentId),
    idleMinutes: boot.get(TARGET_CHAT_IDLE_MINUTES),
    logger: log,
    holder: env.HOSTNAME,
  });
  registerTargetChatService(service);
  // Target chat is the base conversation's first purpose (_plans/mvp-rework/02-base-conversation.md,
  // A4): its messages go through the base's `deliver`, its routes are thin callers.
  registerConversationPurpose(buildTargetChatPurpose(service, getSessionHost));
  registerChatTarget(formTarget);
  registerChatTarget(
    buildFormTarget({
      type: WORK_ITEM_TARGET,
      guide: MOCKUP_GUIDE,
      title: (ctx) => `a work item draft (${ctx.ref.formId})`,
      tools: (ctx) => workItemChatTools(ctx),
      subjects: workItemChatSubjects,
      repositoriesOf: workItemRepositoriesOf,
    }),
  );
  // The assistant beside the conflict pane (_plans/merge-conflict-with-main.md 2.5): the form
  // target over the conflicts' resolutions, with the merge conflict's read tools. Its activity is
  // target chat's own, so asking Claude again needs no assignment of its own.
  registerChatTarget(
    buildFormTarget({
      type: MERGE_CONFLICT_TARGET,
      title: (ctx) => `the resolutions of a merge conflict (${ctx.ref.formId})`,
      tools: (ctx) => mergeConflictChatTools(ctx),
      subjects: mergeConflictChatSubjects,
      repositoriesOf: mergeConflictRepositoriesOf,
    }),
  );
  hostedSessions.onParked(TARGET_CHAT_FEATURE, (key, why) => service.parked(key, why));
  registerSessionJoinRule(TARGET_CHAT_FEATURE, async ({ id, principal, moment }) =>
    (await service.joinAllowed(id, principal.sub, moment))
      ? { ok: true }
      : { ok: false, reason: 'the conversation is not yours, or it is closed' },
  );
  return {
    recover: () => service.recover(),
    startSweep: () =>
      startTargetChatSweep(
        service,
        boot.get(TARGET_CHAT_SWEEP_INTERVAL_MS),
        boot.get(TARGET_CHAT_IDLE_MINUTES),
        log,
      ),
  };
}

// Bot hooks (_plans/cr-retro/improvement-bot.md, phase 2): the store, the fold the consumer runs,
// a person's hooks, and the dispatcher's timer. Secrets are sealed with BOT_HOOKS_SECRET_KEY, or a
// key derived from HEALTH_TOKEN where it is unset.
interface TicketBoardWiring {
  readonly triage: TicketTriageService;
  readonly statusConsumer: TicketStatusConsumer;
}

const maxNewItemsPerDay = (customerId: string) =>
  getSettings().get(PRODUCT_TICKETS_MAX_NEW_ITEMS_PER_DAY, { level: 'customer', id: customerId });

function wireTicketBoards(prisma: PrismaClient, systems: ISystemStore): TicketBoardWiring {
  const secrets =
    env.CONNECTOR_SECRET_KEY === undefined ? null : new SecretBox(env.CONNECTOR_SECRET_KEY);
  const boards = new MondayTicketBoards({
    secrets,
    refused: (fields) => {
      getLogger().warn(fields, 'product.tickets.board_refused');
    },
  });
  registerTicketBoards(boards);
  const connections = new PrismaTicketBoardConnections(prisma);
  registerTicketBoardConnections(connections);
  const work = new ComposedTicketWork({
    systemOf: async (systemId) => {
      const [system] = await systems.byIds([systemId]);
      return system ?? null;
    },
    workItemLink: (displayNumber) => {
      const link = new URL('/work-items', env.WEB_ORIGIN);
      link.searchParams.set('item', displayNumber);
      return link.toString();
    },
  });
  registerTicketWork(work);
  const store = new PrismaTicketTriageStore(prisma);
  registerTicketTriageStore(store);
  const judge = new AskTicketTriageJudge({
    promptRoot: env.PROMPT_ROOT,
    questions: getRepositoryQuestions(),
  });
  registerTicketTriageJudge(judge);
  const scope = { directory: getOrgDirectory(), work };
  const failures = new PrismaTicketTriageFailures(prisma);
  registerReadinessCheck(new TicketTriageFailuresCheck(failures));
  registerTicketBoardAdmin(
    new TicketBoardAdminService({ connections, boards, secrets, scope, failures }),
  );
  const links = new PrismaTicketWorkLinks(prisma);
  registerTicketProposalFacts(
    new TicketProposalFacts({
      links: () => links,
      triage: () => store,
      connections: () => connections,
    }),
  );
  const mirror = new TicketStatusMirror({
    connections,
    boards,
    links,
    work,
    scope,
    maxNewItemsPerDay,
    cursors: new PrismaSweepCursors(prisma),
    report: (connectionId, workItemId, reason) => {
      getLogger().warn({ connectionId, workItemId, reason }, 'product.tickets.direct_work');
    },
  });
  const statusConsumer = new TicketStatusConsumer({
    mirror,
    ordering: new TicketWorkOrdering({ links, store, connections, work }),
    enabled: () => getSettings().get(PRODUCT_TICKETS_ENABLED),
    workItemOfChangeRequest: async (changeRequestId, viewer: Viewer) => {
      const linked = await getWorkItemChangeRequests().workItemsOf([changeRequestId], viewer);
      return linked.get(changeRequestId)?.id ?? null;
    },
    logger: getLogger(),
  });
  const triage = new TicketTriageService({
    currentEvidence: async (repositoryId, revision, paths) => {
      const repo = await getRepositoryService().findById(repositoryId);
      if (!repo?.isActive) return false;
      const git = getGitService();
      await git.ensureBareClone(repositoryId, repo.repoUrl);
      const current = await git.headSha(repositoryId, `origin/${repo.defaultBranch}`);
      if (!current) return false;
      if (current === revision) return true;
      for (const file of paths) {
        const prior = await git.readFileAtSha(repositoryId, revision, file);
        if (prior === null || prior !== (await git.readFileAtSha(repositoryId, current, file)))
          return false;
      }
      return true;
    },
    links,
    maxNewItemsPerDay,
    connections,
    boards,
    store,
    failures,
    judge,
    work,
    mirror,
    scope,
    maxAttempts: (customerId) =>
      getSettings().get(PRODUCT_TICKETS_MAX_ATTEMPTS, { level: 'customer', id: customerId }),
    summaryMaxLength: (customerId) =>
      getSettings().get(PRODUCT_TICKETS_SUMMARY_MAX_LENGTH, { level: 'customer', id: customerId }),
    reminderDays: (customerId) =>
      getSettings().get(PRODUCT_TICKETS_REMINDER_DAYS, { level: 'customer', id: customerId }),
    waitAfterEditMinutes: (customerId) =>
      getSettings().get(PRODUCT_TICKETS_WAIT_AFTER_EDIT_MINUTES, {
        level: 'customer',
        id: customerId,
      }),
    log: (entry) => {
      const log = getLogger();
      if (entry.outcome === 'failed' || entry.outcome === 'refused' || entry.outcome === 'gave_up')
        log.warn(entry, 'product.tickets.triage');
      else log.info(entry, 'product.tickets.triage');
    },
  });
  registerTicketBoardControls(
    new TicketTriagePreview(
      triage.deps,
      mirror,
      new PrismaTicketPreviews(prisma),
      new PrismaSweepLeases(prisma),
    ),
  );
  return { triage, statusConsumer };
}

function wireBotHooks(prisma: PrismaClient, systems: ISystemStore, boot: BootValues): BotHooking {
  const log = getLogger();
  const store = new PrismaBotHookStore(prisma, new PrismaSweepLeases(prisma));
  const secrets = new SecretBox(env.BOT_HOOKS_SECRET_KEY ?? `bot-hooks:${env.HEALTH_TOKEN}`);
  const hooks = new BotHooks({
    store,
    crs: { summaries: (ids, viewer) => getChangeRequestGateway().summaries(ids, viewer) },
    customerOfRepository: (id) => getOrgDirectory().customerOfRepository(id),
    systemOf: async (systemId) => {
      const [system] = await systems.byIds([systemId]);
      return system === undefined
        ? null
        : {
            systemId: system.id,
            name: system.name,
            customerId: system.customerId,
            builtIn: system.builtIn,
            active: system.active,
          };
    },
    pastEvents: new PrismaPastEvents(getEventLogRepository()),
    secrets,
    logger: log,
  });
  registerBotHooks(hooks);
  const dispatcher = new BotHookDispatcher({
    store,
    sender: new HttpHookSender(),
    secrets,
    logger: log,
    holder: env.HOSTNAME,
  });
  registerBotHookDispatcher(dispatcher);
  return {
    consumer: new BotHookConsumer(hooks),
    startDispatch: () => startBotHookDispatch(dispatcher, boot.get(BOT_HOOK_DISPATCH_MS), log),
  };
}

// The Run Audit Service (_plans/cr-retro/run-audit-service.md, phase 3): its store, the consumer
// the boot path hands `startConsumers`, and the sweeper's timer.
function wireRunAudit(
  prisma: PrismaClient,
  analysis: RunAnalysisService,
  boot: BootValues,
): RunAuditing {
  const log = getLogger();
  const store = new PrismaRunAuditStore(
    prisma,
    new PrismaSweepLeases(prisma),
    new PrismaSweepCursors(prisma),
  );
  const service = new RunAuditService({
    checks: analysis,
    store,
    logger: log,
    events: { publish: (event) => getEventPublisher().publish(event) },
    holder: env.HOSTNAME,
  });
  registerRunAuditService(service);
  const sweeper = new RunAuditSweeper({ service, checks: analysis, store, logger: log });
  return {
    consumer: new RunAuditConsumer(service),
    startSweep: () => startRunAuditSweep(sweeper, boot.get(RUN_AUDIT_SWEEP_INTERVAL_MS), log),
  };
}

// The Run Retrospective Service (_plans/cr-retro/run-retrospective-service.md, phase 4): its
// store, the consumer the boot path hands `startConsumers`, and the reconciler's timer.
function wireRunRetrospectives(
  prisma: PrismaClient,
  analysis: RunAnalysisService,
  boot: BootValues,
): RunRetrospectives {
  const log = getLogger();
  const store = new PrismaRunRetrospectiveStore(
    prisma,
    new PrismaSweepLeases(prisma),
    new PrismaSweepCursors(prisma),
  );
  const types = defaultRetrospectiveTypes();
  const crs = {
    summaries: (ids: string[], viewer: Viewer) => getChangeRequestGateway().summaries(ids, viewer),
  };
  const rogoRepository = rogoRepositoryOf(prisma);
  const service = new RunRetrospectiveService({
    analysis,
    store,
    types,
    crs,
    systemNames: (ids) => getActors().names(ids),
    customerOfRepository: (id) => getOrgDirectory().customerOfRepository(id),
    rogoRepository,
    logger: log,
  });
  registerRunRetrospectiveService(service);
  registerFindingDecisions(
    new FindingDecisions({
      analysis,
      store,
      filer: new TechDebtFiler({
        workItems: {
          create: (input, actor, opId, viewer) =>
            getWorkItemCreator().create(input, actor, opId, viewer),
        },
        clientOf: async (customerId) => {
          const customer = await getOrgDirectory().customer(customerId);
          return customer?.clientId ?? null;
        },
        projectOf: async (customerId, repositoryId) => {
          const repositories = await getOrgDirectory().repositoriesOfCustomer(customerId);
          return repositories.find((r) => r.id === repositoryId)?.projectId ?? null;
        },
        rogoRepository,
      }),
      types,
      crs,
      // A person's accept through a bot links the work item the bot filed
      // (_plans/cr-retro/improvement-bot.md, 3.3).
      workItemOf: async (customerId, workItemId, viewer: Viewer) => {
        const item = await getWorkItemReader().get(customerId, workItemId, viewer);
        return item === null ? null : { id: item.id, displayNumber: item.displayNumber };
      },
      events: { publish: (event) => getEventPublisher().publish(event) },
      logger: log,
    }),
  );
  const reconciler = new RetrospectiveReconciler({
    service,
    analysis,
    store,
    events: { publish: (event) => getEventPublisher().publish(event) },
    logger: log,
  });
  return {
    consumer: new RunRetrospectiveConsumer(service),
    startReconcile: () =>
      startRetrospectiveReconcile(reconciler, boot.get(RUN_RETROSPECTIVE_RECONCILE_MS), log),
  };
}

// Rogo's own repository, where it is registered (production): where a `rogo_*` finding's work
// item is filed, and where the improvement suggestions look for its work, change requests and
// commits. The seed's row (`shyfox -> rogo -> rogo-mvp`), by its clone path. One function for
// every user (top-improvements-tool 5.2).
function rogoRepositoryOf(prisma: PrismaClient): () => Promise<RogoRepository | null> {
  return async () => {
    const row = await prisma.repository.findFirst({
      where: { clonePath: composeClonePath('shyfox', 'rogo', 'rogo-mvp') },
      select: { id: true },
    });
    if (row === null) return null;
    const customerId = await getOrgDirectory().customerOfRepository(row.id);
    return customerId === null ? null : { repositoryId: row.id, customerId };
  };
}

// The model analyst (_plans/cr-retro/run-analysis-service.md, 6.5) and the reads its tools and
// its gate make, in both processes: the worker runs analyses, the api's conversations read too.
function wireModelAnalyst(
  prisma: PrismaClient,
  resolveRepoRoot: (repoId: string) => Promise<string>,
  boot: BootValues,
): RunCheckouts {
  const checkouts = new GitRunCheckouts({
    execution: processGitExecution,
    dataDir: env.DATA_DIR,
    sourceRoot: env.SOURCE_ROOT,
    resolveRepoRoot,
  });
  const findings = new PrismaFindingStore(prisma);
  const analyses = systemAnswersAnnounced(new PrismaAnalysisStore(prisma));
  const reads = {
    reader: new PrismaRunRecordReader(prisma),
    catalog: new PrismaRunRecordCatalog(prisma),
    findings,
    analyses,
    checkouts,
    files: (repositoryId: string, sha: string) => checkouts.files(repositoryId, sha),
  };
  registerRunAnalysisReads(reads);
  // What the improvement suggestions kind's context tools and check read (top-improvements-tool
  // 5.4), in both processes: the worker runs its analysis. A past run's answer is the analysis
  // row `RunAnalysisService.answerOf` reads (the worker holds no RunAnalysisService).
  registerImprovementReads({
    suggestions: new PrismaImprovementSuggestionStore(prisma, new PrismaSweepLeases(prisma)),
    answerOf: (analysisId) => analyses.get(analysisId),
    workItems: {
      list: (customerId, filter, viewer) => getWorkItemReader().list(customerId, filter, viewer),
    },
    inFlight: {
      openTargets: (customerId, viewer) => getWorkItemsInFlight().openTargets(customerId, viewer),
    },
    crs: {
      search: (input, viewer) => getChangeRequestGateway().search(input, viewer),
      similar: (input, viewer) => getChangeRequestGateway().similar(input, viewer),
      summaries: (ids, viewer) => getChangeRequestGateway().summaries(ids, viewer),
    },
    log: checkouts,
    customerOfRepository: (repositoryId) => getOrgDirectory().customerOfRepository(repositoryId),
    rogoRepository: rogoRepositoryOf(prisma),
  });
  registerModelAnalyst(
    new ModelAnalyst({
      analyses,
      findings,
      reads,
      checkouts,
      kinds: analysisKinds(),
      featureRuns: getFeatureHeadlessRuns,
      // An analysis no customer owns runs on the global assignment (top-improvements-tool 2.5).
      agentFor: async (repositoryId) => {
        if (repositoryId === null) return globalAgentFor(RUN_ANALYSIS_ACTIVITY);
        const resolved = await getEffectiveAgentResolver().resolve({
          activityType: RUN_ANALYSIS_ACTIVITY,
          repositoryId,
        });
        return resolved?.assignment.agentId ?? null;
      },
      engine: () => featureRunPorts('read'),
      rogoSource: rogoSourceRoot(),
      readBudget: boot.get(RUN_ANALYSIS_READ_BUDGET),
      logger: getLogger(),
    }),
  );
  // A step's questions about runs (8.2): offered to a contract that asks only while switched on.
  if (boot.get(RUN_ASK_TOOL) === 'on') {
    registerRunQuestions(
      new StepRunQuestions({
        analyses,
        catalog: reads.catalog,
        analyst: getModelAnalyst,
        repositoryOf: async (changeRequestId, viewer: Viewer) => {
          const [summary] = await getChangeRequestGateway().summaries([changeRequestId], viewer);
          return summary?.repositoryId ?? null;
        },
        customerOf: (repositoryId) => getOrgDirectory().customerOfRepository(repositoryId),
        logger: getLogger(),
      }),
    );
  }
  return checkouts;
}

// An analysis a System asked is announced when it ends (`run_analysis.answered`,
// _plans/cr-retro/improvement-bot.md, 2.1), in both processes: the worker ends a model's.
function systemAnswersAnnounced(store: AnalysisStore): AnalysisStore {
  return announcingSystemAnswers(
    store,
    { publish: (event) => getEventPublisher().publish(event) },
    getLogger(),
  );
}

// The running build's source, for a `target+rogo` analysis; null where it cannot be found.
function rogoSourceRoot(): string | null {
  try {
    return harnessRoot();
  } catch (error) {
    getLogger().debug({ err: error }, 'run_analysis.rogo_source.unfound');
    return null;
  }
}

// The Run Recorder and its two triggers (_plans/cr-retro/run-analysis-service.md, phase 4):
// the api records, off every step's path. Each source is its own narrow port.
function wireRunRecording(
  prisma: PrismaClient,
  temporalConnection: Connection,
  boot: BootValues,
  logs: { runLogs: LokiRunLogSource; logRetentionMs: () => Promise<number> },
): RunRecording {
  const log = getLogger();
  const store = {
    writer: new PrismaRunRecordWriter(prisma),
    ledger: new PrismaCaptureLedger(prisma),
    outbox: new PrismaSealedOutbox(prisma),
    work: new PrismaRunRecordWork(prisma),
  };
  const sources = new PrismaRunSources(prisma, getEventLogRepository(), getCrStore);
  const temporal = new Client({
    connection: temporalConnection,
    namespace: env.TEMPORAL_NAMESPACE,
  });
  const assemblers = defaultAssemblers({
    // Through the CR store's copy (one-cr-store 7.3); an attempt not copied yet is copied first.
    transcripts: new CrStoreHarnessTranscripts({
      store: getCrStore,
      copy: (changeRequestId, activityRecordId) =>
        findTranscriptCopy()?.copyAttempt(changeRequestId, activityRecordId) ?? Promise.resolve(),
    }),
    code: new GitRunCodeArchive(env.SOURCE_ROOT, repoRootResolver(prisma), processGitExecution),
    changeRequests: sources,
    events: sources,
    intake: sources,
    work: sources,
    asked: sources,
    reviews: sources,
    stepIns: sources,
    functionalAreaList: sources,
    history: new TemporalHistorySource(() => Promise.resolve(temporal)),
    logs: logs.runLogs,
    // Live: the stack's Loki retention, read for every record (box-disk-maintenance 6.5).
    logRetentionMs: logs.logRetentionMs,
    now: () => new Date(),
  });
  const recorder = new RunRecorder({
    writer: store.writer,
    ledger: store.ledger,
    attempts: sources,
    changeRequests: sources,
    assemblers,
    logger: log,
  });
  const relay = {
    outbox: store.outbox,
    publish: (event: WorkflowEvent) => getEventPublisher().publish(event),
    logger: log,
  };
  return {
    recorder,
    consumer: new RunRecorderConsumer(recorder, relay),
    startSweep: () =>
      startRunRecordSweep({
        prisma,
        intervalMs: boot.get(RUN_RECORD_SWEEP_INTERVAL_MS),
        pass: () => sweepOnce({ ...relay, work: store.work, recorder }),
        logger: log,
      }),
  };
}

// The activities' ports, read back from what wireSharedPorts() registered.
// This is the composition root, the one place that may read the registry on
// the worker's behalf.
export function wireWorkerPorts({
  prisma,
  redisClient,
}: Pick<SharedHandles, 'prisma' | 'redisClient'>): WorkerPorts {
  registerRogoTools(new RedisRogoToolsClient(redisClient));
  // audit-pipeline Phase 2 — the worker's audit channel (the activity
  // interceptor and the engine reach it through the port getter).
  registerAuditEmitter(
    new PinoAuditEmitter({ process: 'worker', deploySha: env.DEPLOY_SHA, stack: env.ROGO_STACK }),
  );
  // A headless step drives a session too (_plans/mvp-rework/01-session-resume.md): the worker
  // keeps its anchors in `hosted_sessions` and holds their leases, like the api.
  registerSessionStores(prisma);
  // A headless run's thread and its conversation row (04-join-any-session): the worker writes
  // both as the run goes.
  registerAgentSessionLog(new PrismaAgentSessionLog(prisma));
  registerConversationStore(new PrismaBaseConversationStore(prisma));
  return workerPortsFromRegistry();
}

// The session stores both processes drive sessions through (_plans/mvp-rework/01-session-resume.md,
// Decision 1): the resume anchors in `hosted_sessions` and the session leases. Registered in the
// api AND the worker — the lease fails closed, so a process without it cannot start a run, and
// without the hosted store the host would keep its anchors in memory, where the other process
// never sees them.
function registerSessionStores(prisma: PrismaClient): PrismaHostedSessionStore {
  const hostedSessionStore = new PrismaHostedSessionStore(prisma);
  const leaseStore = new PrismaSessionLeaseStore(prisma);
  registerHostedSessionStore(hostedSessionStore);
  registerSessionLeaseStore(leaseStore);
  // What a Redo clears the change request's headless anchors through (Decision 3).
  registerSessionAnchors(
    new HeadlessSessionDriver({
      anchors: () => hostedSessionStore,
      leases: () => leaseStore,
      logger: getLogger(),
    }),
  );
  return hostedSessionStore;
}

// The leftover reaper (box-disk-maintenance 5.8, 5.9): the worker's, because the worker holds the
// Docker socket and the source volume. Built here, outside `WorkerPorts` (a release-gated folder),
// from what `wireSharedPorts()` registered; `worker.ts` starts it and drains it on shutdown.
export function wireLeftoverReaper(shared: SharedHandles): LeftoverReaper {
  const temporal = new Client({
    connection: shared.temporalConnection,
    namespace: env.TEMPORAL_NAMESPACE,
  });
  const describeTimeoutMs = 10_000;
  const reader = new PrismaCrCleanupReader(shared.prisma, {
    describe: (workflowId) =>
      temporal.withDeadline(Date.now() + describeTimeoutMs, () =>
        temporal.workflow.getHandle(workflowId).describe(),
      ),
    describeTimeoutMs,
  });
  const docker = new DockerCliCrObjects();
  registerCrCleanupReader(reader);
  registerCrDockerObjects(docker);
  const settings = shared.settings.service;
  return new LeftoverReaper({
    documents: getCrDocumentRetention(),
    stack: env.ROGO_STACK,
    intervalMs: shared.boot.get(CR_REAPER_INTERVAL_MS),
    settings: async () => ({
      mode: (await settings.get(CR_REAPER_MODE)) === 'report-only' ? 'report-only' : 'delete',
      failedGraceDays: await settings.get(CR_REAPER_FAILED_GRACE_DAYS),
      reconcileForceKilled: (await settings.get(CR_REAPER_FORCE_KILLED)) === 'on',
    }),
    reader,
    docker,
    git: getGitService(),
    previewDeployer: getPreviewDeployer(),
    // Gives back a preview lease once the CR's preview is provably gone, and
    // reconciles the stale ones (_plans/rogo-preview-cap-and-build.md, 3.2–3.3).
    leases: { store: getPreviewLeaseStore() },
    verificationLeases: verificationRunLeases(shared.prisma),
    // The paths are the worktree paths this stack's own rows record.
    files: {
      exists: (p) =>
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- a CR row's worktree path
        stat(p).then(() => true, fsFallback(false, { op: 'reaper.exists', path: p })),
      readText: (p) =>
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- under a CR row's worktree path
        readFile(p, 'utf8').catch((error: unknown) => {
          noteFsFailure(error, { op: 'reaper.readText', path: p });
          return null;
        }),
    },
    now: () => new Date(),
    logger: getLogger(),
  });
}

// What the transcript copy reads and writes (one-cr-store 7.3): the CR store, the attempt's
// session rows, the harness's files on disk and each harness's declared `sessionFiles`.
function transcriptCopyDeps(): TranscriptCopyDeps {
  return {
    store: getCrStore,
    sessions: (activityRecordId) => getAgentTraceRepository().sessionsOfActivity(activityRecordId),
    files: new FsHarnessTranscripts(),
    kindOf: sessionFilesOf,
    logger: getLogger(),
  };
}

function verificationRunLeases(prisma: PrismaClient): DockerVerificationRunLease {
  return new DockerVerificationRunLease({
    stack: env.ROGO_STACK,
    // Who owns each run's claim: the CR store's verification leases (one-cr-store 7.2).
    owners: () => getCrStore().leases.verification,
    cleanupState: (lease) =>
      removeVerificationState(path.join(env.DATA_DIR, 'verification-runs'), lease),
    attemptState: (owner) =>
      verificationAttemptState(owner, {
        // The attempt through the CR store (one-cr-store 10.1), its change request's repository
        // from the change request's own row.
        record: async (id) => {
          const record = await getCrStore().attempts.get(id);
          if (record === null) return null;
          const cr = await prisma.changeRequest.findUnique({
            where: { id: record.changeRequestId },
            select: { repositoryId: true },
          });
          return cr === null
            ? null
            : {
                changeRequestId: record.changeRequestId,
                repositoryId: cr.repositoryId,
                status: record.status,
                completed: record.completedAt !== null,
              };
        },
        workflow: (crId) => getWorkflowEngine().describeRun(`cr-${crId}`),
      }),
  });
}

async function verificationKeyGaps(
  prisma: PrismaClient,
  reader: RepoEnvKeyReader,
  crId: string,
): Promise<{ missing: string[]; empty: string[] }> {
  const cr = await prisma.changeRequest.findUnique({
    where: { id: crId },
    select: {
      repository: {
        select: {
          id: true,
          name: true,
          clonePath: true,
          defaultBranch: true,
          settings: true,
        },
      },
    },
  });
  if (cr === null) return { missing: [], empty: [] };
  const row = cr.repository;
  const repo = {
    ...row,
    settings:
      row.settings !== null && typeof row.settings === 'object' && !Array.isArray(row.settings)
        ? (row.settings as Record<string, unknown>)
        : {},
  };
  const [required, actual] = await Promise.all([reader.requiredKeys(repo), reader.readEnv(repo)]);
  if (required.error !== undefined) return { missing: [], empty: [] };
  if (actual.state === 'missing') return { missing: required.keys, empty: [] };
  return actual.state === 'present'
    ? repoEnvKeyGaps(required.keys, actual)
    : { missing: [], empty: [] };
}

// Resolve a repoId to its clone root (stored `clonePath`, e.g.
// `shyfox/rogo-mvp-test/_repos/rogo-mvp-test`). Falls back to a repoId path for any
// repo created before clonePath existed (backfill normally prevents this).
function repoRootResolver(prisma: PrismaClient): (repoId: string) => Promise<string> {
  return async (repoId) => {
    const r = await prisma.repository.findUnique({
      where: { id: repoId },
      select: { clonePath: true },
    });
    return r?.clonePath ?? path.posix.join('repos', repoId);
  };
}

// One process with everything (scripts that run inside the api container).
export async function wireInfrastructurePorts(
  suggest?: typeof suggestFunctionalAreas,
): Promise<InfrastructureHandles> {
  const shared = await wireSharedPorts('api', suggest);
  const api = wireApiPorts(shared);
  return { ...shared, ...api };
}

// One creator per `(mode, harness)` pair the capabilities declare — see the
// comment at the call site. Its own function so the wiring body stays a list
// of registrations rather than a loop with a branch in it.
function registerModelCreators(
  agentFactory: AgentFactory,
  promptResolver: IPromptResolver,
  progress: ProgressMarks,
): void {
  for (const harness of declaredHarnessIds()) {
    for (const mode of harnessCapabilities(harness).modes) {
      agentFactory.registerCreator(
        `${mode}:${harness}`,
        mode === 'headless'
          ? (config) =>
              new ClaudeCodeHeadlessAgent(
                config,
                promptResolver,
                getHeadlessRunner(config.harness),
                progress,
              )
          : (config) => new HumanLoopAgent(config),
      );
    }
  }
}

// `next_to_run` over the Dispatcher's own reads, store, control and lock
// (_plans/dispatcher-keeps-work-moving.md, Phase 2), built once.
let _nextToRun: NextToRunService | undefined;
// Built on its first call, which `wireApiPorts` makes with the acting lock.
function nextToRunService(
  withActingLock?: <T>(customerId: string, act: () => Promise<T>) => Promise<T | null>,
): NextToRunService {
  if (_nextToRun !== undefined) return _nextToRun;
  if (withActingLock === undefined) throw new Error('next_to_run is not wired yet');
  _nextToRun = new NextToRunService({
    facts: (customerId, viewer: Viewer) => getDispatchService().factsAndHeld(customerId, viewer),
    store: getDispatchStore(),
    history: getActionHistory(),
    control: getDispatcherControl(),
    starter: getWorkItemChangeRequests(),
    withActingLock,
    customerOf: (changeRequestId, viewer: Viewer) =>
      getDispatchService().customerOf(changeRequestId, viewer),
    maxRedos: async (crId) =>
      frozenValue(await getFrozenSettings().read(crId), DISPATCH_MAX_REDOS_PER_CHANGE_REQUEST),
    limits: async () => ({
      triesPerSpell: await getSettings().get(NEXT_TO_RUN_TRIES_PER_SPELL),
      readDedupeMs: await getSettings().get(NEXT_TO_RUN_READ_DEDUPE_MS),
      historyRead: await getSettings().get(NEXT_TO_RUN_HISTORY_READ),
    }),
    now: () => new Date(),
    log: {
      info: (message, fields) => {
        getLogger().info(fields, message);
      },
      error: (message, fields) => {
        getLogger().error(fields, message);
      },
    },
  });
  return _nextToRun;
}

// `unblock_cr` (_plans/dispatcher-keeps-work-moving.md, Phase 3), its config read from the
// settings at each call: which safe rows act alone (`dispatcher.unblockActs`), the interrupt
// bound and the retry allowance, frozen per change request.
async function unblockService(): Promise<UnblockService> {
  const rows = new Set(await getSettings().get(DISPATCH_UNBLOCK_ACTS));
  const history = getActionHistory();
  return new UnblockService({
    facts: new CoreUnblockFacts(portUnblockFactsDeps(history, providersDegraded)),
    history,
    acts: unblockActs,
    resumer: getParkResumer(),
    parks: getParkFacts(),
    redos: getRedoRequests(),
    decisionLog: getDecisionLog(),
    logger: getLogger(),
    config: {
      ...DEFAULT_UNBLOCK_CONFIG,
      graceMs: await getSettings().get(UNBLOCK_GRACE_MS),
      maxActsPerSpell: await getSettings().get(UNBLOCK_MAX_ACTS_PER_SPELL),
      backoffMs: await getSettings().get(UNBLOCK_BACKOFF_MS),
      maxWaitRetries: await getSettings().get(UNBLOCK_MAX_WAIT_RETRIES),
      readTimeoutMs: await getSettings().get(UNBLOCK_READ_TIMEOUT_MS),
      rows: {
        interrupted: rows.has('interrupted'),
        transient: rows.has('transient'),
        provider_down: rows.has('provider_down'),
      },
      retryAllowance: async (crId) =>
        frozenValue(await getFrozenSettings().read(crId), WORKFLOW_AUTO_RETRY_CAP),
      maxInterruptResumes: async (crId) =>
        frozenValue(await getFrozenSettings().read(crId), DISPATCH_MAX_INTERRUPT_RESUMES),
    },
  });
}

// A model provider the status reports failing, in words; null when none is.
async function providersDegraded(): Promise<string | null> {
  const check = listReadinessChecks().find((c) => c.id === 'providers');
  if (check === undefined) return null;
  const outcome = await check.run().catch((error: unknown) => {
    getLogger().warn({ err: error }, 'unblock.providers_unread');
    return null;
  });
  return outcome === null || outcome.passed ? null : (outcome.detail ?? 'a model provider fails');
}

// The agent `claim_verifier` resolves to at the change request's or repository's scope, else the
// global row; null when none.
export function claimVerifierAgent(scope: {
  repositoryId?: string;
  changeRequestId?: string;
}): Promise<AgentRow | null> {
  return assignedAgent(CLAIM_VERIFIER_ACTIVITY, scope);
}

async function assignedAgent(
  activityType: string,
  scope: { repositoryId?: string; changeRequestId?: string },
): Promise<AgentRow | null> {
  const cr =
    scope.repositoryId === undefined && scope.changeRequestId !== undefined
      ? await getChangeRequestService().findById(scope.changeRequestId)
      : null;
  const repositoryId = scope.repositoryId ?? cr?.repositoryId;
  if (repositoryId !== undefined) {
    const resolved = await getEffectiveAgentResolver().resolve({
      activityType,
      repositoryId,
      ...(scope.changeRequestId !== undefined && { changeRequestId: scope.changeRequestId }),
    });
    const agentId = resolved?.assignment.agentId ?? null;
    return agentId === null ? null : await getAgentService().findById(agentId);
  }
  const agentId = await globalAgentFor(activityType);
  return agentId === null ? null : await getAgentService().findById(agentId);
}

// The agent the global `ask` assignment names (the Activities page); null when none.
async function askAgent(): Promise<AgentRow | null> {
  const rows = await getActivityAssignmentService().listByScopeRefs([
    { scopeLevel: 'global', scopeId: null },
  ]);
  const row = rows.find((r) => r.activityType === ASK_ACTIVITY);
  return row?.agentId == null ? null : await getAgentService().findById(row.agentId);
}

// Whether `dir` is a directory on this stack; anything unreadable is not.
async function isDirectory(dir: string): Promise<boolean> {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- composed from SOURCE_ROOT and the repository's root
    const found = await stat(dir);
    return found.isDirectory();
  } catch {
    // silent-catch-ok: a path that cannot be read is not a directory to mount
    return false;
  }
}

// Product composition seam; its adapters land before the services use them.
function wireProduct(
  prisma: PrismaClient,
  settings: SettingsHandles,
  publishedAreaRefresh: PublishedCodeMapRefreshEvents,
  suggest: typeof suggestFunctionalAreas,
): void {
  registerOrgWrites(new PrismaOrgWrites(prisma));
  registerOrgSetup(new PrismaOrgSetup(prisma));
  registerPersonPreferences(new PrismaPersonPreferences(prisma));
  registerSiteSettingsStore(new PrismaSiteSettingsStore(prisma));
  const areas = new PrismaAreaStore(prisma);
  registerAreaStore(areas);
  registerFeatureStore(new PrismaFeatureStore(prisma));
  const ideas = new PrismaIdeaStore(prisma);
  const descriptions = new PrismaDescriptionStore(prisma);
  const notes = new PrismaNoteStore(prisma);
  const receipts = new PrismaProductReceipts(prisma);
  registerIdeaStore(ideas);
  const links = new PrismaFeatureLinkStore(prisma);
  registerFeatureLinkStore(links);
  registerDescriptionStore(descriptions);
  registerNoteStore(notes);
  registerProductReceipts(receipts);
  registerAttachmentOps(new PrismaAttachmentOps(prisma));
  const owners = new AttachmentOwnerRegistry()
    .register('work_item', async (id) => {
      const item = await prisma.workItem.findUnique({
        where: { id },
        select: { customerId: true },
      });
      return item?.customerId ?? null;
    })
    .register('ask_conversation', askAttachmentCustomer)
    .register('target_chat', async (id) => {
      const chat = await getConversationStore().get(id);
      return chat?.customerId ?? null;
    })
    .register('product', async (id) => {
      const product = await prisma.product.findUnique({
        where: { id },
        select: { customerId: true },
      });
      return product?.customerId ?? null;
    })
    .register('project', async (id) => {
      const project = await prisma.project.findUnique({
        where: { id },
        select: { product: { select: { customerId: true } } },
      });
      return project?.product.customerId ?? null;
    })
    .register('area', (id) => areas.customerOf(id))

    .register('idea', (id) => ideas.customerOf(id))
    .register('description_revision', async (id) => {
      const revision = await prisma.productDescriptionRevision.findUnique({
        where: { id },
        select: { customerId: true },
      });
      return revision?.customerId ?? null;
    })
    .register('work_item_proposal', (id) => getWorkItemProposals().customerOf(id))
    .register('change_request', async (id) => {
      const place = await getSubjectCustomers().placeOf('changeRequestId', id);
      return place?.customerId ?? null;
    })
    .register('plan_check', async (id) => {
      const check = await getPlanCheckStore().ownerOf(id);
      return check?.customerId ?? null;
    });
  registerAttachmentOwners(owners);
  const subjects = new SubjectService(subjectKinds({ org: getOrgDirectory(), ideas, areas }));
  registerSubjectService(subjects);
  const synchronization = new AreaSynchronizationService({
    areas,
    ideas,
    mappings: new PrismaAreaMappings(prisma),
    operations: new PrismaAreaSynchronizationStore(prisma),
    org: getOrgDirectory(),
    functionalAreas: new RepositoryFunctionalAreasService(getFunctionalAreaStore),
    publisher: new GitFunctionalAreaPublication({
      git: getGitService(),
      repositories: getRepositoryService(),
      maps: getFunctionalAreaStore(),
    }),
    overrides: settings.overrides,
    logger: getLogger(),
  });
  registerAreaSynchronizationService(synchronization);
  publishedAreaRefresh.subscribe((repositoryId) => {
    synchronization.enqueue(repositoryId);
  });
  settings.service.registerWriter(PRODUCT_AREA_SYNC_DEPTH.key, synchronization.settingWriter());
  registerAreaService(
    new AreaService({
      store: areas,
      synchronization,
      receipts,
      subjects,
      links,
      workItems: getWorkItemReader(),
    }),
  );

  registerProductReadService(
    new ProductReadService({
      synchronization,
      areas,
      subjects,
      org: getOrgDirectory(),
      ideas,
      links,
      descriptions,
      notes,
      attachments: getAttachments(),
      workItems: getWorkItemReader(),
      inFlight: getInFlightItems,
      logger: getLogger(),
    }),
  );

  registerSiteFunctionalAreas(
    new SiteFunctionalAreas({
      org: getOrgDirectory(),
      areas: getRepositoryFunctionalAreas,
      warn: (message, fields) => {
        getLogger().warn(fields, message);
      },
    }),
  );
  const workPolicy = new PrismaProductWorkPolicy(prisma);
  const requestHolds = new PrismaRequestHolds(prisma);
  registerSiteRequests(
    new SiteRequests({
      requests: getRequestReads,
      progress: getRequestProgress,
      waits: new WorkItemWaitsService(getDispatchStore),
      authors: getRecordedAuthors,
      org: getOrgDirectory(),
      areas,
      synchronization,
      links,
      ideas,
      descriptions,
      notes,
      attachments: getAttachments(),
      asking: (customerId, ids) => getSiteQuestions().asking(customerId, ids),
      owner: { holds: requestHolds, policy: workPolicy },
      warn: (message, fields) => {
        getLogger().warn(fields, message);
      },
    }),
  );
  const requestWork = new ComposedRequestWork();
  const setterAccess = new SetterAccess({ callers: getSiteCallers, org: getOrgDirectory });
  registerOwnerHolds(new ProductOwnerHolds(links, requestHolds));
  const requestControls = new RequestControls({
    links,
    reader: getWorkItemReader,
    intake: getIntakeActions,
    changes: requestWork,
    holds: requestHolds,
    authors: getRecordedAuthors,
    receipts,
    withdraw: (input, viewer: Viewer) => getProductWorkForSite().withdraw(input, viewer),
  });
  registerRequestControls(requestControls);
  registerWorkByPolicy(
    new WorkByPolicy({
      policy: workPolicy,
      access: setterAccess,
      requests: requestControls,
      links,
      intake: getIntakeActions,
      changes: requestWork,
      ownerOfChange: async (changeRequestId, viewer: Viewer) => {
        const owners = await getWorkItemChangeRequests().workItemsOf([changeRequestId], viewer);
        const owner = owners.get(changeRequestId);
        return owner === undefined ? null : { customerId: owner.customerId, workItemId: owner.id };
      },
      proposals: getWorkItemProposals,
      acceptProposal: (by, customerId, proposalId, projectIds, viewer: Viewer) =>
        getSiteWorkProposals().acceptAs(by, customerId, proposalId, projectIds, viewer),
      org: getOrgDirectory,
      receipts,
      log: getLogger(),
    }),
  );
  registerSiteWorkPolicies(
    new SiteWorkPolicies({ policy: workPolicy, access: setterAccess, receipts }),
  );
  registerSiteWorkProposals(
    new SiteWorkProposals({
      proposals: getWorkItemProposals,
      tickets: getTicketProposalFacts,
      org: getOrgDirectory,
      receipts,
      events: getPlaceEvents,
    }),
  );
  registerSiteStatus(new SiteStatus({ requests: getSiteRequests, status: getWorkStatus }));
  registerWorkActivity(
    new WorkActivity({
      org: getOrgDirectory(),
      moves: getBaseMoves,
      requests: (place, personId, changeRequestIds, since, viewer) =>
        getSiteRequests().landedBy(place, personId, changeRequestIds, since, viewer),
    }),
  );
  registerSiteQuestions(
    new SiteQuestions({
      receipts,
      requests: getSiteRequestsForWrites,
      intake: getIntakeActions,
      forwarded: getForwardedQuestionsForSite,
    }),
  );
  registerSiteIntakeReview(
    new SiteIntakeReview({
      requests: getSiteRequestsForWrites,
      intake: getIntakeActions,
      areas: getSiteFunctionalAreas,
    }),
  );
  registerSimilarRequestJudge(new AskSimilarRequestJudge());
  registerSiteSimilar(
    new SiteSimilar({ requests: getSiteRequests, judge: getSimilarRequestJudge }),
  );
  registerRequestSignals(
    new RequestPlaceEvents({
      requestId: async (customerId, id) => {
        const link = await links.getAreas(customerId, id);
        return link?.requestId ?? id;
      },
      store: getWorkItemStore,
      events: getPlaceEvents,
      workItemOfIntake: async (intakeId) => {
        const intake = await getIntakeStoreForPlaceEvents().get(intakeId);
        return intake?.workItemId ?? null;
      },
      warn: (message, fields) => {
        getLogger().warn(fields, message);
      },
    }),
  );
  registerSiteEvents(new SiteEvents({ feed: getPlaceEventFeed, org: getOrgDirectory }));
  registerSiteWrites(
    new SiteWrites({
      links,
      suggest,
      receipts,
      org: getOrgDirectory,
      requests: getSiteRequestsForWrites,
      work: getProductWorkForSite,
      captureIdea: captureSiteIdea,
      captureNote: captureSiteNote,
      removeNote: removeSiteNote,
      requestWrites: getRequestWritesForSite,
      areas: getAreaServiceForSite,
      siteAreas: (place) => getProductReadsForSite().siteAreas(place),
      attachments: getAttachmentsForSite,
      subjectFiles: getSubjectFilesForSite,
      authors: getRecordedAuthorsForSite,
    }),
  );

  const productWork = new ProductWorkService({
    edits: getWorkItemEdits,
    cancellation: new RequestCancellationService({
      ended: (ids, viewer: Viewer) =>
        getChangeRequestGateway()
          .summaries([...ids], viewer)
          .then(
            (rows) =>
              rows.length === ids.length &&
              rows.every((row) => row.status === 'cancelled' || row.status === 'failed'),
          ),
    }),
    orders: getWorkItemOrders,
    org: getOrgDirectory(),
    areas,
    links,
    receipts,
    creator: getWorkItemCreator,
    reader: getWorkItemReader(),
    attachments: getAttachments(),
    access: getAttachmentAccess,
    intake: getIntakeActions,
    logger: getLogger(),
  });
  registerProductWorkService(productWork);
  registerIdeaService(new IdeaService({ store: ideas, subjects, receipts, synchronization }));
  const descriptionService = new DescriptionService({
    store: descriptions,
    subjects,
    receipts,
    attachments: getAttachments(),
  });
  registerDescriptionService(descriptionService);
  // Plans in Rogo's work units (_plans/plans-in-rogo-work-units.md, Phases 3–5): the fit judge
  // (Ask, under `plan_fit_judge`), the checks kept by digest, the filings, and the service behind
  // the plan tools.
  registerPlanFitJudge(new AskPlanFitJudge(env.PROMPT_ROOT));
  const planChecks = new PrismaPlanCheckStore(prisma);
  registerPlanCheckStore(planChecks);
  const planFilings = new PrismaPlanFilingStore(prisma);
  registerPlanFilingStore(planFilings);
  const planContext = new PlanContextReader({
    org: getOrgDirectory(),
    areas,
    descriptions,
    functionalAreas: getRepositoryFunctionalAreas,
    synchronization,
    reads: getProductReadService(),
  });
  const planFiles = new PlanFiles({ attachments: getAttachments, access: getAttachmentAccess });
  registerPlanFilingService(
    new PlanFilingService({
      files: planFiles,
      edits: getWorkItemEdits,
      context: planContext,
      checks: planChecks,
      filings: planFilings,
      judge: getPlanFitJudge,
      workItems: getWorkItemReader(),
      filer: new PlanFiler({
        files: planFiles,
        context: planContext,
        checks: planChecks,
        filings: planFilings,
        areas: getAreaService,
        descriptions: () => descriptionService,
        work: () => productWork,
        orders: getWorkItemOrders,
        workItems: getWorkItemReader(),
        audit: emitAudit,
      }),
    }),
  );
  registerNoteService(new NoteService({ store: notes, subjects, receipts }));
  registerSubjectAttachmentService(
    new SubjectAttachmentService({
      subjects,
      ops: getAttachmentOps(),
      receipts,
      attachments: getAttachments(),
      workItems: getWorkItemFiles,
      logger: getLogger(),
    }),
  );
}
