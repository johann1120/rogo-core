// The intake store, telling the Dashboard when an intake changed
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6b).
//
// A decorator on the port rather than a call in `IntakeService`: the service
// is not the only writer. The analyst's own tools move the status inside its
// run, a failed headless run sets `failed`, and a headless run executes in the
// worker, where no socket exists. Every writer goes through the store, so the
// signal is sent here, over `WorkSignal`, which reaches the api from either
// process.
//
// It signals after the writes that change what the Dashboard shows: an intake
// made, a status moved, an approval claimed, a proposal version written (a draft
// too: the Product site shows it), decisions recorded, a batch of questions
// asked. A write that moved nothing (a guarded `setStatus` that matched no
// status, a lost claim) signals nothing, and no read does. A failed signal is logged and never fails the write: the page
// re-reads every minute anyway.

import type { WorkSignal } from '../../../dispatch/core/ports/WorkSignal.port.js';
import { withRunContext } from '../../../run-context.js';

import type {
  AnswerInput,
  ApprovalClaim,
  IIntakeStore,
  NewComment,
  NewDecision,
  NewIntake,
  NewProposalVersion,
  NewQuestion,
  RecordChangeRequestInput,
  StatusChange,
  WorkItemReading,
} from './ports/IntakeStore.port.js';
import type {
  CreatedChangeRequest,
  Intake,
  IntakeComment,
  IntakeDecision,
  IntakeQuestion,
  IntakeStatus,
  ProposalVersion,
  QuestionLevel,
} from './types.js';

type Warn = (message: string, fields: Record<string, unknown>) => void;

export class SignallingIntakeStore implements IIntakeStore {
  constructor(
    private readonly inner: IIntakeStore,
    private readonly signal: WorkSignal,
    private readonly warn: Warn,
  ) {}

  // ── the writes that signal ──

  async create(input: NewIntake): Promise<Intake> {
    const intake = await this.inner.create(input);
    await this.changed(intake);
    return intake;
  }

  async setStatus(id: string, status: IntakeStatus, change?: StatusChange): Promise<Intake | null> {
    const intake = await this.inner.setStatus(id, status, change);
    if (intake !== null) await this.changed(intake);
    return intake;
  }

  async claimApproval(id: string, version: number): Promise<ApprovalClaim> {
    const claim = await this.inner.claimApproval(id, version);
    if (claim.outcome === 'claimed') await this.changed(claim.intake);
    return claim;
  }

  async addProposal(intakeId: string, version: NewProposalVersion): Promise<ProposalVersion> {
    const added = await this.inner.addProposal(intakeId, version);
    await this.changedById(intakeId);
    return added;
  }

  async upsertQuestions(
    intakeId: string,
    questions: readonly NewQuestion[],
  ): Promise<IntakeQuestion[]> {
    const asked = await this.inner.upsertQuestions(intakeId, questions);
    await this.changedById(intakeId);
    return asked;
  }

  async setQuestionLevel(
    intakeId: string,
    questionId: string,
    level: QuestionLevel,
    by: string,
  ): Promise<IntakeQuestion> {
    const set = await this.inner.setQuestionLevel(intakeId, questionId, level, by);
    await this.changedById(intakeId);
    return set;
  }

  async upsertDecisions(
    intakeId: string,
    decisions: readonly NewDecision[],
  ): Promise<IntakeDecision[]> {
    const written = await this.inner.upsertDecisions(intakeId, decisions);
    await this.changedById(intakeId);
    return written;
  }

  // ── everything else passes straight through ──

  get(id: string): Promise<Intake | null> {
    return this.inner.get(id);
  }

  openFor(workItemId: string): Promise<Intake | null> {
    return this.inner.openFor(workItemId);
  }

  forWorkItem(workItemId: string): Promise<Intake[]> {
    return this.inner.forWorkItem(workItemId);
  }

  openIds(): Promise<string[]> {
    return this.inner.openIds();
  }

  openForCustomer(customerId: string): Promise<Intake[]> {
    return this.inner.openForCustomer(customerId);
  }

  setSession(id: string, sessionKey: string | null): Promise<Intake> {
    return this.inner.setSession(id, sessionKey);
  }

  rereadWorkItem(id: string, reading: WorkItemReading): Promise<Intake> {
    return this.inner.rereadWorkItem(id, reading);
  }

  latestProposal(intakeId: string): Promise<ProposalVersion | null> {
    return this.inner.latestProposal(intakeId);
  }

  proposalAt(intakeId: string, version: number): Promise<ProposalVersion | null> {
    return this.inner.proposalAt(intakeId, version);
  }

  questions(intakeId: string): Promise<IntakeQuestion[]> {
    return this.inner.questions(intakeId);
  }

  waitingBatch(intakeId: string): Promise<IntakeQuestion[] | null> {
    return this.inner.waitingBatch(intakeId);
  }

  answer(
    intakeId: string,
    answers: readonly AnswerInput[],
    by: string | null,
  ): Promise<IntakeQuestion[]> {
    return this.inner.answer(intakeId, answers, by);
  }

  decisions(intakeId: string): Promise<IntakeDecision[]> {
    return this.inner.decisions(intakeId);
  }

  addComment(intakeId: string, comment: NewComment): Promise<IntakeComment> {
    return this.inner.addComment(intakeId, comment);
  }

  comments(intakeId: string): Promise<IntakeComment[]> {
    return this.inner.comments(intakeId);
  }

  recordChangeRequest(
    intakeId: string,
    input: RecordChangeRequestInput,
  ): Promise<CreatedChangeRequest> {
    return this.inner.recordChangeRequest(intakeId, input);
  }

  changeRequests(intakeId: string): Promise<CreatedChangeRequest[]> {
    return this.inner.changeRequests(intakeId);
  }

  byChangeRequest(changeRequestId: string): Promise<Intake | null> {
    return this.inner.byChangeRequest(changeRequestId);
  }

  readEngineDraft(id: string): Promise<Record<string, unknown> | null> {
    return this.inner.readEngineDraft(id);
  }

  mergeEngineDraft(id: string, patch: Record<string, unknown>): Promise<void> {
    return this.inner.mergeEngineDraft(id, patch);
  }

  // ── the signal ──

  // The write returned something other than the intake: read it for its
  // customer. A failed read is a failed signal.
  private async changedById(intakeId: string): Promise<void> {
    try {
      const intake = await this.inner.get(intakeId);
      if (intake !== null) await this.changed(intake);
    } catch (error) {
      this.failed(intakeId, error);
    }
  }

  private async changed(intake: Intake): Promise<void> {
    try {
      await this.signal.changed(intake.customerId, { type: 'intake', id: intake.id });
    } catch (error) {
      this.failed(intake.id, error);
    }
  }

  // In the intake's frame (run-logging 9.1): the line carries `intakeId` from it.
  private failed(intakeId: string, error: unknown): void {
    withRunContext({ intakeId }, () => {
      this.warn('cr_intake.signal_failed', { err: error });
    });
  }
}
