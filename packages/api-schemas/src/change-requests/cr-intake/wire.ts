// What `/api/cr-intake` answers (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e "API", read by 4f's screens): an intake and its record, dates as
// ISO strings.

import type { Experiment } from '../../governance/delivery-declarations.js';
import type { Proposal, ProposalDraft } from './proposal.js';

export type IntakeStatusName =
  | 'reading'
  | 'drafting'
  | 'asking'
  | 'submitted'
  | 'approving'
  | 'approved'
  | 'closed'
  | 'cancelled'
  | 'failed';

export type IntakeVerdictName = 'proceed' | 'needs_epic' | 'duplicate_of' | 'reject' | 'defer';

// Whether anything runs on an intake, and how the last run ended
// (_plans/intake-reruns-and-ask-about-intake.md, 2.2). `state`: `queued` (waiting for a worker),
// `running`, `unresponsive` (open, but no worker took it or it stopped beating), `closed` (nothing
// open), `unavailable` (the run's engine did not answer). `live`: queued or running — what the
// page's "the analyst is working" words follow.
export interface IntakeRunView {
  live: boolean;
  state: 'queued' | 'running' | 'unresponsive' | 'closed' | 'unavailable';
  lastOutcome: 'submitted' | 'failed' | 'none';
  // Why the last run failed, when it did.
  lastFailure: string | null;
}

export interface IntakeView {
  id: string;
  customerId: string;
  workItemId: string;
  workItemRef: string;
  kind: 'request' | 'bug' | 'tech_debt' | 'epic';
  // `rework`: it writes an Epic's next plan version (stage 4, 9b), for `reason`.
  purpose: 'shape' | 'rework';
  reason: string | null;
  // Why a `failed` intake failed (failures-always-visible 2.5); null otherwise.
  failureReason: string | null;
  number: number;
  status: IntakeStatusName;
  mode: 'auto_session' | 'headless';
  sessionKey: string | null;
  // Repository id → the commit it was read at.
  pinned: Record<string, string>;
  doneWhen: { id: string; text: string }[];
  workItemVersion: string;
  workItemDigest: string;
  assignments: { activityType: string; agentId: string }[] | null;
  verdict: IntakeVerdictName | null;
  submittedVersion: number | null;
  // How many owner writes it has taken (1.7).
  ownerRevision?: number;
  createdBy: string | null;
  approvedBy: string | null;
  createdAt: string;
  updatedAt: string;
  approvedAt: string | null;
  // Its run (2.2): on the one intake's read (`GET /intakes/:id`), absent on the lists.
  run?: IntakeRunView;
}

export interface ProposalVersionView {
  intakeId: string;
  version: number;
  // A draft may leave any part out; a submitted version is a whole `Proposal`.
  proposal: ProposalDraft | Proposal;
  // What changed from the version before: 'C1.scope', 'understood', 'plan.waves'.
  changed: string[];
  submitted: boolean;
  // The owner revision the run had read when it submitted this version (1.7); null: unguarded.
  consumedRevision?: number | null;
  createdAt: string;
}

export type IntakeAnswerView =
  | { optionId: string }
  | { text: string }
  | { useRecommendation: true };

export interface IntakeQuestionView {
  intakeId: string;
  id: string;
  batch: number;
  question: string;
  why: string;
  affects: string[];
  location: string | null;
  options: {
    id: string;
    label: string;
    detail: string;
    recommended?: boolean;
    reason?: string;
  }[];
  answer: IntakeAnswerView | null;
  answeredBy: string | null;
  answeredAt: string | null;
  history: { answer: IntakeAnswerView; answeredBy: string | null; answeredAt: string }[];
  callId: string | null;
  askedAt: string;
}

export interface IntakeDecisionView {
  intakeId: string;
  id: string;
  decision: string;
  chosen: string;
  reason: string;
  source: 'owner' | 'code' | 'default' | 'carried';
  questionId: string | null;
  location: string | null;
}

export interface IntakeCommentView {
  id: string;
  intakeId: string;
  anchor: string;
  text: string;
  by: string | null;
  createdAt: string;
}

export interface CreatedChangeRequestView {
  intakeId: string;
  key: string;
  position: number;
  repositoryId: string;
  title: string;
  changeRequestId: string | null;
  linked: boolean;
  // When approving started it. Always null for an Epic's change requests since plan step 1.8
  // (_plans/functional-areas/functional-area-hierarchy.md): approving an Epic's plan starts none;
  // the Dispatcher or a person does. Kept so records from before it read as they were.
  startedAt: string | null;
  createdAt: string | null;
}

export interface IntakeDetail {
  intake: IntakeView;
  proposal: ProposalVersionView | null;
  questions: IntakeQuestionView[];
  decisions: IntakeDecisionView[];
  comments: IntakeCommentView[];
  changeRequests: CreatedChangeRequestView[];
  tried?: Experiment[];
  refusedSubmits?: number;
}

export interface ApprovedChangeRequest {
  key: string;
  changeRequestId: string;
  // Whether approving started it: only ever a single change request's. Always false for an Epic's
  // since plan step 1.8 — approving its plan starts none; the Dispatcher or a person does.
  started: boolean;
}

export interface BaseMovementView {
  repositoryId: string;
  commits: number;
}
