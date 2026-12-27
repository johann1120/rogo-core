// The CR workflow's published port (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4c): what another feature may ask of the change requests, and nothing
// of the pipeline behind them. Change request intake creates and starts CRs
// through it; the work items feature reads their summaries through it. Neither
// sees the CR service, the workflow engine or a step.
//
// A CR arrives with its intake result written and starts at design: every
// step after intake reads the `request_intake` record it always read.

import type {
  CrStatus,
  Experiment,
  InFlightState,
  OBLIGATION_STAGES,
  RequestKind,
  SubmitAssessmentInput,
} from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { RecordedActor } from '../../../shared/core/domain/actor.js';
import type { Carried } from '../../../work-tracking/core/domain/carried.js';

export interface CreateWithIntakeInput {
  repositoryId: string;
  title: string;
  // The brief: `requirements.md` of the CR once it starts.
  requirements: string;
  // The one-line summary lists show under the title.
  description?: string;
  kind?: RequestKind;
  // The functional areas it touches, in order, the first the primary.
  areaIds: string[];
  // The intake's result, in the shape an intake inside the CR submitted.
  intakeResult: SubmitAssessmentInput;
  // What the intake tried while it shaped it.
  experiments?: readonly Experiment[];
  // Idempotency: creating the same origin twice returns the first CR.
  // `feature` and `id` name the record that asked ('cr-intake', the intake);
  // `key` the CR within it ('C1').
  origin: { feature: string; id: string; key: string };
  // Agents pinned at the CR's own scope before anything starts (outside
  // production: the test harnesses' pins).
  assignments?: { activityType: string; agentId: string }[];
  targetBranch?: string;
  autoMerge?: boolean;
  createdBy: string | null;
  // The commit the brief was written against: the intake's pin for this
  // repository (_plans/initiatives-and-epics/detailed-design-stage4.md, 7b).
  // Omitted or null when it pinned none there.
  briefSha?: string | null;
}

// Who starts a draft, and what its start carries from what it comes after
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 7a). The start admission
// (_plans/functional-areas/functional-area-hierarchy.md, 5.3): `acknowledged` when a person said
// start it anyway (an overlap warning lets it start), `exempt` for a start no hold applies to
// (the dev start routes, cr:test).
export interface StartChangeRequestOptions {
  by: RecordedActor;
  carried?: Carried;
  acknowledged?: boolean;
  exempt?: boolean;
}

// What a start carries of a completed change request it comes after (7a): its PR and merge,
// what it changed per functional area of today's code map, where its documents are, its brief.
export interface CompletedFacts {
  prUrl: string | null;
  mergeSha: string | null;
  changed: { functionalAreaId: string; files: number }[];
  // Its documents' folder, relative to its repository's root.
  documentsPath: string;
  // Its requirements, whole.
  requirements: string;
}

// A draft restated by a rework of its Epic's plan (stage 4, 9b): what `createWithIntake` takes
// that describes the change request, without its origin, which stays the first intake's.
export interface RestateDraftInput {
  title: string;
  requirements: string;
  kind?: RequestKind;
  areaIds: string[];
  intakeResult: SubmitAssessmentInput;
  // What the intake tried while it shaped it.
  experiments?: readonly Experiment[];
  assignments?: { activityType: string; agentId: string }[];
  briefSha: string | null;
}

// A change request's brief and where its documents are, relative to its repository's root.
export interface ChangeRequestBrief {
  requirements: string;
  documentsPath: string;
  // Its plan file, written by its release plan.
  planPath: string;
}

export interface CreatedChangeRequest {
  id: string;
  number: number;
  repositoryId: string;
  // False when the origin had already made it.
  created: boolean;
}

export type ChangeRequestStage = (typeof OBLIGATION_STAGES)[number];

