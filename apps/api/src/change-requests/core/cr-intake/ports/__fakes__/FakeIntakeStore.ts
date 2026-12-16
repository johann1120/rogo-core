// The intake store in memory. It keeps its own state rather than the shared
// `core/ports/__fakes__/store.ts`: change request intake is a feature of its
// own (decision 1), and its fakes are registered beside the others by the
// test harness.
//
// It keeps what Postgres would keep: one open intake per work item (the
// partial unique index), numbers and versions that count on from the last,
// the approval claim won once, and a created change request recorded once per
// key. Every method runs to its end without awaiting, so a check and the
// write it guards cannot interleave with another call. The `IntakeStore`
// contract runs it and the Prisma store through the same cases.

import { randomUUID } from 'node:crypto';

import {
  type CreatedChangeRequest,
  type Intake,
  type IntakeComment,
  type IntakeDecision,
  type IntakeQuestion,
  type IntakeStatus,
  isOpenIntakeStatus,
  type ProposalVersion,
  type QuestionLevel,
} from '../../types.js';
import {
  type AnswerInput,
  type ApprovalClaim,
  type IIntakeStore,
  IntakeNotFoundError,
  IntakeOpenError,
  IntakeQuestionNotFoundError,
  type NewComment,
  type NewDecision,
  type NewIntake,
  type NewProposalVersion,
  type NewQuestion,
  type RecordChangeRequestInput,
  type StatusChange,
  type WorkItemReading,
} from '../IntakeStore.port.js';
import {
  answered,
  claimTakes,
  compareNumberedIds,
  compareQuestions,
  lostClaimOutcome,
  submitMoves,
  waitingBatchOf,
} from '../intake-store-rules.js';

export class FakeIntakeStore implements IIntakeStore {
  readonly intakes = new Map<string, Intake>();
  // Keyed by intake id. Proposal versions oldest first; comments in the order
  // written; the others by their own id or key.
  readonly proposalRows = new Map<string, ProposalVersion[]>();
  readonly questionRows = new Map<string, Map<string, IntakeQuestion>>();
  readonly decisionRows = new Map<string, Map<string, IntakeDecision>>();
  readonly commentRows = new Map<string, IntakeComment[]>();
  readonly createdRows = new Map<string, Map<string, CreatedChangeRequest>>();
  readonly engineDrafts = new Map<string, Record<string, unknown>>();

  async create(input: NewIntake): Promise<Intake> {
    this.refuseSecondOpen(input.workItemId, null);
    const numbers = this.of(input.workItemId).map((i) => i.number);
    const now = new Date();
    const intake: Intake = {
      id: randomUUID(),
      customerId: input.customerId,
      workItemId: input.workItemId,
      workItemRef: input.workItemRef,
      kind: input.kind,
      purpose: input.purpose ?? 'shape',
      reason: input.reason ?? null,
      failureReason: null,
      number: Math.max(0, ...numbers) + 1,
      status: 'reading',
      mode: input.mode,
      sessionKey: null,
      pinned: { ...input.pinned },
      doneWhen: structuredClone(input.doneWhen),
      workItemVersion: input.workItemVersion,
      workItemDigest: input.workItemDigest,
      assignments: input.assignments ? structuredClone(input.assignments) : null,
      verdict: null,
      submittedVersion: null,
      ownerRevision: 0,
      createdBy: input.createdBy,
      approvedBy: null,
      createdAt: now,
      updatedAt: now,
      approvedAt: null,
    };
    this.intakes.set(intake.id, intake);
    return structuredClone(intake);
  }

  async get(id: string): Promise<Intake | null> {
    const intake = this.intakes.get(id);
    return intake ? structuredClone(intake) : null;
  }

  async openFor(workItemId: string): Promise<Intake | null> {
    const open = this.of(workItemId).find((i) => isOpenIntakeStatus(i.status));
    return open ? structuredClone(open) : null;
  }

  async openIds(): Promise<string[]> {
    return [...this.intakes.values()]
      .filter((intake) => isOpenIntakeStatus(intake.status))
      .map((intake) => intake.id);
  }

