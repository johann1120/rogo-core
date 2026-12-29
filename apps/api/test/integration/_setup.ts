import { SiteConversationAnnouncer } from '../../src/agent-execution/core/assist/site-conversation-events.js';
import {
  registerSiteConversations,
  resetSiteConversations,
  siteConversationsFromPorts,
} from '../../src/agent-execution/core/assist/site-conversations.js';
import { conversationSubjectResolvers } from '../../src/agent-execution/core/conversations/subject-customers.js';
import { FakeConversationImageFiles } from '../../src/agent-execution/core/ports/__fakes__/FakeConversationImageFiles.js';
import { FakeDocumentRenderer } from '../../src/agent-execution/core/ports/__fakes__/FakeDocumentRenderer.js';
import { FakeSiteMessageLedger } from '../../src/agent-execution/core/ports/__fakes__/FakeSiteMessageLedger.js';
import {
  registerConversationImageFiles,
  resetConversationImageFiles,
} from '../../src/agent-execution/core/ports/ConversationImageFiles.port.js';
import {
  registerDocumentRenderer,
  resetDocumentRenderer,
} from '../../src/agent-execution/core/ports/DocumentRenderer.port.js';
import {
  registerSessionAnchors,
  resetSessionAnchors,
} from '../../src/agent-execution/core/ports/SessionAnchors.port.js';
import { getSessionLeaseStore } from '../../src/agent-execution/core/ports/SessionLease.port.js';
import {
  registerSiteMessageLedger,
  resetSiteMessageLedger,
} from '../../src/agent-execution/core/ports/SiteMessageLedger.port.js';
import { HeadlessSessionDriver } from '../../src/agent-execution/infrastructure/agents/sessions/HeadlessSessionDriver.js';
import { InMemoryHostedSessionStore } from '../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import { getIntakeStore as getIntakeStoreForPlaceEvents } from '../../src/change-requests/core/cr-intake/ports/IntakeStore.port.js';
import { releaseAnnouncer } from '../../src/change-requests/core/customer-releases/announce.js';
import {
  CustomerReleases,
  registerCustomerReleases,
  resetCustomerReleases,
} from '../../src/change-requests/core/customer-releases/CustomerReleases.js';
import { PipelineChangeMerges } from '../../src/change-requests/core/customer-releases/pipeline-change-merges.js';
import {
  GITHUB_RELEASE_SOURCE,
  OPERATOR_RELEASE_SOURCE,
} from '../../src/change-requests/core/customer-releases/sources.js';
import { FakePipelineFacts } from '../../src/change-requests/core/pipeline/in-flight/__fakes__/FakePipelineFacts.js';
import { PipelineFinishedActivities } from '../../src/change-requests/core/pipeline/in-flight/finished-activities.js';
import { FakeCustomerReleaseStore } from '../../src/change-requests/core/ports/__fakes__/FakeCustomerReleaseStore.js';
import { resetAskWorkspace } from '../../src/change-requests/core/ports/AskWorkspace.port.js';
import { resetCompletionWorkspaceFactory } from '../../src/change-requests/core/ports/CompletionWorkspaceFactory.port.js';
import {
  getCrStore,
  registerCrStore,
  resetCrStore,
} from '../../src/change-requests/core/ports/CrStore.port.js';
import {
  getCustomerReleaseAnswers,
  registerCustomerReleaseAnswers,
  resetCustomerReleaseAnswers,
} from '../../src/change-requests/core/ports/CustomerReleaseAnswers.port.js';
import {
  getCustomerReleaseStore,
  registerCustomerReleaseStore,
  resetCustomerReleaseStore,
} from '../../src/change-requests/core/ports/CustomerReleaseStore.port.js';
import { registerFeatureExperiments } from '../../src/change-requests/core/ports/FeatureExperiments.port.js';
import {
  getFinishedActivities,
  registerFinishedActivities,
  resetFinishedActivities,
} from '../../src/change-requests/core/ports/FinishedActivities.port.js';
import {
  registerRunInterventions,
  resetRunInterventions,
} from '../../src/change-requests/core/ports/RunInterventions.port.js';
import { registerWorkspace } from '../../src/change-requests/core/ports/Workspace.port.js';
import { CrStorePreviewLeases } from '../../src/change-requests/core/preview-leases/cr-store-preview-leases.js';
import { IntakeExperiments } from '../../src/change-requests/core/scope/feature-experiments.js';
import { CrStoreControlInputs } from '../../src/change-requests/core/state/cr-store-control-inputs.js';
import { CrStoreEvidence } from '../../src/change-requests/core/state/cr-store-evidence.js';
import { ServiceInFlightItems } from '../../src/dispatch/core/in-flight/ServiceInFlightItems.js';
import {
  registerInFlightItems,
  resetInFlightItems,
} from '../../src/dispatch/core/ports/InFlightItems.port.js';
import {
  registerRequestProgress,
  resetRequestProgress,
} from '../../src/dispatch/core/ports/RequestProgress.port.js';
import { ProductProgress } from '../../src/dispatch/core/product-progress/ProductProgress.js';
import { repositoryQuestionTools } from '../../src/models/features/repository-questions/tools.js';
import { SiteGrants } from '../../src/organization/core/grants/SiteGrants.js';
import { StoredGrants } from '../../src/organization/core/grants/StoredGrants.js';
import {
  NoAuthorPeople,
  StoredAuthorPeople,
} from '../../src/organization/core/identity/author-people.js';
import { SiteCallerResolver } from '../../src/organization/core/identity/site-caller.js';
import {
  registerSitePeople,
  resetSitePeople,
  SitePeople,
} from '../../src/organization/core/identity/site-people.js';
import { FakeAccessAllowList } from '../../src/organization/core/ports/__fakes__/FakeAccessAllowList.js';
import { FakeAccessTokens } from '../../src/organization/core/ports/__fakes__/FakeAccessTokens.js';
import { FakeSiteStore } from '../../src/organization/core/ports/__fakes__/FakeSiteStore.js';
import { InMemoryOrgSetup } from '../../src/organization/core/ports/__fakes__/InMemoryOrgSetup.js';
import { InMemoryOrgWrites } from '../../src/organization/core/ports/__fakes__/InMemoryOrgWrites.js';
import {
  registerOrgSetup,
  resetOrgSetup,
} from '../../src/organization/core/ports/OrgSetup.port.js';
import {
  registerOrgWrites,
  resetOrgWrites,
} from '../../src/organization/core/ports/OrgWrites.port.js';
import {
  type PeopleStore,
  registerPeopleStore,
  resetPeopleStore,
} from '../../src/organization/core/ports/PeopleStore.port.js';
import {
  registerSiteCallers,
  resetSiteCallers,
} from '../../src/organization/core/ports/SiteCallers.port.js';
import {
  registerSiteStore,
  resetSiteStore,
} from '../../src/organization/core/ports/SiteStore.port.js';
import { FakeSiteSettingsStore } from '../../src/platform/core/ports/__fakes__/FakeSiteSettingsStore.js';
import { InMemoryPersonPreferences } from '../../src/platform/core/ports/__fakes__/InMemoryPersonPreferences.js';
import {
  registerPersonPreferences,
  resetPersonPreferences,
} from '../../src/platform/core/ports/PersonPreferences.port.js';
import {
  registerSiteSettingsStore,
  resetSiteSettingsStore,
} from '../../src/platform/core/ports/SiteSettingsStore.port.js';
import { productAskStarts } from '../../src/product/core/assist-starts/subjects.js';
import { getFeatureLinkStore } from '../../src/product/core/ports/FeatureLinkStore.port.js';
import { productCode } from '../../src/product/core/site/code-guide.js';
import { productSubjectResolvers } from '../../src/product/core/subject-customers.js';
import { fileProposedWork } from '../../src/product/core/work/file-proposed-work.js';
import {
  registerProductActExecutors,
  registerProductToolset,
} from '../../src/product/features/agent-interface/tools.js';
import { PlaceEventHub } from '../../src/shared/core/place-events/PlaceEventHub.js';
import { FakeWorkspace } from '../../src/shared/core/ports/__fakes__/FakeWorkspace.js';
import {
  getPlaceEvents,
  registerPlaceEvents,
  resetPlaceEvents,
} from '../../src/shared/core/ports/PlaceEvents.port.js';
import { workFactsOf } from '../../src/work-tracking/core/agent-interface/facts.js';
import { namesOf } from '../../src/work-tracking/core/agent-interface/reads.js';
import { GuardedWorkItemCompletion } from '../../src/work-tracking/core/agent-interface/work-item-completion.js';
import { FactsWorkStatus } from '../../src/work-tracking/core/agent-interface/work-status.js';
import { AttachmentAccessService } from '../../src/work-tracking/core/attachments/attachment-access.js';
import { attachmentSubjectResolvers } from '../../src/work-tracking/core/attachments/subject-customers.js';
import {
  getAuthorPeople,
  registerAuthorPeople,
  resetAuthorPeople,
} from '../../src/work-tracking/core/ports/AuthorPeople.port.js';
import {
  registerForwardedQuestions,
  resetForwardedQuestions,
} from '../../src/work-tracking/core/ports/ForwardedQuestions.port.js';
import {
  getRecordedAuthors,
  registerRecordedAuthors,
  resetRecordedAuthors,
} from '../../src/work-tracking/core/ports/RecordedAuthors.port.js';
import {
  registerRequestReads,
  resetRequestReads,
} from '../../src/work-tracking/core/ports/RequestReads.port.js';
import {
  getRequestSignals,
  registerRequestSignals,
  resetRequestSignals,
} from '../../src/work-tracking/core/ports/RequestSignals.port.js';
import {
  registerRequestWrites,
  resetRequestWrites,
} from '../../src/work-tracking/core/ports/RequestWrites.port.js';
import {
  registerWorkItemCompletion,
  resetWorkItemCompletion,
} from '../../src/work-tracking/core/ports/WorkItemCompletion.port.js';
import {
  registerWorkItemEdits,
  resetWorkItemEdits,
} from '../../src/work-tracking/core/ports/WorkItemEdits.port.js';
import {
  registerWorkStatus,
  resetWorkStatus,
} from '../../src/work-tracking/core/ports/WorkStatus.port.js';
import { RecordedAuthorResolver } from '../../src/work-tracking/core/work-items/authors.js';
import { WorkItemForwardedQuestions } from '../../src/work-tracking/core/work-items/forwarded-questions.js';
import { putWorkItemOrder as putRequestAfter } from '../../src/work-tracking/core/work-items/order-service.js';
import { FakeForwardedQuestionStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeForwardedQuestionStore.js';
import { FakeWorkItemNoteStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemNoteStore.js';
import {
  getForwardedQuestionStore,
  registerForwardedQuestionStore,
  resetForwardedQuestionStore,
} from '../../src/work-tracking/core/work-items/ports/ForwardedQuestionStore.port.js';
import {
  getWorkItemNoteStore,
  registerWorkItemNoteStore,
  resetWorkItemNoteStore,
} from '../../src/work-tracking/core/work-items/ports/WorkItemNoteStore.port.js';
import { RequestPlaceEvents } from '../../src/work-tracking/core/work-items/request-place-events.js';
import { WorkItemRequestReads } from '../../src/work-tracking/core/work-items/request-reads.js';
import { WorkItemRequestWrites } from '../../src/work-tracking/core/work-items/request-writes.js';
import { signalWorkItem as signalRequest } from '../../src/work-tracking/core/work-items/signal.js';
import { WorkItemEditsService } from '../../src/work-tracking/core/work-items/work-item-edits.js';
import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
import { resetTestProduct, testProduct } from '../_helpers/product.js';
import { TestRunInterventions } from '../_helpers/store-interventions.js';
import {
  TestBaseConflicts,
  TestFunctionalAreaList,
  TestRedoRequests,
  TestStepComments,
} from '../_helpers/store-records.js';
import { resetTestTicketBoards, testTicketBoards } from '../_helpers/ticket-boards.js';
// Integration test harness — boots the real Express app with every port
// registered to its in-memory fake. No Postgres, no Redis, no Docker.

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ATTACHMENT_MAX_PER_OWNER } from '@rogo/api-schemas';
import type { RequestHandler } from 'express';
import pino from 'pino';
import { stampSessionEvent } from '../../src/agent-execution/core/agent-sessions/session-event-envelope.js';
import { resolveAgentForCustomer } from '../../src/agent-execution/core/assignments/resolve-effective-for-scope.js';
import {
  AskService,
  registerAskService,
  resetAskService,
} from '../../src/agent-execution/core/assist/AskService.js';
import { ASSIST_ACTIVITY } from '../../src/agent-execution/core/assist/feature.js';
import { askableCustomers, plainAskStart } from '../../src/agent-execution/core/assist/plain.js';
import { buildAssistPurpose } from '../../src/agent-execution/core/assist/purpose.js';
import {
  registerSiteAskReads,
  resetSiteAskReads,
} from '../../src/agent-execution/core/assist/site-ask-reads.js';
import {
  filesOf,
  registerSiteFiles,
  resetSiteFiles,
  siteFilesFromPorts,
} from '../../src/agent-execution/core/assist/site-files.js';
import { sitePrimerFromPorts } from '../../src/agent-execution/core/assist/site-primer.js';
import { AskStarts } from '../../src/agent-execution/core/assist/starts.js';
import { ConversationAccessService } from '../../src/agent-execution/core/conversations/access.js';
import { ConversationApprovalCardsService } from '../../src/agent-execution/core/conversations/approval-cards.js';
import { ConversationService } from '../../src/agent-execution/core/conversations/ConversationService.js';
import { InMemoryConversationCallers } from '../../src/agent-execution/core/conversations/callers.js';
import { catalogReadsFor } from '../../src/agent-execution/core/conversations/catalog-reads.js';
import { crStepPurpose } from '../../src/agent-execution/core/conversations/purposes/cr-step.js';
import { plainPurpose } from '../../src/agent-execution/core/conversations/purposes/plain.js';
import { InMemorySessionLeaseStore } from '../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import {
  registerActivityAssignmentService,
  resetActivityAssignmentService,
} from '../../src/agent-execution/core/ports/ActivityAssignmentService.port.js';
import {
  registerAgentFactory,
  resetAgentFactory,
} from '../../src/agent-execution/core/ports/AgentFactory.port.js';
import {
  getAgentService,
  registerAgentService,
  resetAgentService,
} from '../../src/agent-execution/core/ports/AgentService.port.js';
import {
  getAgentSessionLog,
  registerAgentSessionLog,
  resetAgentSessionLog,
} from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import {
  registerAgentSessionService,
  resetAgentSessionService,
} from '../../src/agent-execution/core/ports/AgentSessionService.port.js';
import {
  registerAgentTraceRepository,
  resetAgentTraceRepository,
} from '../../src/agent-execution/core/ports/AgentTraceRepository.port.js';
import {
  getConversationAccess,
  registerConversationAccess,
  resetConversationAccess,
} from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import {
  registerConversationApprovalCards,
  resetConversationApprovalCards,
} from '../../src/agent-execution/core/ports/ConversationApprovalCards.port.js';
import {
  registerConversationCallers,
  resetConversationCallers,
} from '../../src/agent-execution/core/ports/ConversationCallers.port.js';
import {
  registerConversationPurpose,
  resetConversationPurposes,
} from '../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import {
  findConversationRoom,
  resetConversationRoom,
} from '../../src/agent-execution/core/ports/ConversationRoom.port.js';
import {
  findConversationStore,
  getConversationStore,
  registerConversationStore,
  resetConversationStore,
} from '../../src/agent-execution/core/ports/ConversationStore.port.js';
import {
  getConversations,
  registerConversations,
  resetConversations,
} from '../../src/agent-execution/core/ports/Conversations.port.js';
import { resetConversationToolsets } from '../../src/agent-execution/core/ports/ConversationToolsets.port.js';
import { resetConversationWorkspaces } from '../../src/agent-execution/core/ports/ConversationWorkspaces.port.js';
import {
  registerDevUnixAccountService,
  resetDevUnixAccountService,
} from '../../src/agent-execution/core/ports/DevUnixAccountService.port.js';
import {
  registerEffectiveAgentResolver,
  resetEffectiveAgentResolver,
} from '../../src/agent-execution/core/ports/EffectiveAgentResolver.port.js';
import {
  registerInteractiveTicketService,
  resetInteractiveTicketService,
} from '../../src/agent-execution/core/ports/InteractiveTicketService.port.js';
import {
  resetSessionHost,
  type SessionHost,
} from '../../src/agent-execution/core/ports/SessionHost.port.js';
import { registerSessionJoinRule } from '../../src/agent-execution/core/ports/SessionJoinRule.port.js';
import {
  registerSessionLeaseStore,
  resetSessionLeaseStore,
} from '../../src/agent-execution/core/ports/SessionLease.port.js';
import {
  registerSessionTracker,
  resetSessionTracker,
} from '../../src/agent-execution/core/ports/SessionTracker.port.js';
import {
  registerUserSessionLauncher,
  resetUserSessionLaunchers,
} from '../../src/agent-execution/core/ports/UserSessionLauncher.port.js';
import { ClaudeUserSessionLauncher } from '../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeUserSessionLauncher.js';
import { registerActivityContracts } from '../../src/change-requests/core/activities/index.js';
import { nullRequestIntakePayload } from '../../src/change-requests/core/activities/request-intake/null-payload.js';
import { FakeCrAttemptReader } from '../../src/change-requests/core/agent-interface/__fakes__/FakeCrAttemptReader.js';
import { FakeCrLogSource } from '../../src/change-requests/core/agent-interface/__fakes__/FakeCrLogSource.js';
import { inMemoryCrRecovery } from '../../src/change-requests/core/agent-interface/__fakes__/in-memory-cr-recovery.js';
import {
  registerCrAttemptReader,
  resetCrAttemptReader,
} from '../../src/change-requests/core/agent-interface/CrAttemptReader.port.js';
import {
  registerCrLogSource,
  resetCrLogSource,
} from '../../src/change-requests/core/agent-interface/CrLogSource.port.js';
import { crAskStart } from '../../src/change-requests/core/assist-starts/cr.js';
import { intakeAskStart } from '../../src/change-requests/core/assist-starts/intake.js';
import { intakeAskFacts } from '../../src/change-requests/core/cr-intake/ask-facts.js';
import { ServiceIntakeActions } from '../../src/change-requests/core/cr-intake/intake-actions.js';
import { IntakesInFlightService } from '../../src/change-requests/core/cr-intake/intakes-in-flight.js';
import {
  intakeKindOf,
  intakeSubjectResolvers,
} from '../../src/change-requests/core/cr-intake/subject-customers.js';
import { FakeDecisionLog } from '../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionLog.js';
import { FakeParkFacts } from '../../src/change-requests/core/decide/ports/__fakes__/FakeParkFacts.js';
import {
  registerDecisionLog,
  resetDecisionLog,
} from '../../src/change-requests/core/decide/ports/DecisionLog.port.js';
import {
  registerDecisionModel,
  resetDecisionModel,
} from '../../src/change-requests/core/decide/ports/DecisionModel.port.js';
import {
  registerParkFacts,
  resetParkFacts,
} from '../../src/change-requests/core/decide/ports/ParkFacts.port.js';
import { registerBuiltInCrParts } from '../../src/change-requests/core/deliverables/cr-part-readers.js';
import { CrDocumentRetention } from '../../src/change-requests/core/deliverables/retention.js';
import { stopSettingOf } from '../../src/change-requests/core/domain/stop-point.js';
import { resetPersonAskService } from '../../src/change-requests/core/human-loop/asks/PersonAskService.js';
import {
  MERGE_CONFLICT_TARGET,
  mergeConflictChatSubjects,
  mergeConflictChatTools,
  mergeConflictRepositoriesOf,
} from '../../src/change-requests/core/pipeline/base-conflict/index.js';
import { CodeWorkflowDefinitionService } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { CoreChangeRequestGateway } from '../../src/change-requests/core/pipeline/change-request-gateway.js';
import { CrStorePhases } from '../../src/change-requests/core/pipeline/cr-store-phases.js';
import { inMemoryPipelineView } from '../../src/change-requests/core/pipeline/in-flight/__fakes__/in-memory-pipeline-view.js';
import { FakeRestartCloser } from '../../src/change-requests/core/ports/__fakes__/FakeRestartCloser.js';
import {
  registerActivityCatalog,
  resetActivityCatalog,
} from '../../src/change-requests/core/ports/ActivityCatalog.port.js';
import {
  registerActivityExecutor,
  resetActivityExecutor,
} from '../../src/change-requests/core/ports/ActivityExecutor.port.js';
import {
  registerActivityHeartbeat,
  resetActivityHeartbeat,
} from '../../src/change-requests/core/ports/ActivityHeartbeat.port.js';
import {
  getActivityRecordRepository,
  registerActivityRecordRepository,
  resetActivityRecordRepository,
} from '../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import { registerAnswerReads } from '../../src/change-requests/core/ports/AnswerReads.port.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../src/change-requests/core/ports/ArtifactPersister.port.js';
import { resetAskJudge } from '../../src/change-requests/core/ports/AskJudge.port.js';
import {
  registerAssurancePinResolver,
  resetAssurancePinResolver,
} from '../../src/change-requests/core/ports/AssurancePinResolver.port.js';
import {
  registerBaseConflicts,
  resetBaseConflicts,
} from '../../src/change-requests/core/ports/BaseConflicts.port.js';
import {
  registerBaseMoves,
  resetBaseMoves,
} from '../../src/change-requests/core/ports/BaseMoves.port.js';
import {
  type ChangeRequestGateway,
  registerChangeRequestGateway,
  resetChangeRequestGateway,
} from '../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import {
  getChangeRequestService,
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { resetChatHolds } from '../../src/change-requests/core/ports/ChatHolds.port.js';
import {
  registerContextGatherer,
  resetContextGatherer,
} from '../../src/change-requests/core/ports/ContextGatherer.port.js';
import {
  registerCrChangeNotifier,
  resetCrChangeNotifier,
} from '../../src/change-requests/core/ports/CrChangeNotifier.port.js';
import {
  registerCrControlInputs,
  resetCrControlInputs,
} from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import {
  registerCrDocumentRetention,
  resetCrDocumentRetention,
} from '../../src/change-requests/core/ports/CrDocumentRetention.port.js';
import {
  registerCrEvidence,
  resetCrEvidence,
} from '../../src/change-requests/core/ports/CrEvidence.port.js';
import {
  registerCrFolderExport,
  resetCrFolderExport,
} from '../../src/change-requests/core/ports/CrFolderExport.port.js';
import {
  registerCrRecovery,
  resetCrRecovery,
} from '../../src/change-requests/core/ports/CrRecovery.port.js';
import {
  registerCrSnapshotService,
  resetCrSnapshotService,
} from '../../src/change-requests/core/ports/CrSnapshotService.port.js';
import {
  registerCrStateProjection,
  resetCrStateProjection,
} from '../../src/change-requests/core/ports/CrStateProjection.port.js';
import {
  registerCrStateReader,
  resetCrStateReader,
} from '../../src/change-requests/core/ports/CrStateReader.port.js';
import {
  registerFunctionalAreaListStore,
  resetFunctionalAreaListStore,
} from '../../src/change-requests/core/ports/FunctionalAreaListStore.port.js';
import {
  getIntakeActions,
  registerIntakeActions,
  resetIntakeActions,
} from '../../src/change-requests/core/ports/IntakeActions.port.js';
import {
  getIntakesInFlight,
  registerIntakesInFlight,
  resetIntakesInFlight,
} from '../../src/change-requests/core/ports/IntakesInFlight.port.js';
import { resetPersonAskStore } from '../../src/change-requests/core/ports/PersonAsks.port.js';
import {
  registerPhaseService,
  resetPhaseService,
} from '../../src/change-requests/core/ports/PhaseService.port.js';
import {
  registerPhaseSynthesizer,
  resetPhaseSynthesizer,
} from '../../src/change-requests/core/ports/PhaseSynthesizer.port.js';
import {
  getPipelineView,
  registerPipelineView,
  resetPipelineView,
} from '../../src/change-requests/core/ports/PipelineView.port.js';
import {
  registerPlanFileStore,
  resetPlanFileStore,
} from '../../src/change-requests/core/ports/PlanFileStore.port.js';
import {
  registerPreviewLeaseStore,
  resetPreviewLeaseStore,
} from '../../src/change-requests/core/ports/PreviewLeaseStore.port.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../src/change-requests/core/ports/PriorOutputReader.port.js';
import {
  getProducedDocumentRepository,
  registerProducedDocumentRepository,
  resetProducedDocumentRepository,
} from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import {
  registerPromptResolver,
  resetPromptResolver,
} from '../../src/change-requests/core/ports/PromptResolver.port.js';
import {
  registerRecordPlacement,
  resetRecordPlacement,
} from '../../src/change-requests/core/ports/RecordPlacement.port.js';
import {
  registerRedoRequests,
  resetRedoRequests,
} from '../../src/change-requests/core/ports/RedoRequests.port.js';
import {
  registerRequestFiles,
  resetRequestFiles,
} from '../../src/change-requests/core/ports/RequestFiles.port.js';
import {
  registerRestartCloser,
  resetRestartCloser,
} from '../../src/change-requests/core/ports/RestartCloser.port.js';
import {
  registerReviewFollowUps,
  resetReviewFollowUps,
} from '../../src/change-requests/core/ports/ReviewFollowUps.port.js';
import {
  registerRunHistory,
  resetRunHistory,
} from '../../src/change-requests/core/ports/RunHistory.port.js';
import {
  registerScopeContextResolver,
  resetScopeContextResolver,
} from '../../src/change-requests/core/ports/ScopeContextResolver.port.js';
import {
  registerSeedService,
  resetSeedService,
} from '../../src/change-requests/core/ports/SeedService.port.js';
import {
  registerStepCommentService,
  resetStepCommentService,
} from '../../src/change-requests/core/ports/StepCommentService.port.js';
import {
  registerWorkflowDefinitionService,
  resetWorkflowDefinitionService,
} from '../../src/change-requests/core/ports/WorkflowDefinitionService.port.js';
import { RequestFilesService } from '../../src/change-requests/core/request-files/RequestFilesService.js';
import {
  CrStoreRecordPlacement,
  CrStoreRunHistory,
} from '../../src/change-requests/core/run-history/cr-store-runs.js';
import {
  registerCrRunTools,
  resetCrRunTools,
} from '../../src/change-requests/core/run-tools/registry.js';
import { resetStructuredContracts } from '../../src/change-requests/core/structured-contract/index.js';
import {
  changeRequestSubjectResolvers,
  ticketActivityOf,
} from '../../src/change-requests/core/subject-customers.js';
import { FakeCrTiming } from '../../src/change-requests/core/timing/__fakes__/FakeCrTiming.js';
import {
  registerCrTiming,
  resetCrTiming,
} from '../../src/change-requests/core/timing/CrTiming.port.js';
import { registerCrToolset } from '../../src/change-requests/features/agent-interface/mcp.routes.js';
import { registerActExecutors } from '../../src/change-requests/features/agent-interface/tools.js';
import { CrFolderExport } from '../../src/change-requests/infrastructure/git/cr-folder-export.js';
import { FsSeedStore } from '../../src/change-requests/infrastructure/seeds/FsSeedStore.js';
import { SeedService } from '../../src/change-requests/infrastructure/seeds/SeedService.js';
import {
  CapabilityService,
  registerCapabilityService,
  resetCapabilityService,
} from '../../src/dispatch/core/capabilities/CapabilityService.js';
import { FakeCapabilityStore } from '../../src/dispatch/core/capabilities/ports/__fakes__/FakeCapabilityStore.js';
import {
  DispatchService,
  registerDispatchService,
  resetDispatchService,
} from '../../src/dispatch/core/DispatchService.js';
import {
  getInFlightService,
  InFlightService,
  registerInFlightService,
  resetInFlightService,
} from '../../src/dispatch/core/in-flight/InFlightService.js';
import { FakeDispatchStore } from '../../src/dispatch/core/ports/__fakes__/FakeDispatchStore.js';
import {
  registerCapabilityMap,
  resetCapabilityMap,
} from '../../src/dispatch/core/ports/CapabilityMap.port.js';
import {
  registerDispatcherControl,
  resetDispatcherControl,
} from '../../src/dispatch/core/ports/DispatcherControl.port.js';
import {
  registerDispatchStore,
  resetDispatchStore,
} from '../../src/dispatch/core/ports/DispatchStore.port.js';
import {
  registerStartAdmission,
  resetStartAdmission,
} from '../../src/dispatch/core/ports/StartAdmission.port.js';
import {
  registerWorkInFlight,
  resetWorkInFlight,
} from '../../src/dispatch/core/ports/WorkInFlight.port.js';
import {
  registerWorkSignal,
  resetWorkSignal,
} from '../../src/dispatch/core/ports/WorkSignal.port.js';
import {
  areaTreeOf,
  getFunctionalAreaStore,
  registerFunctionalAreaStore,
  resetFunctionalAreaStore,
} from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../src/governance/core/ports/DecisionMemory.port.js';
import {
  registerDocumentCatalog,
  resetDocumentCatalog,
} from '../../src/governance/core/ports/DocumentCatalog.port.js';
import { InMemoryFunctionalAreaStore } from '../../src/governance/infrastructure/git/InMemoryFunctionalAreaStore.js';
import { EDITOR_TOOLS } from '../../src/infrastructure/editor-tools.js';
import { nextActionsService } from '../../src/infrastructure/next-action-subjects.js';
import { runToolTable } from '../../src/infrastructure/run-tools.js';
import { configureAsk } from '../../src/models/core/ask/ask.js';
import { FakeAskLog } from '../../src/models/core/ask/ports/__fakes__/FakeAskLog.js';
import { FakeModelCompletion } from '../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import { registerAskLog, resetAskLog } from '../../src/models/core/ask/ports/AskLog.port.js';
import {
  registerModelCompletion,
  resetModelCompletion,
} from '../../src/models/core/ask/ports/ModelCompletion.port.js';
import { subscriptionHarnesses } from '../../src/models/core/domain/subscriptions/subscription.js';
import {
  registerModelRates,
  resetModelRates,
} from '../../src/models/core/ports/ModelRates.port.js';
import { registerModelUses, resetModelUses } from '../../src/models/core/ports/ModelUses.port.js';
import {
  registerPlanMonths,
  resetPlanMonths,
} from '../../src/models/core/ports/PlanMonths.port.js';
import {
  registerProviderAdmin,
  resetProviderAdmin,
} from '../../src/models/core/ports/ProviderAdmin.port.js';
import {
  registerProviderDiscovery,
  resetProviderDiscovery,
} from '../../src/models/core/ports/ProviderDiscovery.port.js';
import {
  registerProviderPresets,
  resetProviderPresets,
} from '../../src/models/core/ports/ProviderPresets.port.js';
import {
  registerProviderProbe,
  resetProviderProbe,
} from '../../src/models/core/ports/ProviderProbe.port.js';
import {
  registerProviderRegistry,
  resetProviderRegistry,
} from '../../src/models/core/ports/ProviderRegistry.port.js';
import { resetSubscriptionLogins } from '../../src/models/core/ports/SubscriptionLogin.port.js';
import {
  registerSubscriptionStore,
  resetSubscriptionStore,
} from '../../src/models/core/ports/SubscriptionStore.port.js';
import { resetSubscriptionUsageProbes } from '../../src/models/core/ports/SubscriptionUsageProbe.port.js';
import {
  registerTextCompletion,
  resetTextCompletion,
} from '../../src/models/core/ports/TextCompletion.port.js';
import { HttpProviderDiscovery } from '../../src/models/infrastructure/HttpProviderDiscovery.js';
import { NullDecisionModel } from '../../src/models/infrastructure/providers/NullDecisionModel.js';
import { OpenRouterPresets } from '../../src/models/infrastructure/providers/openrouter/presets.js';
import { EveryoneGrants } from '../../src/organization/core/grants/EveryoneGrants.js';
import { ActorResolver } from '../../src/organization/core/identity/actor-resolver.js';
import { FakeSystemStore } from '../../src/organization/core/identity/ports/__fakes__/FakeSystemStore.js';
import {
  registerSystemStore,
  resetSystemStore,
} from '../../src/organization/core/identity/ports/SystemStore.port.js';
import { registerActors, resetActors } from '../../src/organization/core/ports/Actors.port.js';
import {
  registerClientService,
  resetClientService,
} from '../../src/organization/core/ports/ClientService.port.js';
import {
  registerCustomerService,
  resetCustomerService,
} from '../../src/organization/core/ports/CustomerService.port.js';
import { registerGrants, resetGrants } from '../../src/organization/core/ports/Grants.port.js';
import {
  getOrgDirectory,
  registerOrgDirectory,
  resetOrgDirectory,
} from '../../src/organization/core/ports/OrgDirectory.port.js';
import {
  registerProductService,
  resetProductService,
} from '../../src/organization/core/ports/ProductService.port.js';
import {
  registerProjectService,
  resetProjectService,
} from '../../src/organization/core/ports/ProjectService.port.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../src/organization/core/ports/RepositoryService.port.js';
import { organizationSubjectResolvers } from '../../src/organization/core/subject-customers.js';
import { InMemoryApprovalRequests } from '../../src/platform/core/agent-approvals/__fakes__/InMemoryApprovalRequests.js';
import {
  ApprovalService,
  getApprovalService,
  registerApprovalService,
  resetApprovalService,
} from '../../src/platform/core/agent-approvals/ApprovalService.js';
import { resetApprovalExecutors } from '../../src/platform/core/agent-approvals/executors.js';
import { InMemorySignalOutbox } from '../../src/platform/core/agent-signals/__fakes__/InMemorySignalOutbox.js';
import {
  registerSignalOutbox,
  resetSignalOutbox,
} from '../../src/platform/core/agent-signals/SignalOutbox.port.js';
import { registerEditorTools } from '../../src/platform/core/agent-toolsets/EditorTools.port.js';
import { resetToolsets } from '../../src/platform/core/agent-toolsets/Toolsets.port.js';
import {
  DISPATCH_ACTS,
  DISPATCH_DECISION,
  DISPATCH_MAX_IMPLEMENTING,
  DISPATCH_STOP_AFTER,
} from '../../src/platform/core/domain/settings/dispatcher.js';
import {
  buildSystemStatusReport,
  invalidateSystemStatus,
} from '../../src/platform/core/health/report.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../src/platform/core/ports/AuditEmitter.port.js';
import {
  registerFlightRecorder,
  resetFlightRecorder,
} from '../../src/platform/core/ports/FlightRecorder.port.js';
import {
  registerFrozenSettings,
  resetFrozenSettings,
} from '../../src/platform/core/ports/FrozenSettings.port.js';
import {
  registerNotificationService,
  resetNotificationService,
} from '../../src/platform/core/ports/NotificationService.port.js';
import { resetReadinessChecks } from '../../src/platform/core/ports/ReadinessCheck.port.js';
import {
  registerRemediation,
  resetRemediation,
} from '../../src/platform/core/ports/Remediation.port.js';
import {
  InMemoryRemediationProposalStore,
  registerRemediationProposalStore,
  resetRemediationProposalStore,
} from '../../src/platform/core/ports/RemediationProposalStore.port.js';
import {
  registerSettingOverrides,
  resetSettingOverrides,
} from '../../src/platform/core/ports/SettingOverrides.port.js';
import {
  getSettings,
  registerSettings,
  resetSettings,
} from '../../src/platform/core/ports/Settings.port.js';
import {
  getSubjectCustomers,
  registerSubjectFact,
  registerSubjectResolvers,
  resetSubjectCustomers,
} from '../../src/platform/core/ports/SubjectCustomers.port.js';
import { siteAskReads } from '../../src/product/features/agent-interface/site-reads.js';
import { registerBotToolsets } from '../../src/run-insights/features/bot-tools/mcp.routes.js';
import { runInsightsSubjectResolvers } from '../../src/run-insights/features/bot-tools/subject-customers.js';
import { registerBotCardExecutors } from '../../src/run-insights/features/bot-tools/tools.js';
import { buildExpressApp } from '../../src/server.js';
import {
  registerNextActions,
  resetNextActions,
} from '../../src/shared/core/next-actions/service.js';
import { FakeActivityAssignmentService } from '../../src/shared/core/ports/__fakes__/FakeActivityAssignmentService.js';
import { FakeActivityCatalog } from '../../src/shared/core/ports/__fakes__/FakeActivityCatalog.js';
import { FakeActivityExecutor } from '../../src/shared/core/ports/__fakes__/FakeActivityExecutor.js';
import { FakeActivityHeartbeat } from '../../src/shared/core/ports/__fakes__/FakeActivityHeartbeat.js';
import { FakeActivityRecordRepository } from '../../src/shared/core/ports/__fakes__/FakeActivityRecordRepository.js';
import { FakeAgentFactory } from '../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import { FakeAgentService } from '../../src/shared/core/ports/__fakes__/FakeAgentService.js';
import { FakeAgentSessionLog } from '../../src/shared/core/ports/__fakes__/FakeAgentSessionLog.js';
import { FakeAgentSessionService } from '../../src/shared/core/ports/__fakes__/FakeAgentSessionService.js';
import { FakeAgentTraceRepository } from '../../src/shared/core/ports/__fakes__/FakeAgentTraceRepository.js';
import { FakeArtifactPersister } from '../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAssurancePinResolver } from '../../src/shared/core/ports/__fakes__/FakeAssurancePinResolver.js';
import { FakeAuditEmitter } from '../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeBaseMoves } from '../../src/shared/core/ports/__fakes__/FakeBaseMoves.js';
import { FakeChangeRequestService } from '../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeClientService } from '../../src/shared/core/ports/__fakes__/FakeClientService.js';
import { FakeCoChangeIndex } from '../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeContextGatherer } from '../../src/shared/core/ports/__fakes__/FakeContextGatherer.js';
import { FakeCrChangeNotifier } from '../../src/shared/core/ports/__fakes__/FakeCrChangeNotifier.js';
import { FakeCrSnapshotService } from '../../src/shared/core/ports/__fakes__/FakeCrSnapshotService.js';
import { FakeCrStateProjection } from '../../src/shared/core/ports/__fakes__/FakeCrStateProjection.js';
import { FakeCustomerService } from '../../src/shared/core/ports/__fakes__/FakeCustomerService.js';
import { FakeDecisionMemory } from '../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakeDevUnixAccountService } from '../../src/shared/core/ports/__fakes__/FakeDevUnixAccountService.js';
import { FakeDispatcherControl } from '../../src/shared/core/ports/__fakes__/FakeDispatcherControl.js';
import { FakeDocumentCatalog } from '../../src/shared/core/ports/__fakes__/FakeDocumentCatalog.js';
import { FakeEffectiveAgentResolver } from '../../src/shared/core/ports/__fakes__/FakeEffectiveAgentResolver.js';
import { FakeEventLogRepository } from '../../src/shared/core/ports/__fakes__/FakeEventLogRepository.js';
import { FakeEventPublisher } from '../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import { FakeFlightRecorder } from '../../src/shared/core/ports/__fakes__/FakeFlightRecorder.js';
import { FakeFrozenSettings } from '../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';
import { FakeGitAuthProvider } from '../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakeInteractiveTicketService } from '../../src/shared/core/ports/__fakes__/FakeInteractiveTicketService.js';
import { FakeModelRates } from '../../src/shared/core/ports/__fakes__/FakeModelRates.js';
import { FakeModelUses } from '../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { FakeNotificationService } from '../../src/shared/core/ports/__fakes__/FakeNotificationService.js';
import {
  FakeOrgDirectory,
  type FakeOrgTree,
} from '../../src/shared/core/ports/__fakes__/FakeOrgDirectory.js';
import { FakePhaseSynthesizer } from '../../src/shared/core/ports/__fakes__/FakePhaseSynthesizer.js';
import { FakePlanFileStore } from '../../src/shared/core/ports/__fakes__/FakePlanFileStore.js';
import {
  FakePlanMonths,
  type FakePlanRequest,
} from '../../src/shared/core/ports/__fakes__/FakePlanMonths.js';
import { FakePriorOutputReader } from '../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { FakeProducedDocumentRepository } from '../../src/shared/core/ports/__fakes__/FakeProducedDocumentRepository.js';
import { FakeProductService } from '../../src/shared/core/ports/__fakes__/FakeProductService.js';
import { FakeProjectService } from '../../src/shared/core/ports/__fakes__/FakeProjectService.js';
import { FakePromptResolver } from '../../src/shared/core/ports/__fakes__/FakePromptResolver.js';
import { FakeProviderAdmin } from '../../src/shared/core/ports/__fakes__/FakeProviderAdmin.js';
import { FakeProviderProbe } from '../../src/shared/core/ports/__fakes__/FakeProviderProbe.js';
import { FakeProviderRegistry } from '../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import { FakeRealtimeBroadcaster } from '../../src/shared/core/ports/__fakes__/FakeRealtimeBroadcaster.js';
import { FakeRedoPhaseEffects } from '../../src/shared/core/ports/__fakes__/FakeRedoPhaseEffects.js';
import { FakeRemediation } from '../../src/shared/core/ports/__fakes__/FakeRemediation.js';
import { FakeRepositoryService } from '../../src/shared/core/ports/__fakes__/FakeRepositoryService.js';
import { FakeReviewFollowUps } from '../../src/shared/core/ports/__fakes__/FakeReviewFollowUps.js';
import { FakeScopeContextResolver } from '../../src/shared/core/ports/__fakes__/FakeScopeContextResolver.js';
import { FakeSessionTracker } from '../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { FakeSettingOverrides } from '../../src/shared/core/ports/__fakes__/FakeSettingOverrides.js';
import { FakeSettings } from '../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { FakeSubscriptionStore } from '../../src/shared/core/ports/__fakes__/FakeSubscriptionStore.js';
import { FakeTextCompletion } from '../../src/shared/core/ports/__fakes__/FakeTextCompletion.js';
import { FakeWorkerRestart } from '../../src/shared/core/ports/__fakes__/FakeWorkerRestart.js';
import { FakeWorkflowEngine } from '../../src/shared/core/ports/__fakes__/FakeWorkflowEngine.js';
import { FakeWorkSignal } from '../../src/shared/core/ports/__fakes__/FakeWorkSignal.js';
import {
  createInMemoryStore,
  fakeUuid,
  type InMemoryStore,
  resetIdCounter,
} from '../../src/shared/core/ports/__fakes__/store.js';
import {
  registerEventLogRepository,
  resetEventLogRepository,
} from '../../src/shared/core/ports/EventLogRepository.port.js';
import {
  registerEventPublisher,
  resetEventPublisher,
} from '../../src/shared/core/ports/EventPublisher.port.js';
import {
  registerGitAuthProvider,
  resetGitAuthProvider,
} from '../../src/shared/core/ports/GitAuthProvider.port.js';
import {
  registerGitService,
  resetGitService,
} from '../../src/shared/core/ports/GitService.port.js';
import {
  registerRealtimeBroadcaster,
  resetRealtimeBroadcaster,
} from '../../src/shared/core/ports/RealtimeBroadcaster.port.js';
import {
  registerWorkerRestart,
  resetWorkerRestart,
} from '../../src/shared/core/ports/WorkerRestart.port.js';
import {
  registerWorkflowEngine,
  resetWorkflowEngine,
} from '../../src/shared/core/ports/WorkflowEngine.port.js';
import { workItemAskStart } from '../../src/work-tracking/core/assist-starts/work-item.js';
import { AttachmentContent } from '../../src/work-tracking/core/attachments/attachment-content.js';
import { AttachmentsService } from '../../src/work-tracking/core/attachments/attachments.js';
import { FakeAttachmentStore } from '../../src/work-tracking/core/attachments/ports/__fakes__/FakeAttachmentStore.js';
import { MOCKUP_GUIDE } from '../../src/work-tracking/core/domain/mockup.js';
import { FakeArchiveReader } from '../../src/work-tracking/core/ports/__fakes__/FakeArchiveReader.js';
import {
  registerArchiveReader,
  resetArchiveReader,
} from '../../src/work-tracking/core/ports/ArchiveReader.port.js';
import {
  registerAttachmentAccess,
  resetAttachmentAccess,
} from '../../src/work-tracking/core/ports/AttachmentAccess.port.js';
import {
  registerAttachmentContent,
  resetAttachmentContent,
} from '../../src/work-tracking/core/ports/AttachmentContent.port.js';
import { getAttachmentOwners } from '../../src/work-tracking/core/ports/AttachmentOwners.port.js';
import {
  AttachmentRefusedError,
  getAttachments,
  registerAttachments,
  resetAttachments,
} from '../../src/work-tracking/core/ports/Attachments.port.js';
import {
  registerChatTarget,
  resetChatTargets,
} from '../../src/work-tracking/core/ports/ChatTargets.port.js';
import {
  getRepositoryFunctionalAreas,
  registerRepositoryFunctionalAreas,
  resetRepositoryFunctionalAreas,
} from '../../src/work-tracking/core/ports/RepositoryFunctionalAreas.port.js';
import {
  getWorkItemChangeRequests,
  registerWorkItemChangeRequests,
  resetWorkItemChangeRequests,
} from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import {
  registerWorkItemCreator,
  resetWorkItemCreator,
} from '../../src/work-tracking/core/ports/WorkItemCreator.port.js';
import {
  getWorkItemFiles,
  registerWorkItemFiles,
  resetWorkItemFiles,
} from '../../src/work-tracking/core/ports/WorkItemFiles.port.js';
import {
  registerWorkItemOrders,
  resetWorkItemOrders,
} from '../../src/work-tracking/core/ports/WorkItemOrders.port.js';
import {
  registerWorkItemProposals,
  resetWorkItemProposals,
} from '../../src/work-tracking/core/ports/WorkItemProposals.port.js';
import {
  registerWorkItemReader,
  resetWorkItemReader,
} from '../../src/work-tracking/core/ports/WorkItemReader.port.js';
import {
  getWorkItemsInFlight,
  registerWorkItemsInFlight,
  resetWorkItemsInFlight,
} from '../../src/work-tracking/core/ports/WorkItemsInFlight.port.js';
import { TARGET_CHAT_FEATURE } from '../../src/work-tracking/core/target-chat/feature.js';
import { FakeChatFolders } from '../../src/work-tracking/core/target-chat/ports/__fakes__/FakeChatFolders.js';
import { FakeTargetChatStore } from '../../src/work-tracking/core/target-chat/ports/__fakes__/FakeTargetChatStore.js';
import { buildTargetChatPurpose } from '../../src/work-tracking/core/target-chat/purpose.js';
import {
  registerTargetChatService,
  resetTargetChatService,
  TargetChatService,
} from '../../src/work-tracking/core/target-chat/TargetChatService.js';
import {
  buildFormTarget,
  formTarget,
} from '../../src/work-tracking/core/target-chat/targets/form.js';
import { workItemAskFacts } from '../../src/work-tracking/core/work-items/ask-facts.js';
import {
  WORK_ITEM_TARGET,
  workItemChatSubjects,
  workItemChatTools,
  workItemRepositoriesOf,
} from '../../src/work-tracking/core/work-items/chat-target.js';
import { FunctionalAreaCatalog } from '../../src/work-tracking/core/work-items/functional-area-catalog.js';
import { WorkItemOrdersService } from '../../src/work-tracking/core/work-items/order-service.js';
import { FakeWorkItemProposalStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemProposalStore.js';
import {
  type FakeAttachmentLinks,
  FakeWorkItemStore,
} from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import {
  registerFunctionalAreaCatalog,
  resetFunctionalAreaCatalog,
} from '../../src/work-tracking/core/work-items/ports/FunctionalAreaCatalog.port.js';
import type {
  AttachmentLinkRefusal,
  AttachmentPlan,
} from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import {
  registerWorkItemStore,
  resetWorkItemStore,
} from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { WorkItemProposalsService } from '../../src/work-tracking/core/work-items/proposals.js';
import { RepositoryFunctionalAreasService } from '../../src/work-tracking/core/work-items/repository-functional-areas.js';
import { workItemSubjectResolvers } from '../../src/work-tracking/core/work-items/subject-customers.js';
import { WorkItemChangeRequestsService } from '../../src/work-tracking/core/work-items/work-item-change-requests.js';
import { WorkItemCreatorService } from '../../src/work-tracking/core/work-items/work-item-creator.js';
import { WorkItemFilesService } from '../../src/work-tracking/core/work-items/work-item-files.js';
import { WorkItemReaderService } from '../../src/work-tracking/core/work-items/work-item-reader.js';
import { WorkItemsInFlightService } from '../../src/work-tracking/core/work-items/work-items-in-flight.js';
import { registerWorkActExecutors } from '../../src/work-tracking/features/agent-interface/act-tools.js';
import { registerWorkToolset } from '../../src/work-tracking/features/agent-interface/mcp.routes.js';
import {
  type IntakeHarness,
  type RecordingSessionHost,
  resetCrIntake,
  wireCrIntake,
} from '../_helpers/cr-intake-harness.js';
import { closeLoopbackServers, onLoopback } from '../_helpers/loopback.js';
import { FakeStartAdmission } from '../_helpers/start-admission.js';
import { TestCrStore } from '../_helpers/store-runs.js';
import { EVERYONE } from '../_helpers/tool-call.js';

// Auth0 substitute — reads `x-test-user` instead of validating a JWT.
// Tests can pass a user id without minting real tokens.
const testAuthMiddleware: RequestHandler = (req, _res, next) => {
  const userId = req.header('x-test-user') ?? 'anonymous';
  (req as unknown as { auth: { sub: string } }).auth = { sub: userId };
  next();
};

// MVP context-requirements seed — agent-system doc §8. Activities not listed
// default to `[]` so the gatherer's zod parse always succeeds. Map (not Record)
// so the by-key lookup below doesn't trip the object-injection linter on the
// `activityType` variable.
const TEST_CONTEXT_REQUIREMENTS = new Map<string, Record<string, string>[]>([
  ['solution_architect', [{ kind: 'requirements_doc' }]],
  ['design_review', [{ kind: 'requirements_doc' }, { kind: 'design_doc' }]],
  ['release_planner', [{ kind: 'requirements_doc' }, { kind: 'design_doc' }]],
  ['plan_review', [{ kind: 'requirements_doc' }, { kind: 'design_doc' }, { kind: 'plan_doc' }]],
  ['phase_planner', [{ kind: 'requirements_doc' }, { kind: 'design_doc' }, { kind: 'plan_doc' }]],
  [
    'developer',
    [
      { kind: 'requirements_doc' },
      { kind: 'design_doc' },
      { kind: 'plan_doc' },
      { kind: 'phase_plan_doc' },
      { kind: 'source_files_in_phase' },
    ],
  ],
  [
    'code_review',
    [
      { kind: 'requirements_doc' },
      { kind: 'design_doc' },
      { kind: 'plan_doc' },
      { kind: 'phase_plan_doc' },
      { kind: 'source_files_in_phase' },
    ],
  ],
  ['cr_reviewer', [{ kind: 'requirements_doc' }, { kind: 'design_doc' }, { kind: 'plan_doc' }]],
]);

export const siteFolderFiles: { conversationId: string; name: string; content: Buffer }[] = [];
export const siteDocuments = { renderer: new FakeDocumentRenderer() };

export interface TestHarness {
  product: ReturnType<typeof testProduct>;
  tickets: ReturnType<typeof testTicketBoards>;
  // A listening http.Server, NOT the Express app. See buildTestApp.
  app: Server;
  store: InMemoryStore;
  // The change requests' functional area lists (15-functional-domain-gates), over `store`'s CRs.
  functionalAreaLists: TestFunctionalAreaList;
  // Phase 3 — the interactive-session orchestrator the HTTP session endpoints
  // drive. Exposed so a route test can script start/submit/cancel outcomes.
  agentSessions: FakeAgentSessionService;
  // Phase 2 (B3) — the flight recorder the debug route + client-events dump
  // resolve. Exposed so a route test can seed breadcrumbs / assert dumps.
  flightRecorder: FakeFlightRecorder;
  // Phase 4 (G1) — the per-turn agent trace store. Exposed so a test can assert
  // the executor's capture seam recorded turns (and honoured G7 gating).
  agentTraces: FakeAgentTraceRepository;
  // K2 — the fake remediation catalog. Exposed so a test can assert the Operator
  // executed on approval (and NOT before / on deny).
  remediation: FakeRemediation;
  // audit-pipeline Phase 2 — every audit fact the step told the record, in
  // order. Exposed so a test can assert what was delivered, decided, opened.
  audit: FakeAuditEmitter;
  // cr:test seeds — the one-shot model the seed judge asks, the seed store on
  // a per-harness temp dir, and the scenario files the seed service reads
  // (`<repo>/<name>` → raw JSON). Fixed fingerprints, so a spec can flip one.
  textCompletion: FakeTextCompletion;
  seedStore: FsSeedStore;
  seedScenarios: Map<string, string>;
  seedFingerprints: { shared: string; prompt: string; contract: string };
  // Work items — the work item store, and the org directory it reads,
  // a live view of the seeded org tree in `store`.
  workItems: FakeWorkItemStore;
  // A System's proposed work items (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.3),
  // linked under `http://web.test`.
  proposals: FakeWorkItemProposalStore;
  // Agent approvals (_plans/change-request-agent-interface.md, Phase 2): the requests in memory,
  // linked under `http://web.test/approvals/<id>`. Executors register on the process registry and
  // are cleared by `resetAllPorts`.
  approvals: InMemoryApprovalRequests;
  // The signal outbox (_plans/change-request-agent-interface.md, 5.3), in memory: what
  // `recent_signals` reads; a spec builds the watch over it.
  signalOutbox: InMemorySignalOutbox;
  // Attachments (_plans/target-chat-and-attachments.md, phase 1): rows, links and bytes in memory.
  attachments: FakeAttachmentStore;
  orgDirectory: FakeOrgDirectory;
  sites: FakeSiteStore;
  conversationImages: FakeConversationImageFiles;
  siteTokens: FakeAccessTokens;
  allowList: FakeAccessAllowList;
  // The CR workflow's published port (stage 2, chunk 4c): the real gateway
  // over the CR fakes, as the api wires it. `seedChangeRequest` puts a CR in
  // place through it.
  changeRequestGateway: ChangeRequestGateway;
  // Ask (chunk 3b): the model the aids ask, scripted by a spec (route `fake`,
  // the default model `fake/model`), and the record of every question.
  model: FakeModelCompletion;
  askLog: FakeAskLog;
  // Decide (_plans/jev/jev-pilots-implementation.md 2.11): the model uses a spec sets (the
  // Model uses routes read them as stored), and the decision record; no decision model, so
  // every decide abstains `no_route`.
  modelUses: FakeModelUses;
  decisionLog: FakeDecisionLog;
  // The settings registry (_plans/settings-registry/settings-registry.md, 2.4): the overrides in
  // memory and the real reader over them, its scope chain and env a spec sets (`settings.override`,
  // `settings.setEnv`, `settings.linkRepository`).
  settingOverrides: FakeSettingOverrides;
  settings: FakeSettings;
  // Each change request's values, taken at its start (3.1); a record for a CR the store does not
  // hold is refused, as the row's absence refuses it in Postgres.
  frozenSettings: FakeFrozenSettings;
  // Change request intake (stage 2, chunk 4e): its service over its fakes, a
  // session host a spec plays the analyst through, and a launcher that runs a
  // headless intake in-process.
  intake: IntakeHarness;
  // The Dashboard's signal (stage 3, 6b): every intake and work item change
  // told, in order, as the api and the worker send it over Redis.
  workSignal: FakeWorkSignal;
  placeEventWarnings: string[];
  // The Dispatcher (stage 4, 7c and 8): what landed on each repository's
  // default branch (a spec adds a repository and lands commits on it), the
  // Dispatcher's own store, and the service its routes call.
  baseMoves: FakeBaseMoves;
  dispatchStore: FakeDispatchStore;
  dispatch: DispatchService;
  // The Dispatcher's pause and resume (functional-area-hierarchy 1.10): every signal it sent.
  dispatcherControl: FakeDispatcherControl;
  // The start admission (functional-area-hierarchy 5.3): every start's claim, held beside
  // overlapping started work; one at a time, as the adapter's lock makes them.
  startAdmission: FakeStartAdmission;
  // One functional area across repositories (stage 4, 10): the capabilities
  // kept in memory, and the service the routes call, which the Dashboard and
  // the Dispatcher read as the CapabilityMap.
  capabilityStore: FakeCapabilityStore;
  capabilities: CapabilityService;
  // Who is calling (stage 4, 11): the registered systems. An `x-test-user`
  // ending `@clients` resolves through the real resolver over this store, as
  // an Auth0 machine token does in the api.
  systems: FakeSystemStore;
  // The environment's subscriptions (subscription-fallback D1), seeded as the
  // seed would: one row per subscription harness.
  subscriptions: FakeSubscriptionStore;
  // A plan's month (tokens-and-cost-everywhere 6.3) over the store's sessions, with the model
  // requests a spec adds here; and the current rates its savings read.
  planRequests: FakePlanRequest[];
  modelRates: FakeModelRates;
  // Target chat (_plans/target-chat-and-attachments.md, phase 3): its conversations, proposals and
  // decisions in memory, its folders in `targetChatFolders`. Its sessions are `intake.sessions`'s.
  targetChats: FakeTargetChatStore;
  targetChatFolders: FakeChatFolders;
}

// Target chat as wiring.ts wires it (`wireTargetChat`), over its fakes: the agent assigned along
// the customer chain, the form target and the work item's extension of it, the park handler and
// the join rule — the opener, while it is open.
function wireTargetChat(sessions: RecordingSessionHost): {
  store: FakeTargetChatStore;
  folders: FakeChatFolders;
} {
  const store = new FakeTargetChatStore();
  const folders = new FakeChatFolders();
  // Every event the recording host is told, the session's and its owner's, is also written to the
  // transcript, as the real host's relay writes them, so `session/events` and the base read them.
  sessions.transcript = async (key, event) => {
    await getAgentSessionLog().append(key, stampSessionEvent(event, `turn-${key}`));
  };
  const host: SessionHost = sessions;
  const service = new TargetChatService({
    store,
    host: () => host,
    attachments: getAttachments,
    folders,
    agentFor: async (activityType, customerId) => {
      const resolved = await resolveAgentForCustomer(activityType, customerId);
      return resolved?.agentId ?? null;
    },
    agentOf: (agentId) => getAgentService().findById(agentId),
    idleMinutes: 30,
    logger: {
      info: () => {
        // A spec reads the fakes.
      },
      warn: () => {
        // A spec reads the fakes.
      },
    },
  });
  registerTargetChatService(service);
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
  // As `wireTargetChat` composes it (merge-conflict-with-main 2.5).
  registerChatTarget(
    buildFormTarget({
      type: MERGE_CONFLICT_TARGET,
      title: (ctx) => `the resolutions of a merge conflict (${ctx.ref.formId})`,
      tools: (ctx) => mergeConflictChatTools(ctx),
      subjects: mergeConflictChatSubjects,
      repositoriesOf: mergeConflictRepositoriesOf,
    }),
  );
  sessions.onParked(TARGET_CHAT_FEATURE, (key, why) => service.parked(key, why));
  // Target chat is the base conversation's first purpose (02, A4): its messages go through the
  // base, wired over the same host and over the same rows (the store's base view).
  registerConversationPurpose(plainPurpose);
  registerConversationPurpose(crStepPurpose);
  registerConversationPurpose(buildTargetChatPurpose(service, () => host));
  // One table in Postgres: the base's store is the same rows, and an intake or a run conversation
  // writes its row through it (03, 1.0).
  const baseStore = store.asConversationStore();
  registerConversationStore(baseStore);
  registerConversations(
    new ConversationService({
      host: () => host,
      log: getAgentSessionLog,
      store: () => baseStore,
      room: findConversationRoom,
      logger: pino({ level: 'silent' }),
    }),
  );
  // As `wireApiPorts` registers it (12, A2): every purpose's rules over the registered `Grants`.
  registerConversationAccess(new ConversationAccessService({ conversations: getConversations }));
  registerConversationCallers(new InMemoryConversationCallers(getAgentSessionLog));
  registerSessionJoinRule(TARGET_CHAT_FEATURE, async ({ id, principal, moment }) =>
    (await service.joinAllowed(id, principal.sub, moment))
      ? { ok: true }
      : { ok: false, reason: 'the conversation is not yours, or it is closed' },
  );
  return { store, folders };
}

// A work item's files, as the api links them in the save (_plans/target-chat-and-attachments.md,
// 2.4): over the attachments service the harness registers, refusing a save before it keeps
// anything.
function fakeAttachmentLinks(): FakeAttachmentLinks {
  return {
    write: writeFakeLinks,
    removeAll: (workItemId) => getAttachments().unlink(ownerOf(workItemId)),
  };
}

const ownerOf = (id: string) => ({ kind: 'work_item' as const, id });

async function writeFakeLinks(
  customerId: string,
  workItemId: string,
  plan: AttachmentPlan,
): Promise<AttachmentLinkRefusal | null> {
  const attachments = getAttachments();
  if (plan.replace && plan.ids.length > ATTACHMENT_MAX_PER_OWNER)
    return { tooMany: plan.ids.length };
  try {
    if (plan.replace) await replaceFakeLinks(customerId, workItemId, plan.ids);
    await attachments.link(customerId, ownerOf(workItemId), plan.ids);
    return null;
  } catch (error) {
    if (!(error instanceof AttachmentRefusedError)) throw error;
    return error.refusal === 'TOO_MANY'
      ? { tooMany: ATTACHMENT_MAX_PER_OWNER + 1 }
      : { missing: error.ids };
  }
}

// Checked before anything is unlinked, so a refusal changes nothing.
async function replaceFakeLinks(customerId: string, workItemId: string, ids: readonly string[]) {
  const attachments = getAttachments();
  for (const id of ids) {
    const file = await attachments.get(id);
    if (file?.customerId !== customerId) {
      throw new AttachmentRefusedError('NOT_FOUND', 'not the customer’s', [id]);
    }
  }
  const held = await attachments.ofOwner(ownerOf(workItemId));
  const kept = new Set(ids);
  const dropped = held.map((f) => f.id).filter((id) => !kept.has(id));
  if (dropped.length > 0) await attachments.unlink(ownerOf(workItemId), dropped);
}

export function buildTestApp(people?: PeopleStore): TestHarness {
  // Mirror wiring.ts: the structured contracts are registered once per
  // process boot; the harness is that boot for the fakes suite.
  resetStructuredContracts();
  registerActivityContracts();
  // The run tool table, as `wireSharedPorts` registers it (model-step-tools 1.1).
  registerCrRunTools(runToolTable());
  registerFeatureExperiments(new IntakeExperiments());
  registerBuiltInCrParts();
  resetIdCounter();
  const store = createInMemoryStore();

  registerClientService(new FakeClientService(store));
  registerCustomerService(new FakeCustomerService(store));
  registerProductService(new FakeProductService(store));
  registerProjectService(new FakeProjectService(store));
  registerRepositoryService(new FakeRepositoryService(store));
  registerAgentService(new FakeAgentService(store));
  // No provider rows: an agent written here names no model entry, and is
  // named from its id.
  const providerRows = new FakeProviderRegistry();
  registerProviderRegistry(providerRows);
  // The Providers page edits the same rows the registry routes through, so an
  // edit is what the next `route()` sees. Discovery is the real adapter with
  // no keys and no network; a spec registers its own with a stubbed fetch.
  registerProviderAdmin(new FakeProviderAdmin(providerRows, store));
  const subscriptions = new FakeSubscriptionStore();
  void subscriptions.ensure(subscriptionHarnesses());
  registerSubscriptionStore(subscriptions);
  const planRequests: FakePlanRequest[] = [];
  registerPlanMonths(
    new FakePlanMonths(store, {
      requests: () => planRequests,
      priceOf: (id) =>
        subscriptions.rows.get(id as Parameters<typeof subscriptions.get>[0])
          ?.planPriceUsdMonthly ?? null,
    }),
  );
  const modelRates = new FakeModelRates();
  registerModelRates(modelRates);
  registerProviderDiscovery(
    new HttpProviderDiscovery({
      env: {},
      fetch: () => Promise.reject(new Error('the fakes suite has no network')),
    }),
  );
  // OpenRouter's presets the same way: the real adapter, no keys, no network.
  registerProviderPresets(
    'openrouter',
    new OpenRouterPresets({
      env: {},
      fetch: () => Promise.reject(new Error('the fakes suite has no network')),
    }),
  );
  // Every provider answers its probe; a spec registers its own to say otherwise.
  registerProviderProbe(new FakeProviderProbe());
  registerActivityCatalog(new FakeActivityCatalog(store));
  registerActivityAssignmentService(new FakeActivityAssignmentService(store));
  registerEffectiveAgentResolver(new FakeEffectiveAgentResolver(store));
  // Mode 2 (execution-profiles Phase 8) — the same registration wiring.ts does.
  // The real launcher is pure (profile in, descriptor out), so there is nothing
  // to fake: a fake here could only disagree with production.
  registerUserSessionLauncher('claude_code', new ClaudeUserSessionLauncher());
  registerAssurancePinResolver(new FakeAssurancePinResolver(store));
  registerGitAuthProvider(new FakeGitAuthProvider());
  const git = new FakeGitService(store);
  registerGitService(git);
  // The real store over the fake git: a spec seeds a repository's policy files
  // in `store.branchFiles` (`<repoId>:<defaultBranch>`).
  registerFunctionalAreaStore(
    new InMemoryFunctionalAreaStore(git, new FakeRepositoryService(store)),
  );
  registerDevUnixAccountService(new FakeDevUnixAccountService());
  registerChangeRequestService(new FakeChangeRequestService(store));
  // Phase 4 agent system — order doesn't matter, each `get*()` lookup is lazy.
  registerSessionTracker(new FakeSessionTracker(store));
  registerActivityHeartbeat(new FakeActivityHeartbeat());
  registerContextGatherer(new FakeContextGatherer(store));
  registerPriorOutputReader(new FakePriorOutputReader(store));
  // The functional area list, in the CR store (one-cr-store 6.4).
  const functionalAreaLists = new TestFunctionalAreaList(store);
  registerFunctionalAreaListStore(functionalAreaLists);
  registerCoChangeIndex(new FakeCoChangeIndex());
  registerDecisionMemory(new FakeDecisionMemory());
  registerDocumentCatalog(new FakeDocumentCatalog());
  registerPromptResolver(new FakePromptResolver());
  registerAgentFactory(new FakeAgentFactory());
  registerActivityExecutor(new FakeActivityExecutor(store));
  registerArtifactPersister(new FakeArtifactPersister(store));
  registerProducedDocumentRepository(new FakeProducedDocumentRepository(store));
  // Through the CR store (one-cr-store 6.5), as production wires them.
  registerCrControlInputs(new CrStoreControlInputs(getCrStore));
  registerWorkspace(new FakeWorkspace(git));
  registerCrDocumentRetention(
    new CrDocumentRetention({
      git,
      documents: getProducedDocumentRepository(),
      changeRequests: getChangeRequestService(),
    }),
  );
  // The CR folder is the store's export (one-cr-store 9.1), as production wires it.
  registerCrFolderExport(new CrFolderExport());
  registerRequestFiles(new RequestFilesService());
  registerStepCommentService(new TestStepComments(store));
  // cr:test seeds — the real SeedService over the fakes; a seed's run history is restored into
  // the CR store document (3.6, one-cr-store 6.1).
  registerActivityRecordRepository(new FakeActivityRecordRepository(store));
  // The CR store over the same in-memory world (one-cr-store Phases 3–6): every change request a
  // test made has its row, as every one has in Postgres.
  registerCrStore(new TestCrStore(store, 'known', { records: getActivityRecordRepository }));
  // `cr_logs` (change-request-agent-interface 1.5): canned lines per correlation id.
  registerCrLogSource(new FakeCrLogSource());
  registerCrAttemptReader(new FakeCrAttemptReader());
  // `cr_timing` (change-request-agent-interface 1.4): the reports a test puts.
  registerCrTiming(new FakeCrTiming());
  // Redo requests (stage 4, 9a): the executor and the context gatherer read them.
  const redoRequests = new TestRedoRequests(store);
  registerRedoRequests(redoRequests);
  // A restart's delete (conversation-windows Phase 7): the erases a test asks for, recorded.
  registerRestartCloser(new FakeRestartCloser());
  // Run history (activity-data-model 1.4; one-cr-store 6.1): the real store-backed ports.
  registerRecordPlacement(new CrStoreRecordPlacement(getCrStore));
  registerRunHistory(new CrStoreRunHistory(getCrStore));
  // Session leases (01-session-resume, Decision 1): every hosted session a test opens holds one.
  registerSessionLeaseStore(new InMemorySessionLeaseStore());
  const headlessAnchors = new InMemoryHostedSessionStore();
  registerSessionAnchors(
    new HeadlessSessionDriver({
      anchors: () => headlessAnchors,
      leases: getSessionLeaseStore,
      logger: pino({ level: 'silent' }),
    }),
  );
  registerRunInterventions(new TestRunInterventions(store));
  // Preview leases (rogo-preview-cap-and-build Phase 1) through the CR store's leases (one-cr-store
  // 6.7), named from the store's CRs.
  registerPreviewLeaseStore(new CrStorePreviewLeases(getCrStore));
  // Review threads and the follow-up list (design-review-convergence 8.1, 8.5): the engine's.
  registerReviewFollowUps(new FakeReviewFollowUps());
  // Merge conflicts with the target branch (merge-conflict-with-main): the executor's and the
  // closer's seam opens them.
  registerBaseConflicts(new TestBaseConflicts(store));
  const textCompletion = new FakeTextCompletion(() => '{"verdict":"accept","reasons":[]}');
  registerTextCompletion(textCompletion);
  const seedDir = mkdtempSync(path.join(tmpdir(), 'rogo-seeds-'));
  seedDirs.push(seedDir);
  const seedStore = new FsSeedStore(seedDir);
  const seedScenarios = new Map<string, string>();
  const seedFingerprints = { shared: 'shared-v1', prompt: 'prompt-v1', contract: 'contract-v1' };
  registerSeedService(
    new SeedService({
      store: seedStore,
      fingerprints: {
        shared: () => Promise.resolve(seedFingerprints.shared),
        perActivity: (types) =>
          Promise.resolve(
            Object.fromEntries(
              types.map((t) => [
                t,
                { prompt: seedFingerprints.prompt, contract: seedFingerprints.contract },
              ]),
            ),
          ),
        rogo: () => Promise.resolve({ headSha: 'test', dirty: false, migration: null }),
      },
      readScenario: (repo, name) => Promise.resolve(seedScenarios.get(`${repo}/${name}`) ?? null),
      judge: { model: 'fake-judge' },
    }),
  );
  // Phase 5 — workflow engine + state + phases + events + scope resolution.
  registerWorkflowDefinitionService(new CodeWorkflowDefinitionService());
  // The phases (one-cr-store 6.2): the real store-backed port; ids minted as the store mints them.
  // A redo's phase effects read and stamp the redo in the same documents (`doc.redos`).
  const redoPhaseEffects = new FakeRedoPhaseEffects(store);
  registerPhaseService(
    new CrStorePhases(
      getCrStore,
      () => redoPhaseEffects,
      () => new Date(),
      fakeUuid,
    ),
  );
  registerPhaseSynthesizer(new FakePhaseSynthesizer());
  registerPlanFileStore(new FakePlanFileStore());
  registerEventPublisher(new FakeEventPublisher(store));
  registerCrChangeNotifier(new FakeCrChangeNotifier(store));
  const crProjection = new FakeCrStateProjection(store);
  registerCrStateProjection(crProjection);
  registerCrStateReader(crProjection);
  // Through the CR store (one-cr-store 6.6), as production wires it.
  registerCrEvidence(new CrStoreEvidence(getCrStore));
  registerScopeContextResolver(new FakeScopeContextResolver(store));
  registerWorkflowEngine(new FakeWorkflowEngine(store));
  // Phase 6 — event log + realtime broadcast + snapshot read model.
  registerEventLogRepository(new FakeEventLogRepository(store));
  registerAgentSessionLog(
    new SiteConversationAnnouncer({
      store: findConversationStore,
      events: getPlaceEvents,
      logger: pino({ level: 'silent' }),
    }).over(new FakeAgentSessionLog(store)),
  );
  registerRealtimeBroadcaster(new FakeRealtimeBroadcaster(store));
  registerCrSnapshotService(new FakeCrSnapshotService(store));
  // Phase 9 — interactive tickets + notifications.
  registerInteractiveTicketService(new FakeInteractiveTicketService(store));
  registerNotificationService(new FakeNotificationService(store));
  // Phase 3 - the interactive-session orchestrator (fake) the HTTP session
  // endpoints drive.
  const agentSessions = new FakeAgentSessionService();
  registerAgentSessionService(agentSessions);
  // Phase 2 (B3) — the flight recorder the debug route + client-events dump use.
  const flightRecorder = new FakeFlightRecorder();
  registerFlightRecorder(flightRecorder);
  // Phase 4 (G1) — the per-turn agent trace store the executor capture seam writes.
  const agentTraces = new FakeAgentTraceRepository();
  registerAgentTraceRepository(agentTraces);
  store.activityRecordsDeleted = (ids) => {
    agentTraces.forgetActivities(ids);
  };
  // K2 — the Operator's remediation catalog (fake) + in-memory proposal store.
  const remediation = new FakeRemediation();
  registerRemediation(remediation);
  registerRemediationProposalStore(new InMemoryRemediationProposalStore());
  // audit-pipeline Phase 2 — the audit channel, recording.
  const audit = new FakeAuditEmitter();
  registerAuditEmitter(audit);
  // The Dashboard's signal (stage 3, 6b), registered before the stores that
  // send it.
  const placeEventWarnings: string[] = [];
  const workSignal = new FakeWorkSignal();
  registerWorkSignal(workSignal);
  registerPlaceEvents(new PlaceEventHub());
  workSignal.listener = (signal) =>
    getRequestSignals().subject(
      signal.customerId,
      signal.subject,
      signal.created === true,
      EVERYONE,
    );
  registerRequestSignals(
    new RequestPlaceEvents({
      requestId: async (customerId, id) =>
        (await getFeatureLinkStore().getAreas(customerId, id))?.requestId ?? id,
      store: () => workItems,
      events: getPlaceEvents,
      workItemOfIntake: async (intakeId) => {
        const intake = await getIntakeStoreForPlaceEvents().get(intakeId);
        return intake?.workItemId ?? null;
      },
      warn: (message) => {
        placeEventWarnings.push(message);
      },
    }),
  );

  // Work items (_plans/initiatives-and-epics/detailed-design-stage1.md).
  // A work item's files, as the api links them in the save (2.4).
  const workItems = new FakeWorkItemStore(fakeAttachmentLinks());
  registerWorkItemStore(workItems);
  // Its published ports (stage 2, chunk 4d), over the fake store as the api
  // wires them over Prisma.
  registerWorkItemReader(new WorkItemReaderService());
  registerWorkItemNoteStore(
    new FakeWorkItemNoteStore(async (id) => {
      const owner = await workItems.ownerOf(id);
      return owner?.customerId ?? null;
    }),
  );
  registerForwardedQuestionStore(
    new FakeForwardedQuestionStore(async (id) => {
      const owner = await workItems.ownerOf(id);
      return owner?.customerId ?? null;
    }),
  );
  registerForwardedQuestions(
    new WorkItemForwardedQuestions({
      store: getForwardedQuestionStore,
      changed: (customerId, id) => signalRequest(customerId, id),
    }),
  );
  registerRecordedAuthors(new RecordedAuthorResolver(getAuthorPeople));
  registerWorkItemFiles(
    new WorkItemFilesService({
      store: () => workItems,
      attachments: getAttachments,
      changed: (customerId, id) => signalRequest(customerId, id),
    }),
  );
  registerRequestWrites(
    new WorkItemRequestWrites({
      files: getWorkItemFiles,
      store: () => workItems,
      notes: getWorkItemNoteStore,
      attachments: getAttachments,
      authors: getRecordedAuthors,
      putAfter: (customerId, id, afterId, by) =>
        putRequestAfter(customerId, id, afterId, null, by, EVERYONE),
      changed: (customerId, id) => signalRequest(customerId, id),
    }),
  );
  registerWorkItemCompletion(new GuardedWorkItemCompletion());
  registerWorkStatus(new FactsWorkStatus({ facts: workFactsOf, names: namesOf }));
  registerRequestReads(
    new WorkItemRequestReads({
      store: () => workItems,
      notes: getWorkItemNoteStore,
      attachments: getAttachments,
      authors: getRecordedAuthors,
    }),
  );
  registerWorkItemChangeRequests(new WorkItemChangeRequestsService());
  registerWorkItemCreator(new WorkItemCreatorService());
  const proposals = new FakeWorkItemProposalStore();
  registerWorkItemProposals(
    new WorkItemProposalsService({
      store: proposals,
      linkOf: (id) => `http://web.test/work-item-proposals/${id}`,
      fileWork: fileProposedWork,
    }),
  );
  const approvals = new InMemoryApprovalRequests();
  registerApprovalService(
    new ApprovalService({
      store: approvals,
      linkOf: (id) => `http://web.test/approvals/${id}`,
      holder: 'test',
    }),
  );
  // Next actions (_docs/features/next-actions.md): every subject the api registers, on the fakes.
  registerNextActions(nextActionsService());
  // The agent interface's act tools (_plans/change-request-agent-interface.md, 3.4), as wiring does.
  registerActExecutors();
  // The work tracking agent interface's (_plans/work-tracking-agent-interface.md, 1.3), as wiring does.
  registerWorkActExecutors();
  // The `rogo` toolset's acts as conversation cards (_plans/cr-assist-all-tools.md), as wiring does.
  registerBotCardExecutors();
  // The toolset catalog the four HTTP MCPs serve (_plans/mvp-rework/11-rogo-toolsets.md, R3), as
  // wiring does.
  registerCrToolset();
  registerWorkToolset();
  registerEditorTools(EDITOR_TOOLS);
  registerBotToolsets();
  registerProductActExecutors();
  registerProductToolset(repositoryQuestionTools());
  registerSiteAskReads(siteAskReads);
  const siteMessages = new FakeSiteMessageLedger();
  registerSiteMessageLedger(siteMessages);
  siteDocuments.renderer = new FakeDocumentRenderer();
  registerDocumentRenderer(siteDocuments.renderer);
  registerSiteFiles(
    siteFilesFromPorts((conversation, name, content) => {
      siteFolderFiles.push({ conversationId: conversation.id, name, content });
      return Promise.resolve(name);
    }),
  );
  registerSiteConversations(siteConversationsFromPorts());
  const conversationImages = new FakeConversationImageFiles();
  registerConversationImageFiles(conversationImages);
  // The answer blocks' reads (model-step-tools 10.1), as wiring does.
  registerAnswerReads(catalogReadsFor);
  const signalOutbox = new InMemorySignalOutbox();
  registerSignalOutbox(signalOutbox);
  const attachments = new FakeAttachmentStore();
  registerArchiveReader(new FakeArchiveReader());
  registerAttachmentContent(new AttachmentContent(new FakeArchiveReader()));
  registerAttachmentAccess(
    new AttachmentAccessService({
      attachments: getAttachments,
      owners: getAttachmentOwners,
      subjects: getSubjectCustomers,
    }),
  );
  registerAttachments(
    new AttachmentsService({
      store: attachments,
      archives: new FakeArchiveReader(),
      retentionHours: 24,
    }),
  );
  const systems = new FakeSystemStore();
  registerSystemStore(systems);
  registerActors(new ActorResolver(systems, people));
  if (people) registerPeopleStore(people);
  registerAuthorPeople(people ? new StoredAuthorPeople(people) : new NoAuthorPeople());
  const sites = new FakeSiteStore();
  registerSiteStore(sites);
  registerSiteSettingsStore(new FakeSiteSettingsStore());
  const siteTokens = new FakeAccessTokens();
  const allowList = new FakeAccessAllowList();
  if (people)
    registerSitePeople(
      new SitePeople({
        sites,
        people,
        allowList,
        directory: {
          placeOf: (kind, id) => getOrgDirectory().placeOf(kind, id),
          products: (customerId) => getOrgDirectory().products(customerId),
        },
      }),
    );
  // Every signed-in person everything, as wiring does until `_plans/authorization` lands; a spec
  // that means a narrower person registers `FakeGrants` over it.
  if (people) {
    const callers = new SiteCallerResolver({
      sites,
      tokens: siteTokens,
      people,
      directory: { placeOf: (kind, id) => getOrgDirectory().placeOf(kind, id) },
    });
    registerSiteCallers(callers);
    registerGrants(new SiteGrants(new StoredGrants(people), callers));
  } else registerGrants(new EveryoneGrants());
  // Whose a call's subject is, as wiring registers it (12-authorize-by-permissions, B2).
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
  const orgDirectory = new FakeOrgDirectory(orgTreeOf(store));
  registerOrgDirectory(orgDirectory);
  registerOrgWrites(new InMemoryOrgWrites(store));
  registerOrgSetup(new InMemoryOrgSetup(store));
  registerPersonPreferences(new InMemoryPersonPreferences());
  registerFunctionalAreaCatalog(new FunctionalAreaCatalog(getFunctionalAreaStore));
  registerRepositoryFunctionalAreas(new RepositoryFunctionalAreasService(getFunctionalAreaStore));
  registerWorkItemOrders(new WorkItemOrdersService());
  registerWorkItemEdits(new WorkItemEditsService());
  // Stage 3 (6a) — PipelineView over the store's facts, as the api wires it
  // over Prisma: the gateway's summaries and the CR page read it.
  registerPipelineView(inMemoryPipelineView(store));
  registerCustomerReleaseStore(new FakeCustomerReleaseStore());
  const customerReleases = new CustomerReleases({
    store: getCustomerReleaseStore,
    git: () => git,
    merges: () =>
      new PipelineChangeMerges({ facts: new FakePipelineFacts(store), states: () => crProjection }),
    marked: releaseAnnouncer({
      changesOf: async (repositoryId, limit) => {
        const page = await getChangeRequestService().list({ repositoryIds: [repositoryId], limit });
        return page.data.map((change) => change.id);
      },
      changed: (ids) => getRequestSignals().changes(ids, EVERYONE),
      warn: (message) => {
        placeEventWarnings.push(message);
      },
    }),
  });
  customerReleases.registerSource(OPERATOR_RELEASE_SOURCE);
  customerReleases.registerSource(GITHUB_RELEASE_SOURCE);
  registerCustomerReleases(customerReleases);
  registerCustomerReleaseAnswers(customerReleases);
  // `recover_cr`'s operation and the worker restart request it records (plan 4.4).
  registerWorkerRestart(new FakeWorkerRestart());
  registerCrRecovery(inMemoryCrRecovery(store));
  const changeRequestGateway = new CoreChangeRequestGateway({
    warn: () => {
      // Best-effort writes; a spec reads the fakes.
    },
  });
  registerChangeRequestGateway(changeRequestGateway);
  // Stage 3 (6b, 6c) — what change request intake and work items publish for
  // the Dashboard, and the Dashboard's service over them, as the api wires it.
  registerIntakesInFlight(new IntakesInFlightService());
  // The agent interface's intake tools (4.8), over whichever IntakeService a spec wires.
  registerIntakeActions(new ServiceIntakeActions());
  registerWorkItemsInFlight(new WorkItemsInFlightService());
  // Stage 4 (10) — capabilities over the fake store, the org directory and the
  // functional area store, as the api wires them over Prisma.
  const capabilityStore = new FakeCapabilityStore();
  const capabilities = new CapabilityService({
    store: capabilityStore,
    org: orgDirectory,
    tree: async (repositoryId) => {
      const map = await getFunctionalAreaStore().get(repositoryId);
      return map === null ? null : areaTreeOf(map);
    },
  });
  registerCapabilityService(capabilities);
  registerCapabilityMap(capabilities);
  registerInFlightService(
    new InFlightService({
      pipeline: getPipelineView(),
      capabilities,
      intakes: getIntakesInFlight(),
      workItems: getWorkItemsInFlight(),
      org: orgDirectory,
      areaMaps: {
        get: async (repositoryId) => {
          const map = await getFunctionalAreaStore().get(repositoryId);
          return map === null ? null : areaTreeOf(map);
        },
      },
      // Uncached: a spec that registers a failing check sees it at once.
      systemStatus: () => buildSystemStatusReport('test'),
      now: () => new Date(),
      settings: { doneWindowMs: 86_400_000, waitLateMs: 86_400_000, waitOverdueMs: 259_200_000 },
    }),
  );
  // Stage 4 (7c, 8) — what the Dispatcher reads of the Dashboard, and the
  // Dispatcher over the fakes, as the api wires it. Acting takes no lock here:
  // one process, and the start's claim still holds.
  const inFlight = getInFlightService();
  registerWorkInFlight(inFlight);
  registerInFlightItems(new ServiceInFlightItems(inFlight));
  registerFinishedActivities(
    new PipelineFinishedActivities({
      facts: new FakePipelineFacts(store),
      states: () => crProjection,
    }),
  );
  registerRequestProgress(
    new ProductProgress({
      inFlight: (customerId) => inFlight.snapshot(customerId, EVERYONE),
      finished: getFinishedActivities,
      releases: getCustomerReleaseAnswers,
      changedAreas: (ids) => getPipelineView().changedAreas(ids),
      repositories: (customerId) => getOrgDirectory().repositoriesOfCustomer(customerId),
      verdictOf: (customerId, intakeId) =>
        getIntakeActions()
          .read(intakeId, customerId)
          .then((intake) => intake.verdict),
    }),
  );
  const baseMoves = new FakeBaseMoves();
  registerBaseMoves(baseMoves);
  // The switch's override is the fake overrides' (settings-registry 6.1), as Postgres writes
  // it beside the switch: the settings page reads it back.
  const settingOverrides = new FakeSettingOverrides();
  registerSettingOverrides(settingOverrides);
  const dispatchStore = new FakeDispatchStore(undefined, {
    onActs: (customer, acts, by) => {
      const at = { level: 'customer', id: customer } as const;
      return acts === null
        ? settingOverrides.reset(DISPATCH_ACTS.key, at, by)
        : settingOverrides.set(DISPATCH_ACTS.key, at, acts, by);
    },
  });
  registerDispatchStore(dispatchStore);
  const dispatcherControl = new FakeDispatcherControl();
  registerDispatcherControl(dispatcherControl);
  const startAdmission = new FakeStartAdmission({
    pipeline: getPipelineView(),
    workItems: getWorkItemsInFlight(),
    decision: async (repositoryId) => {
      const value = await getSettings().get(DISPATCH_DECISION, {
        level: 'repository',
        id: repositoryId,
      });
      return value === 'degree' || value === 'shadow' ? value : 'hold';
    },
    store,
    org: orgDirectory,
    dispatch: dispatchStore,
    capabilities,
    areaMap: (repositoryId) => getFunctionalAreaStore().get(repositoryId),
    claim: (changeRequestId, by, stopAfter, source) =>
      getChangeRequestService().claimStart(changeRequestId, by, stopAfter, source),
    // The stop a start is given (_plans/mvp-rework/10-cr-orchestration.md), at its repository.
    stopAfter: async (repositoryId) =>
      stopSettingOf(
        await getSettings().get(DISPATCH_STOP_AFTER, { level: 'repository', id: repositoryId }),
      ),
  });
  registerStartAdmission(startAdmission);
  const dispatch = new DispatchService({
    work: inFlight,
    baseMoves,
    // The customer's capabilities (chunk 10): none unless a spec makes one.
    capabilities,
    store: dispatchStore,
    gateway: changeRequestGateway,
    org: orgDirectory,
    signal: workSignal,
    starter: getWorkItemChangeRequests(),
    control: dispatcherControl,
    // Each repository's stop and implementation cap (_plans/mvp-rework/10-cr-orchestration.md),
    // through the settings a spec sets.
    repositorySettings: async (repositoryId) => {
      const at = { level: 'repository' as const, id: repositoryId };
      return {
        stopAfter: stopSettingOf(await getSettings().get(DISPATCH_STOP_AFTER, at)),
        maxImplementing: await getSettings().get(DISPATCH_MAX_IMPLEMENTING, at),
        decision: (await getSettings().get(DISPATCH_DECISION, at)) as 'hold' | 'shadow' | 'degree',
      };
    },
    withActingLock: (_customerId, act) => act(),
    now: () => new Date(),
    settings: {
      judgeMaxPerDay: 50,
      judgeRetryMs: 900_000,
      maxStartsPerHour: 10,
      actedWindowMs: 86_400_000,
      checkFetchMs: 5000,
      fetchMs: 60_000,
    },
    warn: () => {
      // A spec reads what the Dispatcher's store kept.
    },
  });
  registerDispatchService(dispatch);
  const model = new FakeModelCompletion();
  registerModelCompletion(model);
  const askLog = new FakeAskLog();
  registerAskLog(askLog);
  configureAsk({ defaultModel: 'fake/model', timeoutMs: 2000, captureContent: false });
  const modelUses = new FakeModelUses();
  registerModelUses(modelUses);
  const settings = new FakeSettings({ store: settingOverrides });
  registerSettings(settings);
  const product = testProduct(
    orgDirectory,
    getAttachments(),
    {
      workItem: async (id) => (await workItems.ownerOf(id))?.customerId ?? null,
      conversation: async (id) => (await getConversationStore().get(id))?.customerId ?? null,
    },
    settings,
  );
  const tickets = testTicketBoards(orgDirectory, systems);

  // The settings page saves the switch through the Dispatcher, as the api wires it.
  settings.registerWriter(DISPATCH_ACTS.key, {
    set: (at, value, by) => dispatch.setActs(at.id ?? '', value === true, by),
    reset: (at, by) => dispatch.setActs(at.id ?? '', null, by),
  });
  const frozenSettings = new FakeFrozenSettings({
    changeRequestExists: (id) => store.changeRequests.has(id),
  });
  registerFrozenSettings(frozenSettings);
  const decisionLog = new FakeDecisionLog();
  registerDecisionLog(decisionLog);
  registerDecisionModel(new NullDecisionModel());
  // Park triage's reads (_plans/jev/jev-pilots-implementation.md 4.1): through the ports above.
  registerParkFacts(new FakeParkFacts());

  seed(store);
  const intake = wireCrIntake(
    [...store.repositories.values()].map((repository) => ({
      id: repository.id,
      name: repository.name,
    })),
    workSignal,
  );
  const targetChat = wireTargetChat(intake.sessions);
  // An act's card in a conversation (11-rogo-toolsets A3), as wiring registers it.
  const cards = new ConversationApprovalCardsService({
    host: () => intake.sessions,
    conversations: getConversations,
    approvals: getApprovalService,
    logger: pino({ level: 'silent' }),
  });
  registerConversationApprovalCards(cards);
  getApprovalService().onSettled((request) => cards.settled(request));
  // Ask (intake-reruns-and-ask-about-intake Phases 4 and 6), its three starts, as wiring registers them.
  const askStarts = new AskStarts([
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
      customersOf: (by) =>
        askableCustomers(by, getOrgDirectory(), getConversationAccess(), EVERYONE),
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
    }),
  ]);
  const ask = new AskService({
    sitePrimer: sitePrimerFromPorts((events) =>
      filesOf(events).map(({ name, format, version }) => ({ name, format, version })),
    ),
    productCode: (customerId, productId) =>
      productCode(
        getOrgDirectory(),
        getRepositoryFunctionalAreas(),
        customerId,
        productId,
        EVERYONE,
      ),
    store: getConversationStore,
    host: () => intake.sessions,
    access: getConversationAccess,
    starts: askStarts,
    agentFor: async (customerId) =>
      (await resolveAgentForCustomer(ASSIST_ACTIVITY, customerId))?.agentId ?? null,
    agentOf: (agentId) => getAgentService().findById(agentId),
    folderOf: (id) => Promise.resolve(`/fake/assist/${id}`),
    deliver: (key, input) => getConversations().deliver(key, input),
    logger: pino({ level: 'silent' }),
  });
  registerAskService(ask);
  registerConversationPurpose(buildAssistPurpose(ask));

  const express = buildExpressApp({ authMiddleware: testAuthMiddleware });
  // On 127.0.0.1 before it returns: test/_helpers/loopback.ts says why.
  const app = onLoopback(express);
  return {
    app,
    store,
    product,
    tickets,
    functionalAreaLists,
    agentSessions,
    flightRecorder,
    agentTraces,
    remediation,
    audit,
    textCompletion,
    seedStore,
    seedScenarios,
    seedFingerprints,
    workItems,
    proposals,
    approvals,
    signalOutbox,
    attachments,
    orgDirectory,
    sites,
    conversationImages,
    siteTokens,
    allowList,
    changeRequestGateway,
    model,
    askLog,
    modelUses,
    decisionLog,
    settingOverrides,
    settings,
    frozenSettings,
    intake,
    workSignal,
    placeEventWarnings,
    baseMoves,
    dispatchStore,
    dispatch,
    dispatcherControl,
    startAdmission,
    capabilityStore,
    capabilities,
    systems,
    subscriptions,
    planRequests,
    modelRates,
    targetChats: targetChat.store,
    targetChatFolders: targetChat.folders,
  };
}

