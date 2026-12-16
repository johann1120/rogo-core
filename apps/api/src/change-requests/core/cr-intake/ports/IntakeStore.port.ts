// Where change request intake keeps its intakes
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4e, "Its ports").
//
// The store keeps what it is given. What an intake may do next — which status
// follows which, what the gate accepts, when a batch is fully answered — is
// the service's, before it calls here. The store keeps two rules itself,
// because only it can keep them under concurrency: one open intake per work
// item (`IntakeOpenError`; the partial unique index backs it in Postgres),
// and the approval claim, one conditional update that exactly one approve wins.
//
// A write on an intake that does not exist throws `IntakeNotFoundError`; a
// read answers null or nothing. Ids are UUIDs, so nothing here is scoped by
// customer: the service compares `customerId`, which the routes carry as a
// filter, as stage 1 does.

import { DomainError } from '../../../../shared/core/domain/errors.js';
import type {
  CreatedChangeRequest,
  DecisionSource,
  DoneWhenLine,
  Intake,
  IntakeAssignment,
  IntakeComment,
  IntakeDecision,
  IntakeKindName,
  IntakeMode,
  IntakePurpose,
  IntakeQuestion,
  IntakeStatus,
  IntakeVerdict,
  PinnedCommits,
  ProposalJson,
  ProposalVersion,
  QuestionAnswer,
  QuestionLevel,
  QuestionOption,
} from '../types.js';

// ── What the store refuses ──────────────────────────────────────────────────

// The work item has an open intake already: a second is not started, and a
// closed one is not opened again beside it. `open` is that intake, for the
// 409 to name; null only when it closed between the refusal and the read.
export class IntakeOpenError extends DomainError {
  readonly code = 'INTAKE_OPEN';
  constructor(
    readonly workItemId: string,
    readonly open: Intake | null,
  ) {
    super('The work item has an open intake.');
    this.name = 'IntakeOpenError';
  }
}

export class IntakeNotFoundError extends DomainError {
  constructor(readonly id: string) {
    super(`Intake ${id} not found`);
    this.name = 'IntakeNotFoundError';
  }
}

// An answer to a question the intake never asked. Nothing of the batch it
// came in is written.
export class IntakeQuestionNotFoundError extends DomainError {
  constructor(
    readonly intakeId: string,
    readonly questionId: string,
  ) {
    super(`Intake ${intakeId} has no question ${questionId}`);
    this.name = 'IntakeQuestionNotFoundError';
  }
}

// ── What it takes ───────────────────────────────────────────────────────────

// The work item as the intake read it: at start, and again when it continues
// as an Epic's or the work item changed under an approve.
export interface WorkItemReading {
  workItemRef: string;
  kind: IntakeKindName;
  doneWhen: DoneWhenLine[];
  workItemVersion: Date;
  workItemDigest: string;
  pinned: PinnedCommits;
}

export interface NewIntake extends WorkItemReading {
  customerId: string;
  workItemId: string;
  mode: IntakeMode;
  // `shape` when left out (stage 4, 9b).
  purpose?: IntakePurpose;
  reason?: string | null;
  assignments?: IntakeAssignment[] | null | undefined;
  createdBy: string | null;
}

export interface StatusChange {
  // Only from one of these; nothing is written otherwise. The guard makes a
  // move conditional, so a person's comment cannot pull an intake out of
  // `approving` between the service's read and its write.
  from?: readonly IntakeStatus[] | undefined;
  // Who approved it, kept with the time when the status becomes `approved`.
  approvedBy?: string | null | undefined;
  // Why it failed, kept when the status becomes `failed`.
  failureReason?: string | null | undefined;
}

// `claimed`: this approve moved it `submitted` → `approving` and runs.
// `owner_wrote`: the version is the submitted one, but the owner wrote after the run that
// submitted it read the intake — the analyst has not seen it yet (1.7).
// `approving`: it is approving that version already — running, or stopped
// part-way and waiting to be continued. `stale`: the version named is not the
// one submitted. `not_submitted`: nothing is submitted for approval.
export type ApprovalClaimOutcome =
  | 'claimed'
  | 'approving'
  | 'stale'
  | 'not_submitted'
  | 'owner_wrote';

export interface ApprovalClaim {
  outcome: ApprovalClaimOutcome;
  // As it stands after the claim.
  intake: Intake;
}

interface ProposalVersionInput {
  proposal: ProposalJson;
  changed: readonly string[];
}

// A draft, or a submitted version with the verdict it carries.
export type NewProposalVersion =
  | (ProposalVersionInput & { submitted?: false | undefined })
  | (ProposalVersionInput & {
      submitted: true;
      verdict: IntakeVerdict;
      // The owner revision the run read (1.7). Given and older than the intake's: the version is
      // kept, but the intake is not moved to `submitted` — the owner wrote since, and the run
      // goes again. Absent: unguarded.
      consumedRevision?: number | undefined;
    });

export interface NewQuestion {
  id: string; // Q1
  batch: number;
  question: string;
  why: string;
  affects: readonly string[];
  location?: string | null | undefined;
  options: readonly QuestionOption[];
  level?: QuestionLevel | undefined;
  levelSetBy?: string | null | undefined;
  // The tool call that asked the batch; every question of a batch carries
  // the same one.
  callId?: string | null | undefined;
}

export interface AnswerInput {
  questionId: string;
  answer: QuestionAnswer;
}