  // The map keeps the order they were created in.
  async openForCustomer(customerId: string): Promise<Intake[]> {
    const open = [...this.intakes.values()].filter(
      (intake) => intake.customerId === customerId && isOpenIntakeStatus(intake.status),
    );
    return structuredClone(open);
  }

  async forWorkItem(workItemId: string): Promise<Intake[]> {
    const intakes = this.of(workItemId).toSorted((a, b) => b.number - a.number);
    return structuredClone(intakes);
  }

  async setStatus(
    id: string,
    status: IntakeStatus,
    change: StatusChange = {},
  ): Promise<Intake | null> {
    const intake = this.require(id);
    if (change.from && !change.from.includes(intake.status)) return null;
    this.moveTo(intake, status);
    if (status === 'approved') {
      intake.approvedAt = new Date();
      intake.approvedBy = change.approvedBy ?? null;
    }
    if (status === 'failed') intake.failureReason = change.failureReason ?? null;
    if (isOpenIntakeStatus(status)) intake.failureReason = null;
    return structuredClone(intake);
  }

  async claimApproval(id: string, version: number): Promise<ApprovalClaim> {
    const intake = this.require(id);
    const submitted = this.proposalRows.get(id)?.find((p) => p.version === version) ?? null;
    if (claimTakes(intake, version, submitted)) {
      this.moveTo(intake, 'approving');
      return { outcome: 'claimed', intake: structuredClone(intake) };
    }
    return { outcome: lostClaimOutcome(intake, version), intake: structuredClone(intake) };
  }

  async setSession(id: string, sessionKey: string | null): Promise<Intake> {
    const intake = this.require(id);
    intake.sessionKey = sessionKey;
    this.touch(intake);
    return structuredClone(intake);
  }

  async rereadWorkItem(id: string, reading: WorkItemReading): Promise<Intake> {
    const intake = this.require(id);
    intake.workItemRef = reading.workItemRef;
    intake.kind = reading.kind;
    intake.doneWhen = structuredClone(reading.doneWhen);
    intake.workItemVersion = reading.workItemVersion;
    intake.workItemDigest = reading.workItemDigest;
    intake.pinned = { ...reading.pinned };
    this.touch(intake);
    return structuredClone(intake);
  }

  // ── proposal versions ──

  async addProposal(intakeId: string, input: NewProposalVersion): Promise<ProposalVersion> {
    const intake = this.require(intakeId);
    const versions = this.proposalRows.get(intakeId) ?? [];
    const row: ProposalVersion = {
      intakeId,
      version: (versions.at(-1)?.version ?? 0) + 1,
      proposal: structuredClone(input.proposal),
      changed: [...input.changed],
      submitted: input.submitted === true,
      consumedRevision: input.submitted === true ? (input.consumedRevision ?? null) : null,
      createdAt: new Date(),
    };
    if (input.submitted === true && submitMoves(intake, input.consumedRevision)) {
      this.moveTo(intake, 'submitted');
      intake.submittedVersion = row.version;
      intake.verdict = input.verdict;
    }
    this.proposalRows.set(intakeId, [...versions, row]);
    return structuredClone(row);
  }

  async latestProposal(intakeId: string): Promise<ProposalVersion | null> {
    const latest = this.proposalRows.get(intakeId)?.at(-1);
    return latest ? structuredClone(latest) : null;
  }

  async proposalAt(intakeId: string, version: number): Promise<ProposalVersion | null> {
    const row = this.proposalRows.get(intakeId)?.find((p) => p.version === version);
    return row ? structuredClone(row) : null;
  }

  // ── questions ──

