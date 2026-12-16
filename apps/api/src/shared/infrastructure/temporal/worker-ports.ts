import {
  getAskSandboxExecution,
  type IAskFormatter,
  type IAskSandbox,
} from '../../../change-requests/core/ports/AskWorkspace.port.js';
import {
  getBaseConflicts,
  type IBaseConflicts,
} from '../../../change-requests/core/ports/BaseConflicts.port.js';
import {
  getCrStateReader,
  type ICrStateReader,
} from '../../../change-requests/core/ports/CrStateReader.port.js';
import { getCrStore, type ICrStore } from '../../../change-requests/core/ports/CrStore.port.js';
import {
  getProducedDocumentRepository,
  type IProducedDocumentRepository,
} from '../../../change-requests/core/ports/ProducedDocumentRepository.port.js';
import {
  getRunInterventions,
  type IRunInterventions,
} from '../../../change-requests/core/ports/RunInterventions.port.js';
import {
  getVerificationRunner,
  type IVerificationRunner,
} from '../../../change-requests/core/ports/VerificationRunner.port.js';
import {
  getFrozenSettings,
  type IFrozenSettings,
} from '../../../platform/core/ports/FrozenSettings.port.js';
// The ports the Temporal activities run on — a plain object, built once by
// the composition root (`wireWorkerPorts()`) and closed over by
// `createActivities(ports)`. Activities never reach the process-wide port
// registry (a depcruise rule forbids the getters under `temporal/activities/`),
// so what an activity may touch is exactly this type — and it has NO
// `IAgentSessionService` member: live interactive sessions exist only in the
// api process (architecture-review Phase 4). An activity that wants one
// cannot typecheck, which is the enforcement.

