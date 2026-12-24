// Shared in-memory store backing every fake. Holds all aggregates in one
// place so cascade-delete can walk real relations instead of guessing.
//
// The STORE OBJECT genuinely is one thing — every fake reads the same
// aggregate graph, and that is what makes cascade-delete testable — so it
// stays here. What did not have to be here were the row shapes, the
// pagination and the id helpers, which made this a 339-line file edited from
// nearly every area (rogo-own-code-map §2). Those now sit in `store/` beside
// the area that owns them, re-exported below so no fake and no spec had to
// change its import.

import type { CrView, SessionEvent } from '@rogo/api-schemas';
import type { InteractiveTicketRow } from '../../../../agent-execution/core/domain/interactive-ticket.js';
import type { ActivityRecordRow } from '../../../../change-requests/core/domain/activity-record.js';
import type { AttemptPlacement } from '../../../../change-requests/core/domain/cr-store/attempt.js';
import type { CrChange } from '../../../../change-requests/core/domain/cr-store/changes.js';
import type { CrExportEntry } from '../../../../change-requests/core/domain/cr-store/export.js';
import type { RecordedDefinition } from '../../../../change-requests/core/domain/definition-snapshot.js';
import type { PhaseChanges } from '../../../../change-requests/core/domain/phase-changes.js';
import type { PhaseRow, WorkflowEvent } from '../../../../change-requests/core/domain/workflow.js';
import type { CrProgressProjection } from '../../../../change-requests/core/ports/CrStateReader.port.js';
import type { CrDecisionRevision } from '../../../../change-requests/core/ports/CrStore.port.js';
import type { NotificationRow } from '../../../../platform/core/domain/notification.js';
import type { EventLogRow } from '../../domain/event-log.js';
import type {
  Activity,
  ActivityAgent,
  Agent,
  ChangeRequest,
  Client,
  Customer,
  Product,
  Project,
  Repository,
} from '../../domain/types.js';
import type { PendingActivity, WorkflowRun } from '../WorkflowEngine.port.js';
import type { AgentSessionRow } from './store/agents.js';
import type { CrStateTransitionRow } from './store/change-requests.js';
import type {
  BroadcastedEvent,
  CustomerBroadcastedEvent,
  UserBroadcastedEvent,
} from './store/events.js';
import type { FakeMerge, FakeWorktree } from './store/git.js';
import type { SentSignalRecord, StartedWorkflowRecord } from './store/workflow.js';

// Row shapes that mirror what the activity executor writes via Prisma live in
// core/domain (production read models extend them); re-exported here so fakes
// and tests keep one import site.
export type { ActivityRecordRow } from '../../../../change-requests/core/domain/activity-record.js';
export type * from './store/agents.js';
export type * from './store/change-requests.js';
export type * from './store/events.js';
export type * from './store/git.js';
export { worktreeKey } from './store/git.js';

import { DocPhaseMap, DocSupersededPhases } from './store/cr-doc-phases.js';
import { DocProgressMap } from './store/cr-doc-progress.js';

export { fakeSha, fakeUuid, resetIdCounter } from './store/ids.js';
export { paginate, paginateActivities } from './store/pagination.js';
export type * from './store/workflow.js';

// A change request's CR store row, as `change_requests.cr` holds it.
export interface FakeCrDocumentRow {
  crId: string;
  view: CrView;
  generation: number;
  version: number;
  status: string;
  waitingOn: string | null;
  customerId: string | null;
  updatedAt: Date;
}

// A change request's preview lease, as `change_requests.cr_leases` holds it (one-cr-store 6.7).
export interface FakeCrLeaseRow {
  id: string;
  crId: string;
  repositoryId: string;
  workflowId: string;
  state: 'waiting' | 'held';
  requestedAt: Date;
  acquiredAt: Date | null;
  attemptStartedAt: Date | null;
  // Insertion order, the tie-break when two rows share a timestamp (the table's `id` order).
  seq: number;
}

// A managed verification run's lease, as `change_requests.cr_leases` holds one of kind
// `verification` (one-cr-store 7.2), by run id.
export interface FakeCrVerificationLeaseRow {
  crId: string;
  repositoryId: string;
  attemptId: string;
  runId: string;
  project: string;
  state: 'waiting' | 'held';
  requestedAt: Date;
  acquiredAt: Date | null;
  portBase: number | null;
  claimId: string | null;
  seq: number;
}

// A copied harness transcript file, as `change_requests.cr_transcripts` holds it (one-cr-store 7.3).
export interface FakeCrTranscriptRow {
  id: string;
  crId: string;
  activityRecordId: string;
  agentSessionId: string;
  harness: string | null;
  kind: 'transcript' | 'usage';
  state: 'copied' | 'missing' | 'too_large';
  sourcePath: string;
  relativePath: string;
  pathIndex: number;
  bytes: number;
  digest: string | null;
  copiedAt: Date;
}