  async upsertQuestions(
    intakeId: string,
    questions: readonly NewQuestion[],
  ): Promise<IntakeQuestion[]> {
    this.require(intakeId);
    const rows = this.questionsOf(intakeId);
    const askedAt = new Date();
    for (const q of questions) {
      const before = rows.get(q.id);
      rows.set(q.id, {
        intakeId,
        id: q.id,
        batch: q.batch,
        question: q.question,
        why: q.why,
        affects: [...q.affects],
        location: q.location ?? null,
        options: structuredClone([...q.options]),
        level: q.level ?? before?.level ?? 'technical',
        levelSetBy: q.level === undefined ? (before?.levelSetBy ?? null) : (q.levelSetBy ?? null),
        answer: before?.answer ?? null,
        answeredBy: before?.answeredBy ?? null,
        answeredAt: before?.answeredAt ?? null,
        history: before?.history ?? [],
        callId: q.callId ?? null,
        askedAt,
      });
    }
    const ids = new Set(questions.map((q) => q.id));
    const batch = [...rows.values()].filter((q) => ids.has(q.id)).toSorted(compareQuestions);
    return structuredClone(batch);
  }

  async questions(intakeId: string): Promise<IntakeQuestion[]> {
    const rows = [...(this.questionRows.get(intakeId)?.values() ?? [])].toSorted(compareQuestions);
    return structuredClone(rows);
  }

  async setQuestionLevel(
    intakeId: string,
    questionId: string,
    level: QuestionLevel,
    by: string,
  ): Promise<IntakeQuestion> {
    const row = this.questionRows.get(intakeId)?.get(questionId);
    if (!row) throw new IntakeQuestionNotFoundError(intakeId, questionId);
    row.level = level;
    row.levelSetBy = by;
    return structuredClone(row);
  }

  async waitingBatch(intakeId: string): Promise<IntakeQuestion[] | null> {
    const waiting = waitingBatchOf([...(this.questionRows.get(intakeId)?.values() ?? [])]);
    return waiting ? structuredClone(waiting) : null;
  }

  async answer(
    intakeId: string,
    answers: readonly AnswerInput[],
    by: string | null,
  ): Promise<IntakeQuestion[]> {
    const intake = this.require(intakeId);
    const rows = this.questionsOf(intakeId);
    // Every question first, so a batch naming one the intake never asked
    // writes nothing.
    for (const a of answers) {
      if (!rows.has(a.questionId)) throw new IntakeQuestionNotFoundError(intakeId, a.questionId);
    }
    const at = new Date();
    const written = new Map<string, IntakeQuestion>();
    for (const a of answers) {
      const current = rows.get(a.questionId);
      if (!current) continue;
      const next = answered(current, structuredClone(a.answer), by, at);
      rows.set(a.questionId, next);
      written.set(a.questionId, next);
    }
    intake.ownerRevision += 1;
    return structuredClone([...written.values()].toSorted(compareQuestions));
  }

  // ── decisions and comments ──

  async upsertDecisions(
    intakeId: string,
    decisions: readonly NewDecision[],
  ): Promise<IntakeDecision[]> {
    this.require(intakeId);
    let rows = this.decisionRows.get(intakeId);
    if (!rows) {
      rows = new Map();
      this.decisionRows.set(intakeId, rows);
    }
    for (const d of decisions) {
      rows.set(d.id, {
        intakeId,
        id: d.id,
        decision: d.decision,
        chosen: d.chosen,
        reason: d.reason,
        source: d.source,
        questionId: d.questionId ?? null,
        location: d.location ?? null,
        basedOnRevision: d.basedOnRevision ?? null,
      });
    }
    const ids = new Set(decisions.map((d) => d.id));
    const written = [...rows.values()]
      .filter((d) => ids.has(d.id))
      .toSorted((a, b) => compareNumberedIds(a.id, b.id));
    return structuredClone(written);
  }

  async decisions(intakeId: string): Promise<IntakeDecision[]> {
    const rows = [...(this.decisionRows.get(intakeId)?.values() ?? [])].toSorted((a, b) =>
      compareNumberedIds(a.id, b.id),
    );
    return structuredClone(rows);
  }

  async addComment(intakeId: string, comment: NewComment): Promise<IntakeComment> {
    const intake = this.require(intakeId);
    intake.ownerRevision += 1;
    const row: IntakeComment = {
      id: randomUUID(),
      intakeId,
      anchor: comment.anchor,
      text: comment.text,
      by: comment.by,
      createdAt: new Date(),
    };
    this.commentRows.set(intakeId, [...(this.commentRows.get(intakeId) ?? []), row]);
    return structuredClone(row);
  }