export interface NewDecision {
  id: string; // D1
  decision: string;
  chosen: string;
  reason: string;
  source: DecisionSource;
  questionId?: string | null | undefined;
  location?: string | null | undefined;
  // `D-shape` recorded by the analyst from the owner's words: the owner revision it read (decision 2).
  basedOnRevision?: number | null | undefined;
}

export interface NewComment {
  anchor: string;
  text: string;
  by: string | null;
}

export interface RecordChangeRequestInput {
  key: string; // C1
  position: number;
  repositoryId: string;
  title: string;
  changeRequestId: string;
  linked: boolean;
  // When approve started it. Kept once written: a later record without it
  // does not clear it.
  startedAt?: Date | undefined;
}

// ── The port ────────────────────────────────────────────────────────────────

export interface IIntakeStore {
  // Numbered next for its work item (1, 2…), status `reading`. Throws
  // `IntakeOpenError` when the work item has an open intake.
  create(input: NewIntake): Promise<Intake>;
  get(id: string): Promise<Intake | null>;
  // The work item's open intake, if any.
  openFor(workItemId: string): Promise<Intake | null>;
  // Every intake of the work item, newest first.
  forWorkItem(workItemId: string): Promise<Intake[]>;
  // The id of every open intake, of every work item: what the checkout
  // sweep keeps.
  openIds(): Promise<string[]>;
  // Every open intake of the customer, of every work item, in the order they
  // were started: what the work items list marks (chunk 4f).
  openForCustomer(customerId: string): Promise<Intake[]>;
  // Null when `from` is given and the intake is in none of them. Moving a
  // closed intake to an open status while another is open throws
  // `IntakeOpenError`.
  setStatus(id: string, status: IntakeStatus, change?: StatusChange): Promise<Intake | null>;
  // One conditional update: `submitted` → `approving` where the submitted
  // version is `version` and no owner write came after the revision it was
  // written against (1.7). Exactly one of two concurrent claims wins.
  claimApproval(id: string, version: number): Promise<ApprovalClaim>;
  // The session's key while one is open; null when it closes.
  setSession(id: string, sessionKey: string | null): Promise<Intake>;
  // The work item read again: its number, kind, "Done when" lines, version
  // and pins, replaced together (continue as an Epic's; the work item changed).
  rereadWorkItem(id: string, reading: WorkItemReading): Promise<Intake>;

  // ── proposal versions ──
  // Stores the next version (1, 2…). A submitted one also sets the intake's
  // submitted version, its verdict and status `submitted`, in the same write —
  // unless its `consumedRevision` is older than the intake's owner revision.
  addProposal(intakeId: string, version: NewProposalVersion): Promise<ProposalVersion>;
  latestProposal(intakeId: string): Promise<ProposalVersion | null>;
  proposalAt(intakeId: string, version: number): Promise<ProposalVersion | null>;

  // ── questions ──
  // A batch, by id, each stamped asked now: a question asked again keeps its
  // answer and history.
  upsertQuestions(intakeId: string, questions: readonly NewQuestion[]): Promise<IntakeQuestion[]>;
  // By batch, then by number.
  questions(intakeId: string): Promise<IntakeQuestion[]>;
  setQuestionLevel(
    intakeId: string,
    questionId: string,
    level: QuestionLevel,
    by: string,
  ): Promise<IntakeQuestion>;
  // The latest batch, by number, while any of its questions is unanswered;
  // null otherwise.
  waitingBatch(intakeId: string): Promise<IntakeQuestion[] | null>;
  // Answers, in one write: each with who and when, its earlier answer pushed
  // onto its history; the intake's owner revision moves by one. Throws `IntakeQuestionNotFoundError`, writing nothing,
  // when one names a question the intake does not have.
  answer(
    intakeId: string,
    answers: readonly AnswerInput[],
    by: string | null,
  ): Promise<IntakeQuestion[]>;

  // ── decisions and comments ──
  // By id: a decision recorded again replaces the one before.
  upsertDecisions(intakeId: string, decisions: readonly NewDecision[]): Promise<IntakeDecision[]>;
  // By number.
  decisions(intakeId: string): Promise<IntakeDecision[]>;
  // An owner write: the intake's owner revision moves by one, in the same write.
  addComment(intakeId: string, comment: NewComment): Promise<IntakeComment>;
  // Oldest first.
  comments(intakeId: string): Promise<IntakeComment[]>;

  // ── the change requests approving created ──
  // By key: recording one again keeps one row, with its first `createdAt`. A
  // change request another intake recorded moves to this one: a rework
  // restated it (stage 4, 9b).
  recordChangeRequest(
    intakeId: string,
    input: RecordChangeRequestInput,
  ): Promise<CreatedChangeRequest>;
  // By position.
  changeRequests(intakeId: string): Promise<CreatedChangeRequest[]>;
  // The intake that created this change request.
  byChangeRequest(changeRequestId: string): Promise<Intake | null>;

  // ── the contract engine's draft of a run (its DocumentSink) ──
  // Null until the first merge.
  readEngineDraft(id: string): Promise<Record<string, unknown> | null>;
  // Shallow: each key of the patch replaces the draft's.
  mergeEngineDraft(id: string, patch: Record<string, unknown>): Promise<void>;
}

let _impl: IIntakeStore | undefined;

export function registerIntakeStore(impl: IIntakeStore): void {
  _impl = impl;
}

export function getIntakeStore(): IIntakeStore {
  if (!_impl) {
    throw new Error('IIntakeStore not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetIntakeStore(): void {
  _impl = undefined;
}