// The org directory's tree as a live view of the in-memory store, so an org
// row a spec adds through the org routes is one the directory knows. Products,
// projects and repositories keep their `isActive`: the directory leaves the
// inactive ones out of what it offers and keeps them in what it owns.
function active<T extends { isActive: boolean }>(rows: Iterable<T>): T[] {
  return [...rows].filter((row) => row.isActive);
}

function orgTreeOf(store: InMemoryStore): FakeOrgTree {
  return {
    get clients() {
      return active(store.clients.values()).map(({ id, name }) => ({ id, name }));
    },
    get customers() {
      return active(store.customers.values()).map(({ id, clientId, name }) => ({
        id,
        clientId,
        name,
      }));
    },
    get products() {
      const projects = [...store.projects.values()];
      return [...store.products.values()].map(({ id, customerId, name, isActive }) => ({
        id,
        customerId,
        name,
        isActive,
        projects: projects
          .filter((project) => project.productId === id)
          .map((project) => ({
            id: project.id,
            productId: id,
            name: project.name,
            version: project.version ?? 1,
            isActive: project.isActive,
          })),
      }));
    },
    get repositories() {
      return [...store.repositories.values()].map(
        ({ id, projectId, name, defaultBranch, isActive }) => ({
          id,
          projectId,
          name,
          defaultBranch,
          isActive,
        }),
      );
    },
  };
}