  async comments(intakeId: string): Promise<IntakeComment[]> {
    return structuredClone(this.commentRows.get(intakeId) ?? []);
  }

  // ── the change requests approving created ──

  async recordChangeRequest(
    intakeId: string,
    input: RecordChangeRequestInput,
  ): Promise<CreatedChangeRequest> {
    this.require(intakeId);
    // A CR is recorded by one intake, under one key (the unique key on
    // `change_request_id`). One another intake recorded moves to this one: a
    // rework restated it (stage 4, 9b).
    for (const [id, rows] of this.createdRows) {
      for (const [key, row] of rows) {
        if (row.changeRequestId !== input.changeRequestId) continue;
        if (id !== intakeId) rows.delete(key);
        else if (key !== input.key) {
          throw new Error(`change request ${input.changeRequestId} is recorded already`);
        }
      }
    }
    let rows = this.createdRows.get(intakeId);
    if (!rows) {
      rows = new Map();
      this.createdRows.set(intakeId, rows);
    }
    const before = rows.get(input.key);
    const row: CreatedChangeRequest = {
      intakeId,
      key: input.key,
      position: input.position,
      repositoryId: input.repositoryId,
      title: input.title,
      changeRequestId: input.changeRequestId,
      linked: input.linked,
      startedAt: input.startedAt ?? before?.startedAt ?? null,
      createdAt: before?.createdAt ?? new Date(),
    };
    rows.set(input.key, row);
    return structuredClone(row);
  }

  async changeRequests(intakeId: string): Promise<CreatedChangeRequest[]> {
    const rows = [...(this.createdRows.get(intakeId)?.values() ?? [])].toSorted(
      (a, b) => a.position - b.position,
    );
    return structuredClone(rows);
  }

  async byChangeRequest(changeRequestId: string): Promise<Intake | null> {
    for (const [intakeId, rows] of this.createdRows) {
      for (const row of rows.values()) {
        if (row.changeRequestId === changeRequestId) return this.get(intakeId);
      }
    }
    return null;
  }

  // ── the contract engine's draft of a run ──

  async readEngineDraft(id: string): Promise<Record<string, unknown> | null> {
    const draft = this.engineDrafts.get(id);
    return draft ? structuredClone(draft) : null;
  }

  async mergeEngineDraft(id: string, patch: Record<string, unknown>): Promise<void> {
    this.require(id);
    this.engineDrafts.set(id, { ...this.engineDrafts.get(id), ...structuredClone(patch) });
  }

  // ── inside ──

  private of(workItemId: string): Intake[] {
    return [...this.intakes.values()].filter((i) => i.workItemId === workItemId);
  }

  private require(id: string): Intake {
    const intake = this.intakes.get(id);
    if (!intake) throw new IntakeNotFoundError(id);
    return intake;
  }

  private questionsOf(intakeId: string): Map<string, IntakeQuestion> {
    let rows = this.questionRows.get(intakeId);
    if (!rows) {
      rows = new Map();
      this.questionRows.set(intakeId, rows);
    }
    return rows;
  }

  // What the partial unique index refuses: an open intake beside another open
  // one of the same work item.
  private refuseSecondOpen(workItemId: string, exceptId: string | null): void {
    const open = this.of(workItemId).find((i) => i.id !== exceptId && isOpenIntakeStatus(i.status));
    if (open) throw new IntakeOpenError(workItemId, structuredClone(open));
  }

  private moveTo(intake: Intake, status: IntakeStatus): void {
    if (isOpenIntakeStatus(status)) this.refuseSecondOpen(intake.workItemId, intake.id);
    intake.status = status;
    this.touch(intake);
  }

  // As `@updatedAt` does: every write of the intake's row moves it on.
  private touch(intake: Intake): void {
    intake.updatedAt = new Date(Math.max(Date.now(), intake.updatedAt.getTime() + 1));
  }
}