import type { IAgentService } from '../../../agent-execution/core/ports/AgentService.port.js';
import { getAgentService } from '../../../agent-execution/core/ports/AgentService.port.js';
import type { IEffectiveAgentResolver } from '../../../agent-execution/core/ports/EffectiveAgentResolver.port.js';
import { getEffectiveAgentResolver } from '../../../agent-execution/core/ports/EffectiveAgentResolver.port.js';
import type { IInteractiveTicketService } from '../../../agent-execution/core/ports/InteractiveTicketService.port.js';
import { getInteractiveTicketService } from '../../../agent-execution/core/ports/InteractiveTicketService.port.js';
import {
  getSessionAnchors,
  type ISessionAnchors,
} from '../../../agent-execution/core/ports/SessionAnchors.port.js';
import type { IActivityExecutor } from '../../../change-requests/core/ports/ActivityExecutor.port.js';
import { getActivityExecutor } from '../../../change-requests/core/ports/ActivityExecutor.port.js';
import type { IActivityRecordRepository } from '../../../change-requests/core/ports/ActivityRecordRepository.port.js';
import { getActivityRecordRepository } from '../../../change-requests/core/ports/ActivityRecordRepository.port.js';
import type { IArtifactPersister } from '../../../change-requests/core/ports/ArtifactPersister.port.js';
import { getArtifactPersister } from '../../../change-requests/core/ports/ArtifactPersister.port.js';
import type { IChangeRequestService } from '../../../change-requests/core/ports/ChangeRequestService.port.js';
import { getChangeRequestService } from '../../../change-requests/core/ports/ChangeRequestService.port.js';
import type { ICrChangeNotifier } from '../../../change-requests/core/ports/CrChangeNotifier.port.js';
import { getCrChangeNotifier } from '../../../change-requests/core/ports/CrChangeNotifier.port.js';
import {
  getCrControlInputs,
  type ICrControlInputs,
} from '../../../change-requests/core/ports/CrControlInputs.port.js';
import {
  getCrDocumentRetention,
  type ICrDocumentRetention,
} from '../../../change-requests/core/ports/CrDocumentRetention.port.js';
import {
  getCrEvidence,
  type ICrEvidence,
} from '../../../change-requests/core/ports/CrEvidence.port.js';
import {
  getCrStateProjection,
  type ICrStateProjection,
} from '../../../change-requests/core/ports/CrStateProjection.port.js';
import type { IPhaseService } from '../../../change-requests/core/ports/PhaseService.port.js';
import { getPhaseService } from '../../../change-requests/core/ports/PhaseService.port.js';
import type { IPhaseSynthesizer } from '../../../change-requests/core/ports/PhaseSynthesizer.port.js';
import { getPhaseSynthesizer } from '../../../change-requests/core/ports/PhaseSynthesizer.port.js';
import type { IPlanFileStore } from '../../../change-requests/core/ports/PlanFileStore.port.js';
import { getPlanFileStore } from '../../../change-requests/core/ports/PlanFileStore.port.js';
import type { IPreviewDeployer } from '../../../change-requests/core/ports/PreviewDeployer.port.js';
import { getPreviewDeployer } from '../../../change-requests/core/ports/PreviewDeployer.port.js';
import type { IPreviewLeaseStore } from '../../../change-requests/core/ports/PreviewLeaseStore.port.js';
import { getPreviewLeaseStore } from '../../../change-requests/core/ports/PreviewLeaseStore.port.js';
import type { IRedoRequests } from '../../../change-requests/core/ports/RedoRequests.port.js';
import { getRedoRequests } from '../../../change-requests/core/ports/RedoRequests.port.js';
import {
  getRunHistory,
  type IRunHistory,
} from '../../../change-requests/core/ports/RunHistory.port.js';
import type { IRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import type { ISettings } from '../../../platform/core/ports/Settings.port.js';
import { getSettings } from '../../../platform/core/ports/Settings.port.js';
import type { IEventPublisher } from '../../core/ports/EventPublisher.port.js';
import { getEventPublisher } from '../../core/ports/EventPublisher.port.js';
import type { IGitService } from '../../core/ports/GitService.port.js';
import { getGitService } from '../../core/ports/GitService.port.js';
import type { IWorkflowEngine } from '../../core/ports/WorkflowEngine.port.js';
import { getWorkflowEngine } from '../../core/ports/WorkflowEngine.port.js';

export interface WorkerPorts {
  askSandbox: IAskSandbox & IAskFormatter;
  baseConflicts: IBaseConflicts;
  changeRequests: IChangeRequestService;
  // The CR store (one-cr-store): every CR fact an activity reads or writes as it moves in.
  crStore: ICrStore;
  repositories: IRepositoryService;
  git: IGitService;
  events: IEventPublisher;
  crProjection: ICrStateProjection;
  crStates: ICrStateReader;
  producedDocuments: IProducedDocumentRepository;
  frozenSettings: IFrozenSettings;
  crEvidence: ICrEvidence;
  // "This CR moved" — bumped by the seam-level activities after their write.
  crChanges: ICrChangeNotifier;
  crDocuments: ICrDocumentRetention;
  crInputs: ICrControlInputs;
  phases: IPhaseService;
  phaseSynthesizer: IPhaseSynthesizer;
  planFileStore: IPlanFileStore;
  artifacts: IArtifactPersister;
  tickets: IInteractiveTicketService;
  agents: IAgentService;
  effectiveAgents: IEffectiveAgentResolver;
  executor: IActivityExecutor;
  // A redo's request and the heads its steps started from (stage 4, 9a): what `prepareRedo`
  // reads and stamps.
  redoRequests: IRedoRequests;
  // What a redo clears the change request's headless session anchors through
  // (_plans/mvp-rework/01-session-resume.md, Decision 3).
  sessionAnchors: ISessionAnchors;
  runInterventions: IRunInterventions;
  activityRecords: IActivityRecordRepository;
  // Which run a record is in (activity-data-model 5.1): a redo resets to the current run's heads.
  runHistory: IRunHistory;
  // Runs a repo's preview `stop` when its CR's worktree is cleaned up.
  previewDeployer: IPreviewDeployer;
  // How many previews may exist at once (_plans/rogo-preview-cap-and-build.md):
  // the leases, the live setting that caps them, and the engine that wakes a
  // waiting workflow when one is released.
  previewLeases: IPreviewLeaseStore;
  settings: ISettings;
  workflowEngine: IWorkflowEngine;
  // The repository checks' runner: the base run's (`base_verification`, early-lint 3.3).
  verificationRunner: IVerificationRunner;
}

// The ports as currently registered. For the composition root, the scripts,
// and the tests that register fakes through the registry — never for an
// activity, which is handed its ports instead. Resolved LAZILY, on access:
// a test harness registers only the fakes a spec needs, and the worker's
// registry is complete by the time an activity runs.
export function workerPortsFromRegistry(): WorkerPorts {
  return {
    get askSandbox() {
      return getAskSandboxExecution();
    },
    get baseConflicts() {
      return getBaseConflicts();
    },
    get runInterventions() {
      return getRunInterventions();
    },
    get changeRequests() {
      return getChangeRequestService();
    },
    get crStore() {
      return getCrStore();
    },
    get verificationRunner() {
      return getVerificationRunner();
    },
    get repositories() {
      return getRepositoryService();
    },
    get git() {
      return getGitService();
    },
    get events() {
      return getEventPublisher();
    },
    get crStates() {
      return getCrStateReader();
    },
    get producedDocuments() {
      return getProducedDocumentRepository();
    },
    get frozenSettings() {
      return getFrozenSettings();
    },
    get crProjection() {
      return getCrStateProjection();
    },
    get crEvidence() {
      return getCrEvidence();
    },
    get crChanges() {
      return getCrChangeNotifier();
    },
    get crDocuments() {
      return getCrDocumentRetention();
    },
    get crInputs() {
      return getCrControlInputs();
    },
    get phases() {
      return getPhaseService();
    },
    get phaseSynthesizer() {
      return getPhaseSynthesizer();
    },
    get planFileStore() {
      return getPlanFileStore();
    },
    get artifacts() {
      return getArtifactPersister();
    },
    get tickets() {
      return getInteractiveTicketService();
    },
    get agents() {
      return getAgentService();
    },
    get effectiveAgents() {
      return getEffectiveAgentResolver();
    },
    get executor() {
      return getActivityExecutor();
    },
    get redoRequests() {
      return getRedoRequests();
    },
    get sessionAnchors() {
      return getSessionAnchors();
    },
    get activityRecords() {
      return getActivityRecordRepository();
    },
    get runHistory() {
      return getRunHistory();
    },
    get previewDeployer() {
      return getPreviewDeployer();
    },
    get previewLeases() {
      return getPreviewLeaseStore();
    },
    get settings() {
      return getSettings();
    },
    get workflowEngine() {
      return getWorkflowEngine();
    },
  };
}
