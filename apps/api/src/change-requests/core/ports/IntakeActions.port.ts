// What change request intake does on a person's or an agent's word, published for the change
// request agent interface (_plans/change-request-agent-interface.md, 4.8): the operations its
// routes (`features/cr-intake/cr-intake.routes.ts`) call, each first checking — as every route
// does — that the intake is the customer's, and a read of the intake the tools fingerprint their
// facts with. Intake itself stays fenced (`cr-intake-not-imported`): this port is the one way in
// from outside it. Implemented by `core/cr-intake/intake-actions.ts` over `IntakeService`.
//
// Drafting a request from an attachment is not intake's (`features/intake/draft-from-attachment.ts`).
//
// Every refusal is an `IntakeActionError`: the code and HTTP status the route answers with, and
// its details. Anything else (a system down, a bug) is thrown as it came.

import type {
  IntakeAnswer,
  IntakeAnswerItem,
  IntakeRunView,
  IntakeStatusName,
  IntakeVerdictName,
  IntakeView,
  QuestionLevelName,
} from '@rogo/api-schemas';

import { DomainError } from '../../../shared/core/domain/errors.js';

// An intake as the agent interface's tools read it.
export interface IntakeFacts {
  id: string;
  customerId: string;
  workItemId: string;
  // 'RQ-22'
  workItemRef: string;
  // 1, 2… per work item.
  number: number;
  purpose: IntakeView['purpose'];
  status: IntakeStatusName;
  mode: IntakeView['mode'];
  verdict: IntakeVerdictName | null;
  // The version submitted last; approve takes it.
  submittedVersion: number | null;
  // The newest proposal version, submitted or a draft; null before the first.
  latestVersion: number | null;
  // The question ids of the batch waiting for an answer; empty unless it is asking.
  waiting: string[];
  // When it was started.
  createdAt: string;
  updatedAt: string;
}

// One intake put together, for `explain_intake` (_plans/intake-reruns-and-ask-about-intake.md, 5.1).
export interface IntakeExplained {
  facts: IntakeFacts;
  // 'request' | 'bug' | 'tech_debt' | 'epic': an Epic's intake has no shape to decide.
  kind: string;
  run: IntakeRunView;
  // From the submitted version; null before one.
  verdictReason: string[] | null;
  proposedChangeRequests: number | null;
  ownerShape: 'one' | 'epic' | null;
  submittedAt: string | null;
  // The owner's writes since that submission (every one when nothing was submitted), oldest first.
  writesSinceSubmission: string[];
  questionsWaiting: { id: string; question: string }[];
  failureReason: string | null;
}

// One proposal version whole.
export interface IntakeProposalVersion {
  version: number;
  submitted: boolean;
  createdAt: string;
  changed: string[];
  proposal: unknown;
}

// Where the analyst's turns are read from (5.1): the owner its runs record turns under, and a
// hosted intake's session key while one is open.
export interface IntakeRunAnchor {
  owner: { feature: string; id: string; customerId: string };
  mode: IntakeView['mode'];
  // A hosted intake's open session; null otherwise.
  sessionKey: string | null;
  live: boolean;
}

export interface IntakeCreated {
  key: string;
  changeRequestId: string;
  started: boolean;
}

// A question as asked, with its choices, its level and the answer it holds.
export interface IntakeQuestionFacts {
  intakeId: string;
  workItemId: string;
  id: string;
  level: QuestionLevelName;
  // 'analyst', or the actor id of the person who set it; null while it is the default.
  levelSetBy: string | null;
  batch: number;
  question: string;
  why: string;
  affects: string[];
  choices: { id: string; label: string; detail: string }[];
  answer: { optionId: string } | { text: string } | { useRecommendation: true } | null;
  // True while its batch waits for an answer.
  waiting: boolean;
  askedAt: string;
}

export interface IntakeCommentFacts {
  anchor: string;
  createdAt: string;
}

export interface IntakeDecisionFacts {
  id: string;
  decision: string;
  chosen: string;
  reason: string;
  source: 'owner' | 'code' | 'default' | 'carried';
}

export class IntakeActionError extends DomainError {
  constructor(
    // The route's error code: an `IntakeRefusalCode`, or INTAKE_OPEN, QUESTION_NOT_FOUND,
    // APPROVE_INCOMPLETE.
    readonly code: string,
    // The HTTP status the route answers it with.
    readonly status: number,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'IntakeActionError';
  }
}