export interface ChangeRequestSummary {
  // Null when the CR has no durable state projection: then `unreadable` says why.
  projection: { generation: number; seq: number; updatedAt: string } | null;
  // Why the CR cannot be read; null for every CR that can. Its `status` is then
  // the row's stored one and `state` null.
  unreadable: string | null;
  id: string;
  number: number;
  // 'CR-51'. Numbers are per repository: where a work item's CRs span
  // repositories, a reference names the repository too.
  displayNumber: string;
  repositoryId: string;
  repositoryName: string;
  title: string;
  status: CrStatus;
  // Where it is, from PipelineView's one derivation
  // (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a): a draft's is
  // `queued`; null once it failed or was cancelled.
  state: InFlightState | null;
  // The stage of the activity it is at, from the levels' one declaration
  // (`stageOfActivity`): `architect`, `design` (the detailed design and the
  // plan) or `code` (the developer and its reviews); null where it is at no
  // level's doer or reviewer (intake, the closer), at no activity, or unreadable.
  stage: ChangeRequestStage | null;
  // A person has to act: `state === 'yours'`. A closed CR with a leftover
  // pending ticket is not waiting.
  waitingForYou: boolean;
  prUrl: string | null;
  // When it completed; null while open, failed or cancelled.
  completedAt: string | null;
  updatedAt: string;
  // Who started it (stage 4, 7a); null while a draft nobody claimed. A draft is
  // `status === 'draft'` with this null.
  startedBy: string | null;
}

export interface ChangeRequestGateway {
  createWithIntake(input: CreateWithIntakeInput): Promise<CreatedChangeRequest>;
  // Admits the draft and claims it for `by` (refused `StartRefusedError`
  // `OVERLAP_HELD` / `OVERLAP_WARNING` while held beside started work,
  // `AlreadyStartedError` when it was claimed), cuts its branch from its base's
  // head, commits its brief with what it carries and its intake documents, and
  // starts its workflow.
  start(
    changeRequestId: string,
    options: StartChangeRequestOptions,
  ): Promise<{ workflowId: string; correlationId: string }>;
  // What a start carries of each of these that completed (7a), keyed by id. One
  // that is not completed, or no longer exists, is left out.
  completedFacts(changeRequestIds: string[], viewer: Viewer): Promise<Map<string, CompletedFacts>>;
  // Rewrites a draft nobody started from a rework's intake result, then re-indexes its
  // similarity (9b). `AlreadyStartedError` when it is not such a draft: nothing was written.
  restateDraft(changeRequestId: string, input: RestateDraftInput): Promise<void>;
  // Cancels a draft nobody started, with why: a rework dropped it (9b). `AlreadyStartedError`
  // when it has started.
  cancelDraft(changeRequestId: string, reason: string): Promise<void>;
  // Each one's brief (its requirements) and its documents folder, keyed by id (7c: what the
  // Dispatcher's judgement reads). One that no longer exists is left out.
  briefs(changeRequestIds: string[], viewer: Viewer): Promise<Map<string, ChangeRequestBrief>>;
  // In one read; a CR that no longer exists is left out.
  summaries(changeRequestIds: string[], viewer: Viewer): Promise<ChangeRequestSummary[]>;
  // By number (`51`, `CR-51`) or by words of the title, newest first.
  search(
    input: {
      repositoryIds: string[];
      q: string;
      limit: number;
    },
    viewer: Viewer,
  ): Promise<ChangeRequestSummary[]>;
  // CRs like the text, through the similarity index intake reads.
  similar(
    input: {
      repositoryIds: string[];
      text: string;
      limit: number;
    },
    viewer: Viewer,
  ): Promise<ChangeRequestSummary[]>;
}

let _impl: ChangeRequestGateway | undefined;

export function registerChangeRequestGateway(impl: ChangeRequestGateway): void {
  _impl = impl;
}

export function getChangeRequestGateway(): ChangeRequestGateway {
  if (!_impl) {
    throw new Error('ChangeRequestGateway not wired. Call wireSharedPorts() first.');
  }
  return _impl;
}

export function resetChangeRequestGateway(): void {
  _impl = undefined;
}