// One export entry of a document revision (one-cr-store 9.1), as `change_requests.cr_outbox` holds
// it: no version, operation id `export:<revision id>`, the attempt that wrote it.
export interface FakeCrOutboxExportRow {
  id: string;
  crId: string;
  opId: string;
  entry: CrExportEntry;
  activityRecordId: string | null;
  at: Date;
  exportedAt: Date | null;
}

// One applied change, as `change_requests.cr_outbox` holds it.
export interface FakeCrOutboxRow {
  crId: string;
  version: number;
  opId: string;
  change: CrChange;
  at: Date;
  exportedAt: Date | null;
}

export interface InMemoryStore {
  clients: Map<string, Client>;
  customers: Map<string, Customer>;
  products: Map<string, Product>;
  projects: Map<string, Project>;
  repositories: Map<string, Repository>;
  agents: Map<string, Agent>;
  activities: Map<string, Activity>;
  activityAgents: Map<string, ActivityAgent>;
  changeRequests: Map<string, ChangeRequest>;
  // Keyed on `${repoId}/${crId}` so FakeGitService can simulate worktrees
  // without colliding across repositories.
  bareClones: Set<string>;
  worktrees: Map<string, FakeWorktree>;
  // Worktrees addressed by an arbitrary path (a fixture's ticket.worktreePath
  // that does not follow the `/fake/repos/…` shape). A real filesystem accepts
  // any directory; so does the fake.
  worktreesByPath: Map<string, FakeWorktree>;
  // Simulated branch content, keyed `${repoId}:${branch}` → relPath → raw.
  // Backs FakeGitService.listFilesAtBranch/readFileAtBranch (area picker).
  branchFiles: Map<string, Map<string, string>>;
  // `${repoId}:${branch}` for each pushBranch call. Backs FakeGitService.
  pushedBranches: Set<string>;
  merges: FakeMerge[];
  activityRecords: Map<string, ActivityRecordRow>;
  agentSessions: Map<string, AgentSessionRow>;
  // Phase 5 ───────────────────────────────────────────────────────────────
  // Phase 6 — the definitions a started CR froze at /start, by CR id.
  crDefinitions: Map<string, RecordedDefinition>;
  // Phase 7 — phases archived by a redo re-entry. Both read and write the phases of `crDocuments`
  // (one-cr-store 6.2): `supersededPhases` is the phases whose `supersededAt` is set.
  supersededPhases: Set<string>;
  implementationPhases: Map<string, PhaseRow>;
  crStateTransitions: CrStateTransitionRow[];
  // Each change request's progress, read and written in `crDocuments` (`doc.progress`, 8.6).
  crProjections: Map<string, CrProgressProjection>;
  // The CR store (one-cr-store Phase 3): each change request's document row, and its outbox.
  crDocuments: Map<string, FakeCrDocumentRow>;
  crOutbox: FakeCrOutboxRow[];
  // The outbox's export entries (9.1), in the order enqueued.
  crOutboxExports: FakeCrOutboxExportRow[];
  // A repository's decision revisions and the commits imported (9.6, `governance.design_decision_*`).
  decisionRevisions: CrDecisionRevision[];
  decisionImports: Set<string>;
  // Each placed attempt's place, as its `activity_records` row's link columns hold it (5.1).
  attemptPlacements: Map<string, AttemptPlacement>;
  // The contents of the CR documents' evidence by digest, as `shared.blobs` holds them (6.6).
  crEvidenceContents: Map<string, unknown>;
  // The CR store documents' bytes by digest, and their refs (`shared.blob_refs`, owner kind
  // `change_request`): a change request's deletion removes its refs and the bytes no ref keeps.
  crDocumentBlobs: Map<string, unknown>;
  crDocumentRefs: { ownerKind: string; ownerId: string; role: string; digest: string }[];
  // The preview leases by change request (6.7).
  crLeases: Map<string, FakeCrLeaseRow>;
  // The verification leases by run id (7.2).
  crVerificationLeases: Map<string, FakeCrVerificationLeaseRow>;
  // The copied transcript files, in the order copied, and their bytes by digest (7.3).
  crTranscripts: FakeCrTranscriptRow[];
  activityRecordsDeleted?: (ids: ReadonlySet<string>) => void;
  crTranscriptContents: Map<string, Uint8Array>;
  publishedEvents: WorkflowEvent[];
  startedWorkflows: Map<string, StartedWorkflowRecord>;
  sentSignals: SentSignalRecord[];
  sentUpdates: import('../WorkflowEngine.port.js').WorkflowUpdateInput[];
  workflowUpdateResults: Map<string, unknown>;
  updateShouldFail?: Error;
  // Test seam: when set, FakeWorkflowEngine.signal throws this instead of
  // recording — lets resolve/submit signal-failure paths be exercised.
  signalShouldFail?: Error;
  // Phase 11 — FakeGitService.commitAll throws this once when set (a post-run failure).
  commitShouldFail?: Error;
  // Workflows a test has declared unable to replay, keyed by workflowId. A CR
  // whose workflow is stuck accepts signals and never runs them, and the
  // control endpoints have to refuse rather than report success.
  stuckWorkflows?: Map<string, { attempt: number; reason: string | null }>;
  // The activity a test has declared each workflow waits on, keyed by
  // workflowId — what `health().pending` answers (detailed-design-stage3.md,
  // 6a). Absent means nothing is pending.
  pendingActivities?: Map<string, PendingActivity>;
  // The latest run of each workflow, keyed by workflowId (_plans/change-request-agent-interface.md
  // 4.4): `startCrWorkflow` opens one, `terminate` closes it. What `health().runId` and
  // `describeRun` answer; a test may set one for a workflow it never started.
  workflowRuns?: Map<string, WorkflowRun>;
  // Every `terminate` call, in order.
  terminatedWorkflows?: { workflowId: string; runId: string; reason: string }[];
  cancelledWorkflows: Set<string>;
  // Phase 10 — canned `getStatus` query results keyed by workflowId. When set,
  // FakeWorkflowEngine.query returns this instead of throwing (lets control-
  // route tests exercise the implementation phase fan-out to the child).
  workflowQueryResults: Map<string, unknown>;
  // Phase 6 ───────────────────────────────────────────────────────────────
  eventLog: EventLogRow[];
  broadcastedEvents: BroadcastedEvent[];
  userBroadcasts: UserBroadcastedEvent[];
  customerBroadcasts: CustomerBroadcastedEvent[];
  roomMemberCounts: Map<string, number>;
  // Phase 9 ───────────────────────────────────────────────────────────────
  interactiveTickets: Map<string, InteractiveTicketRow>;
  notifications: Map<string, NotificationRow>;
  // agent-session Phase A — the persisted session transcript, ticketId →
  // events in append order. Mirrors `agent_session_events`; `seq` is the
  // 1-based index, assigned by FakeAgentSessionLog.append.
  agentSessionEvents: Map<string, SessionEvent[]>;
  // activity-cards-rework Phase 3 — `phase_changes`, by phaseId.
  phaseChanges: Map<string, PhaseChanges>;
  // `produced_documents`, keyed `${crId}:${path}` — the latest content of a
  // document a step produced, kept past the worktree's death.
  producedDocuments: Map<string, { recordId: string | null; content: string; createdAt: Date }>;
  producedDocumentRevisions: Map<
    string,
    import('../../../../change-requests/core/ports/ProducedDocumentRepository.port.js').ProducedDocumentRevision
  >;
  // cr:test seeds — the committed tree at each fake commit sha (what
  // `git show <sha>:<path>` would answer), and the bundles `createBundle`
  // wrote, keyed by bundle path.
  shaTrees: Map<string, Map<string, string>>;
  bundles: Map<
    string,
    { repoId: string; tipSha: string; refName: string; tree: Map<string, string> }
  >;
}