export interface IntakeActions {
  // The intake when it is the customer's; INTAKE_NOT_FOUND otherwise.
  read(id: string, customerId: string): Promise<IntakeFacts>;
  // The customer's newest intake of the work item (by when it was started), any status; null when
  // it has none. What an interrupted approved `intake_create` is recovered with.
  latestFor(customerId: string, workItemId: string): Promise<IntakeFacts | null>;
  start(
    customerId: string,
    workItemId: string,
    by: string | null,
    opts?: { purpose?: IntakeView['purpose']; reason?: string },
  ): Promise<IntakeFacts>;
  answer(
    id: string,
    customerId: string,
    answers: IntakeAnswerItem[],
    by: string | null,
  ): Promise<void>;
  // Every question the intake asked, oldest first.
  questions(id: string, customerId: string): Promise<IntakeQuestionFacts[]>;
  comments(id: string, customerId: string): Promise<IntakeCommentFacts[]>;
  decisions(id: string, customerId: string): Promise<IntakeDecisionFacts[]>;
  // The waiting batch of each of these work items' intakes that is asking.
  waitingQuestions(
    customerId: string,
    workItemIds: readonly string[],
  ): Promise<IntakeQuestionFacts[]>;
  // QUESTION_NOT_FOUND when the intake never asked it.
  setQuestionLevel(
    id: string,
    customerId: string,
    questionId: string,
    level: QuestionLevelName,
    by: string,
  ): Promise<IntakeQuestionFacts>;
  changeAnswer(
    id: string,
    customerId: string,
    questionId: string,
    answer: IntakeAnswer,
    by: string | null,
  ): Promise<void>;
  comment(
    id: string,
    customerId: string,
    anchor: string,
    text: string,
    by: string | null,
  ): Promise<void>;
  message(id: string, customerId: string, text: string, by: string | null): Promise<void>;
  skip(id: string, customerId: string, text: string, by: string | null): Promise<void>;
  approve(
    id: string,
    customerId: string,
    input: { version: number; titles?: Record<string, string> },
    by: string | null,
  ): Promise<IntakeCreated[]>;
  continueAsEpic(id: string, customerId: string, by: string | null): Promise<IntakeFacts>;
  close(id: string, customerId: string, by: string | null): Promise<IntakeFacts>;
  cancel(id: string, customerId: string, by: string | null): Promise<void>;
  // Opens a parked session again; `by` is logged when given.
  resume(id: string, customerId: string, by?: string | null): Promise<void>;
  // How far each pinned repository's default branch has moved since.
  behind(id: string, customerId: string): Promise<{ repositoryId: string; commits: number }[]>;

  // ── _plans/intake-reruns-and-ask-about-intake.md, Phase 5 ──
  explain(id: string, customerId: string): Promise<IntakeExplained>;
  // The version asked for, else the newest; null when there is none.
  proposal(id: string, customerId: string, version?: number): Promise<IntakeProposalVersion | null>;
  // The customer's intakes of the work item, newest first; WORK_ITEM_NOT_FOUND when it is not theirs.
  list(customerId: string, workItemId: string): Promise<IntakeFacts[]>;
  runAnchor(id: string, customerId: string): Promise<IntakeRunAnchor>;
  // "Run the analyst again" (2.4).
  rerun(id: string, customerId: string, by: string | null): Promise<IntakeFacts>;
  // The person's shape (3.4).
  decideShape(
    id: string,
    customerId: string,
    shape: 'one' | 'epic',
    by: string | null,
  ): Promise<IntakeFacts>;
  // Cancel and start a new one on the same work item (5.2).
  restart(
    id: string,
    customerId: string,
    by: string | null,
    opts?: { message?: string },
  ): Promise<{ cancelled: IntakeFacts; started: IntakeFacts }>;
}

let _impl: IntakeActions | undefined;

export function registerIntakeActions(impl: IntakeActions): void {
  _impl = impl;
}

export function getIntakeActions(): IntakeActions {
  if (!_impl) {
    throw new Error('IntakeActions not wired. Call wireApiPorts() first.');
  }
  return _impl;
}

export function resetIntakeActions(): void {
  _impl = undefined;
}