const seedDirs: string[] = [];

export function resetAllPorts(): void {
  resetCompletionWorkspaceFactory();
  resetTestProduct();
  resetTestTicketBoards();
  resetPersonPreferences();
  resetOrgWrites();
  resetOrgSetup();
  resetAskWorkspace();
  closeLoopbackServers();
  resetNextActions();
  resetStructuredContracts();
  // system-processing-status — the fakes register NO readiness checks, so every
  // other spec sees an empty registry and an `operational` system. A spec that
  // registers one must not leak it, hence the reset AND the cache drop.
  resetReadinessChecks();
  invalidateSystemStatus();
  resetClientService();
  resetCustomerService();
  resetProductService();
  resetProjectService();
  resetRepositoryService();
  resetAgentService();
  resetProviderRegistry();
  resetProviderProbe();
  resetProviderAdmin();
  resetSubscriptionStore();
  resetPlanMonths();
  resetModelRates();
  resetSubscriptionLogins();
  resetSubscriptionUsageProbes();
  resetProviderDiscovery();
  resetProviderPresets();
  resetActivityCatalog();
  resetCrRunTools();
  resetActivityAssignmentService();
  resetEffectiveAgentResolver();
  resetUserSessionLaunchers();
  resetAssurancePinResolver();
  resetAuditEmitter();
  resetGitAuthProvider();
  resetGitService();
  resetDevUnixAccountService();
  resetChangeRequestService();
  resetSessionTracker();
  resetActivityHeartbeat();
  resetContextGatherer();
  resetCoChangeIndex();
  resetPriorOutputReader();
  resetActivityRecordRepository();
  resetCrLogSource();
  resetCrAttemptReader();
  resetCrTiming();
  resetRedoRequests();
  resetCustomerReleaseStore();
  resetFinishedActivities();
  resetRequestProgress();
  resetPlaceEvents();
  resetRequestSignals();
  resetRequestWrites();
  resetCustomerReleases();
  resetCustomerReleaseAnswers();
  resetRestartCloser();
  resetRecordPlacement();
  resetRunHistory();
  resetPreviewLeaseStore();
  resetSessionLeaseStore();
  resetSessionAnchors();
  resetRunInterventions();
  resetReviewFollowUps();
  resetBaseConflicts();
  resetSeedService();
  resetTextCompletion();
  for (const dir of seedDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  resetDecisionMemory();
  resetDocumentCatalog();
  resetPromptResolver();
  resetAgentFactory();
  resetActivityExecutor();
  resetArtifactPersister();
  resetProducedDocumentRepository();
  resetCrDocumentRetention();
  resetCrFolderExport();
  resetRequestFiles();
  resetCrControlInputs();
  resetStepCommentService();
  resetWorkflowDefinitionService();
  resetPhaseService();
  resetPhaseSynthesizer();
  resetPlanFileStore();
  resetEventPublisher();
  resetCrChangeNotifier();
  resetCrStateProjection();
  resetCrStateReader();
  resetCrEvidence();
  resetScopeContextResolver();
  resetWorkflowEngine();
  resetEventLogRepository();
  resetAgentSessionLog();
  resetAgentTraceRepository();
  resetRealtimeBroadcaster();
  resetCrSnapshotService();
  resetInteractiveTicketService();
  resetNotificationService();
  resetAgentSessionService();
  // The base conversation (02, A3): a spec that wires it must not leak it into the next.
  resetConversations();
  resetConversationAccess();
  resetConversationCallers();
  resetConversationToolsets();
  resetSiteAskReads();
  resetSiteMessageLedger();
  resetSiteConversations();
  resetSiteFiles();
  resetDocumentRenderer();
  siteFolderFiles.length = 0;
  resetConversationImageFiles();
  // The toolset catalog `buildTestApp` registers (11 R3): a unit spec of the same worker that
  // registers its own sees only its own.
  resetToolsets();
  // The workspace (chats-read-code 1.2): the harness registers none; a spec that does resets here.
  resetConversationWorkspaces();
  resetConversationApprovalCards();
  resetAskService();
  resetConversationStore();
  resetConversationPurposes();
  resetConversationRoom();
  resetSessionHost();
  // A run's asks of the person (05-asking-the-person): a spec that wires them must not leak them.
  resetPersonAskStore();
  resetCrStore();
  resetFunctionalAreaListStore();
  resetPersonAskService();
  resetAskJudge();
  resetChatHolds();
  resetFlightRecorder();
  resetRemediation();
  resetRemediationProposalStore();
  resetWorkItemStore();
  resetWorkItemReader();
  resetWorkItemChangeRequests();
  resetWorkItemCreator();
  resetWorkItemProposals();
  resetApprovalService();
  resetApprovalExecutors();
  resetSignalOutbox();
  resetAttachments();
  resetArchiveReader();
  resetAttachmentContent();
  resetAttachmentAccess();
  resetWorkItemFiles();
  resetSystemStore();
  resetActors();
  resetGrants();
  resetPeopleStore();
  resetSiteStore();
  resetSiteSettingsStore();
  resetAuthorPeople();
  resetRecordedAuthors();
  resetRequestReads();
  resetWorkItemCompletion();
  resetWorkStatus();
  resetWorkItemNoteStore();
  resetForwardedQuestionStore();
  resetForwardedQuestions();
  resetSiteCallers();
  resetSitePeople();
  resetSubjectCustomers();
  resetOrgDirectory();
  resetWorkSignal();
  resetChangeRequestGateway();
  resetPipelineView();
  resetCrRecovery();
  resetWorkerRestart();
  resetIntakesInFlight();
  resetIntakeActions();
  resetWorkItemsInFlight();
  resetInFlightService();
  resetWorkInFlight();
  resetInFlightItems();
  resetBaseMoves();
  resetDispatchStore();
  resetDispatcherControl();
  resetStartAdmission();
  resetDispatchService();
  resetCapabilityService();
  resetCapabilityMap();
  resetFunctionalAreaStore();
  resetFunctionalAreaCatalog();
  resetRepositoryFunctionalAreas();
  resetWorkItemOrders();
  resetWorkItemEdits();
  resetModelCompletion();
  resetAskLog();
  resetModelUses();
  resetSettingOverrides();
  resetSettings();
  resetFrozenSettings();
  resetDecisionLog();
  resetDecisionModel();
  resetParkFacts();
  // Its session host and join rules go with the intake's.
  resetCrIntake();
  resetTargetChatService();
  resetChatTargets();
}

// ── Seeder ───────────────────────────────────────────────────────────────────

// Mirrors the Phase 1 seed: one Client → Customer → Product → Project →
// Repository; one Null agent; 33 activities; one global activity-agent
// assignment per activity pointing at the Null agent.
function seed(store: InMemoryStore): void {
  const now = new Date('2026-05-26T00:00:00.000Z');

  const clientId = fakeUuid();
  store.clients.set(clientId, {
    id: clientId,
    name: 'Test Client',
    description: null,
    settings: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });

  const customerId = fakeUuid();
  store.customers.set(customerId, {
    id: customerId,
    clientId,
    name: 'Test Customer',
    description: null,
    settings: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });

  const productId = fakeUuid();
  store.products.set(productId, {
    id: productId,
    customerId,
    name: 'Test Product',
    description: null,
    settings: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });

  const projectId = fakeUuid();
  store.projects.set(projectId, {
    id: projectId,
    productId,
    name: 'Test Project',
    description: null,
    settings: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });

  const repositoryId = fakeUuid();
  store.repositories.set(repositoryId, {
    id: repositoryId,
    projectId,
    name: 'Test Repository',
    description: null,
    repoUrl: 'https://example.com/test.git',
    defaultBranch: 'develop',
    clonePath: null,
    settings: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });

  const nullAgentId = fakeUuid();
  store.agents.set(nullAgentId, {
    id: nullAgentId,
    name: 'Null Agent',
    description: 'Auto-approve / passthrough agent',
    type: 'null',
    // Not model-backed, so it has no lineage to declare.
    family: null,
    harness: 'none',
    model: null,
    mode: null,
    effort: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: null,
    contextWindow: null,
    // A structured activity on the Null agent produces its canned payload for
    // THIS scenario, and refuses to guess one — so the fixture states it, the
    // same way the seed does.
    configuration: { parameters: { nullScenario: 'full' } },
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });

  // Phase 9 — the two human-loop agents, available for scoped assignment in
  // tests (P9-D19). Fixed ids (not fakeUuid) so the sequential counter — and
  // every TEST_IDS reference downstream — stays stable.
  store.agents.set('00000000-0000-4000-8000-000000000030', {
    id: '00000000-0000-4000-8000-000000000030',
    name: 'claude-code-interactive',
    description: 'Claude Code session Rogo starts and hosts; the person answers in the Rogo UI.',
    type: 'model',
    family: 'anthropic',
    harness: 'claude_code',
    model: 'claude-sonnet-5',
    mode: 'auto_session',
    effort: null,
    maxBudgetUsd: 10,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: 'subscription',
    contextWindow: null,
    configuration: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  store.agents.set('00000000-0000-4000-8000-000000000031', {
    id: '00000000-0000-4000-8000-000000000031',
    name: 'human',
    description: 'A person performs the activity and resolves the ticket in the UI.',
    type: 'human',
    family: null,
    harness: 'none',
    model: null,
    mode: null,
    effort: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: null,
    contextWindow: null,
    configuration: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });

  for (const [i, activityType] of SEEDED_ACTIVITIES.entries()) {
    store.activities.set(activityType, {
      activityType,
      displayName: activityType.replaceAll('_', ' '),
      description: null,
      mode: 'agent',
      role: 'agent',
      structuredContract: null,
      outputShape: 'document',
      contextRequirements: (TEST_CONTEXT_REQUIREMENTS.get(activityType) ?? []) as unknown as Record<
        string,
        unknown
      >,
      promptTemplatePath: `_docs/prompts/${activityType}.md`,
      sortOrder: i,
      isActive: true,
      createdAt: now,
    });

    const id = fakeUuid();
    store.activityAgents.set(id, {
      id,
      activityType,
      agentId: nullAgentId,
      scopeLevel: 'global',
      scopeId: null,
      assuranceLevel: null,
      source: 'operator',
      clientId: null,
      customerId: null,
      repositoryId: null,
      changeRequestId: null,
      panelMemberIds: [],
      createdAt: now,
      updatedAt: now,
    });
  }
}

export const SEEDED_ACTIVITIES = [
  'solution_architect',
  'design_review',
  'design_review_l1',
  'design_review_l2',
  'design_review_l3',
  'design_review_security',
  'design_review_ops',
  'design_review_cost',
  'release_planner',
  'plan_review',
  'plan_review_l1',
  'plan_review_l2',
  'plan_review_l3',
  'phase_planner',
  'developer',
  'code_review',
  'code_review_l1',
  'code_review_l2',
  'code_review_l3',
  'cr_reviewer',
  'cr_closer',
  'phase_committer',
  'phase_closer',
  'local_verification',
  // The repository's checks on the base (early-lint-and-lint-limits Phase 4).
  'base_verification',
  'remote_ci',
  'preview_deploy',
  'request_intake',
  // Change request intake (stage 2, chunk 4e).
  'cr_intake',
  // Run analysis (_plans/cr-retro/run-analysis-service.md, 6.6, 7.1).
  'run_analysis',
  'run_conversation',
  // Target chat (_plans/target-chat-and-attachments.md, 3.3).
  'target_chat',
  // The judge of a run's ask of the person (_plans/mvp-rework/05-asking-the-person.md).
  'ask_judge',
  'design_triage',
  'planning_triage',
  'requirements_capture',
  'requirements_review',
  'risk_analysis',
  'security_review',
  'documentation_writer',
  'documentation_review',
  'test_planner',
  'test_writer',
  'test_review',
  'integration_designer',
  'integration_review',
  'data_modeler',
  'data_review',
  'ux_designer',
  'ux_review',
  'performance_review',
  'accessibility_review',
  'release_notes_writer',
  'deployment_planner',
  'rollback_planner',
  'observability_planner',
  // A merge conflict's proposals (_plans/merge-conflict-with-main.md, 2.1). Last, so every id
  // the harness mints before a spec runs stays as it was.
  'merge_resolution',
  // The doer's answers to a reviewer's questions (_plans/design-review-convergence.md, 8.4). After
  // the rest, for the same reason.
  'answer_review_questions',
  // The detailed design (_plans/mvp-rework/07-design-split.md). After the rest, for the same reason.
  'detailed_design',
  'detailed_design_review_l1',
  'detailed_design_review_l2',
  'detailed_design_review_l3',
  // Ask (_plans/intake-reruns-and-ask-about-intake.md, 4.4), which replaced the CR assistant's
  // `cr_assist` (_plans/mvp-rework/11-rogo-toolsets.md, A4) — intended change. After the rest, for
  // the same reason.
  'assist',
  'test_determination',
] as const;

export const TEST_IDS = {
  // Stable references to seeded ids. Counter starts at 0; seed inserts in
  // this order: client, customer, product, project, repository, null-agent.
  clientId: '00000000-0000-4000-8000-000000000001',
  customerId: '00000000-0000-4000-8000-000000000002',
  productId: '00000000-0000-4000-8000-000000000003',
  projectId: '00000000-0000-4000-8000-000000000004',
  repositoryId: '00000000-0000-4000-8000-000000000005',
  nullAgentId: '00000000-0000-4000-8000-000000000006',
  // Phase 6 — the definition ids are the code's, not seeded UUIDs.
  crWorkflowDefId: 'default-cr',
  phaseWorkflowDefId: 'default-phase',
} as const;

// The CR's recorded branch for a spec that needs it as a string — the fake
// service always records one at create, so null here is a broken fixture.
export function recordedBranch(cr: { id: string; featureBranchName: string | null }): string {
  if (cr.featureBranchName === null) throw new Error(`CR ${cr.id} has no feature branch`);
  return cr.featureBranchName;
}

// A CR put in place the way every CR is made from stage 2's chunk 4c: through
// the gateway, with the Null intake's minimal result. A draft with no branch
// unless `status` moves it on (the row only — nothing runs).
export async function seedChangeRequest(
  h: TestHarness,
  input: {
    repositoryId?: string;
    title?: string;
    requirements?: string;
    status?: string;
    prUrl?: string;
  } = {},
): Promise<{ id: string; number: number; repositoryId: string }> {
  const created = await h.changeRequestGateway.createWithIntake({
    repositoryId: input.repositoryId ?? TEST_IDS.repositoryId,
    title: input.title ?? 'A seeded change request',
    requirements: input.requirements ?? 'Seeded for a spec.',
    areaIds: [],
    intakeResult: nullRequestIntakePayload('minimal'),
    origin: { feature: 'spec', id: randomUUID(), key: 'C1' },
    createdBy: null,
  });
  const crs = getChangeRequestService();
  if (input.status !== undefined) await setCrFixtureStatus(h.store, created.id, input.status);
  if (input.prUrl !== undefined) await crs.setPrUrl(created.id, input.prUrl);
  return { id: created.id, number: created.number, repositoryId: created.repositoryId };
}