export function createInMemoryStore(): InMemoryStore {
  // The CR store documents; the phases live in them (one-cr-store 6.2), and the phase map and the
  // archived set read and write them there (`store/cr-doc-phases.ts`).
  const crDocuments = new Map<string, FakeCrDocumentRow>();
  return {
    clients: new Map(),
    customers: new Map(),
    products: new Map(),
    projects: new Map(),
    repositories: new Map(),
    agents: new Map(),
    activities: new Map(),
    activityAgents: new Map(),
    changeRequests: new Map(),
    bareClones: new Set(),
    worktrees: new Map(),
    worktreesByPath: new Map(),
    branchFiles: new Map(),
    pushedBranches: new Set(),
    merges: [],
    activityRecords: new Map(),
    agentSessions: new Map(),
    crDefinitions: new Map(),
    supersededPhases: new DocSupersededPhases(crDocuments),
    implementationPhases: new DocPhaseMap(crDocuments),
    crStateTransitions: [],
    // The workflow's progress lives in the documents too (one-cr-store 8.6, `store/cr-doc-progress.ts`).
    crProjections: new DocProgressMap(crDocuments),
    crDocuments,
    crOutbox: [],
    crOutboxExports: [],
    decisionRevisions: [],
    decisionImports: new Set(),
    attemptPlacements: new Map(),
    crEvidenceContents: new Map(),
    crDocumentBlobs: new Map(),
    crDocumentRefs: [],
    crLeases: new Map(),
    crVerificationLeases: new Map(),
    crTranscripts: [],
    crTranscriptContents: new Map(),
    publishedEvents: [],
    startedWorkflows: new Map(),
    shaTrees: new Map(),
    bundles: new Map(),
    sentSignals: [],
    sentUpdates: [],
    workflowUpdateResults: new Map(),
    cancelledWorkflows: new Set(),
    workflowQueryResults: new Map(),
    eventLog: [],
    broadcastedEvents: [],
    userBroadcasts: [],
    customerBroadcasts: [],
    roomMemberCounts: new Map(),
    interactiveTickets: new Map(),
    notifications: new Map(),
    agentSessionEvents: new Map(),
    phaseChanges: new Map(),
    producedDocuments: new Map(),
    producedDocumentRevisions: new Map(),
  };
}
