// Change request intake's intakes in Postgres, schema `change_requests`
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4e).
//
// One open intake per work item is the partial unique index
// `intakes_one_open_per_work_item` (SQL only, 20260928020000_cr_intake). The
// store checks first and names the open one; a start that races past the
// check meets the index, and its unique violation becomes the same
// `IntakeOpenError`. A number taken twice by two racing starts meets the
// unique key on (work item, number) instead: the loser is refused the same
// way, since the winner is open.
//
// The approval claim is one conditional UPDATE, so exactly one of two
// approves moves it. A proposal version and the answers of a batch take the
// intake's row lock (`SELECT … FOR UPDATE`) first, so versions count on one
// at a time and no answer is lost from a question's history.
//
// The JSON columns are written only here, in the shapes `types.ts` names; they
// are read back as those shapes, the dates in an answer's history from their
// ISO strings. The VarChar enums are checked against their lists on the way
// out, as the migration's CHECKs hold them on the way in.

import type { Prisma, PrismaClient } from '@prisma/client';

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
} from '../../../../core/cr-intake/ports/IntakeStore.port.js';
import {
  answered,
  claimTakes,
  compareNumberedIds,
  compareQuestions,
  lostClaimOutcome,
  submitMoves,
  waitingBatchOf,
} from '../../../../core/cr-intake/ports/intake-store-rules.js';
import {
  type CreatedChangeRequest,
  DECISION_SOURCES,
  type DoneWhenLine,
  type GivenAnswer,
  INTAKE_KINDS,
  INTAKE_MODES,
  INTAKE_PURPOSES,
  INTAKE_STATUSES,
  INTAKE_VERDICTS,
  type Intake,
  type IntakeAssignment,
  type IntakeComment,
  type IntakeDecision,
  type IntakeQuestion,
  type IntakeStatus,
  isOpenIntakeStatus,
  type PinnedCommits,
  type ProposalJson,
  type ProposalVersion,
  type QuestionAnswer,
  type QuestionLevel,
  type QuestionOption,
} from '../../../../core/cr-intake/types.js';

type Tx = Prisma.TransactionClient;
type IntakeRow = Prisma.IntakeGetPayload<{ omit: { engineDraft: true } }>;
type ProposalRow = Prisma.IntakeProposalGetPayload<object>;
type QuestionRow = Prisma.IntakeQuestionGetPayload<object>;
type DecisionRow = Prisma.IntakeDecisionGetPayload<object>;
type CommentRow = Prisma.IntakeCommentGetPayload<object>;
type CreatedRow = Prisma.IntakeChangeRequestGetPayload<object>;

// The engine's draft is read and written on its own; an intake is read without it.
const OMIT = { engineDraft: true } as const;

const OPEN_STATUSES = INTAKE_STATUSES.filter(isOpenIntakeStatus);

function isUniqueViolation(error: unknown): boolean {
  return codeOf(error) === 'P2002';
}

function isForeignKeyViolation(error: unknown): boolean {
  return codeOf(error) === 'P2003';
}

// `update` on a row that is not there.
function isNotFound(error: unknown): boolean {
  return codeOf(error) === 'P2025';
}

function codeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null
    ? (error as { code?: unknown }).code
    : undefined;
}

function member<T extends string>(list: readonly T[], value: string, what: string): T {
  const found = list.find((v) => v === value);
  if (found === undefined) throw new Error(`cr_intake: unknown ${what} '${value}'`);
  return found;
}

// What this store wrote, handed to Prisma as JSON.
function json(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

function intakeOf(row: IntakeRow): Intake {
  return {
    id: row.id,
    customerId: row.customerId,
    workItemId: row.workItemId,
    workItemRef: row.workItemRef,
    kind: member(INTAKE_KINDS, row.kind, 'kind'),
    purpose: member(INTAKE_PURPOSES, row.purpose, 'purpose'),
    reason: row.reason,
    failureReason: row.failureReason,
    number: row.number,
    status: member(INTAKE_STATUSES, row.status, 'status'),
    mode: member(INTAKE_MODES, row.mode, 'mode'),
    sessionKey: row.sessionKey,
    pinned: row.pinned as PinnedCommits,
    doneWhen: row.doneWhen as unknown as DoneWhenLine[],
    workItemVersion: row.workItemVersion,
    workItemDigest: row.workItemDigest,
    assignments:
      row.assignments === null ? null : (row.assignments as unknown as IntakeAssignment[]),
    verdict: row.verdict === null ? null : member(INTAKE_VERDICTS, row.verdict, 'verdict'),
    submittedVersion: row.submittedVersion,
    ownerRevision: row.ownerRevision,
    createdBy: row.createdBy,
    approvedBy: row.approvedBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    approvedAt: row.approvedAt,
  };
}

function proposalOf(row: ProposalRow): ProposalVersion {
  return {
    intakeId: row.intakeId,
    version: row.version,
    proposal: row.proposal as ProposalJson,
    changed: row.changed as string[],
    submitted: row.submitted,
    consumedRevision: row.consumedRevision,
    createdAt: row.createdAt,
  };
}

// An answer's history as stored: the time as an ISO string.
interface StoredAnswer {
  answer: QuestionAnswer;
  answeredBy: string | null;
  answeredAt: string;
}

function questionOf(row: QuestionRow): IntakeQuestion {
  return {
    intakeId: row.intakeId,
    id: row.id,
    level: row.level === 'product' ? 'product' : 'technical',
    levelSetBy: row.levelSetBy,
    batch: row.batch,
    question: row.question,
    why: row.why,
    affects: row.affects as string[],
    location: row.location,
    options: row.options as unknown as QuestionOption[],
    answer: row.answer === null ? null : (row.answer as QuestionAnswer),
    answeredBy: row.answeredBy,
    answeredAt: row.answeredAt,
    history: (row.history as unknown as StoredAnswer[]).map((h) => ({
      answer: h.answer,
      answeredBy: h.answeredBy,
      answeredAt: new Date(h.answeredAt),
    })),
    callId: row.callId,
    askedAt: row.askedAt,
  };
}

function storedHistory(history: readonly GivenAnswer[]): StoredAnswer[] {
  return history.map((h) => ({
    answer: h.answer,
    answeredBy: h.answeredBy,
    answeredAt: h.answeredAt.toISOString(),
  }));
}

function decisionOf(row: DecisionRow): IntakeDecision {
  return {
    intakeId: row.intakeId,
    id: row.id,
    decision: row.decision,
    chosen: row.chosen,
    reason: row.reason,
    source: member(DECISION_SOURCES, row.source, 'decision source'),
    questionId: row.questionId,
    location: row.location,
    basedOnRevision: row.basedOnRevision,
  };
}

function commentOf(row: CommentRow): IntakeComment {
  return {
    id: row.id,
    intakeId: row.intakeId,
    anchor: row.anchor,
    text: row.text,
    by: row.by,
    createdAt: row.createdAt,
  };
}

function createdOf(row: CreatedRow): CreatedChangeRequest {
  return {
    intakeId: row.intakeId,
    key: row.key,
    position: row.position,
    repositoryId: row.repositoryId,
    title: row.title,
    changeRequestId: row.changeRequestId,
    linked: row.linked,
    startedAt: row.startedAt,
    createdAt: row.createdAt,
  };
}

function readingColumns(reading: WorkItemReading) {
  return {
    workItemRef: reading.workItemRef,
    kind: reading.kind,
    doneWhen: json(reading.doneWhen),
    workItemVersion: reading.workItemVersion,
    workItemDigest: reading.workItemDigest,
    pinned: json(reading.pinned),
  };
}

export class PrismaIntakeStore implements IIntakeStore {
  constructor(private readonly prisma: PrismaClient) {}

  async create(input: NewIntake): Promise<Intake> {
    const open = await this.openFor(input.workItemId);
    if (open) throw new IntakeOpenError(input.workItemId, open);
    const last = await this.prisma.intake.aggregate({
      where: { workItemId: input.workItemId },
      _max: { number: true },
    });
    try {
      const row = await this.prisma.intake.create({
        data: {
          customerId: input.customerId,
          workItemId: input.workItemId,
          number: (last._max.number ?? 0) + 1,
          mode: input.mode,
          purpose: input.purpose ?? 'shape',
          reason: input.reason ?? null,
          ...readingColumns(input),
          ...(input.assignments ? { assignments: json(input.assignments) } : {}),
          createdBy: input.createdBy,
        },
        omit: OMIT,
      });
      return intakeOf(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new IntakeOpenError(input.workItemId, await this.openFor(input.workItemId));
      }
      throw error;
    }
  }

  async get(id: string): Promise<Intake | null> {
    const row = await this.prisma.intake.findUnique({ where: { id }, omit: OMIT });
    return row ? intakeOf(row) : null;
  }

  async openFor(workItemId: string): Promise<Intake | null> {
    const row = await this.prisma.intake.findFirst({
      where: { workItemId, status: { in: OPEN_STATUSES } },
      omit: OMIT,
    });
    return row ? intakeOf(row) : null;
  }

  async openIds(): Promise<string[]> {
    const rows = await this.prisma.intake.findMany({
      where: { status: { in: OPEN_STATUSES } },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  // On the (customer_id, status) index.
  async openForCustomer(customerId: string): Promise<Intake[]> {
    const rows = await this.prisma.intake.findMany({
      where: { customerId, status: { in: OPEN_STATUSES } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      omit: OMIT,
    });
    return rows.map((row) => intakeOf(row));
  }

  async forWorkItem(workItemId: string): Promise<Intake[]> {
    const rows = await this.prisma.intake.findMany({
      where: { workItemId },
      orderBy: { number: 'desc' },
      omit: OMIT,
    });
    return rows.map((row) => intakeOf(row));
  }

  async setStatus(
    id: string,
    status: IntakeStatus,
    change: StatusChange = {},
  ): Promise<Intake | null> {
    const current = await this.get(id);
    if (!current) throw new IntakeNotFoundError(id);
    const approved = status === 'approved' && {
      approvedAt: new Date(),
      approvedBy: change.approvedBy ?? null,
    };
    const failed = status === 'failed' && { failureReason: change.failureReason ?? null };
    // Open again (a rerun of a failed one, _plans/intake-reruns-and-ask-about-intake.md 2.4): the
    // stale failure goes.
    const reopened = isOpenIntakeStatus(status) && { failureReason: null };
    const moved = await this.refusingSecondOpen(id, () =>
      this.prisma.intake.updateMany({
        where: { id, ...(change.from && { status: { in: [...change.from] } }) },
        data: { status, ...approved, ...failed, ...reopened },
      }),
    );
    if (moved.count === 0) {
      if (change.from) return null;
      throw new IntakeNotFoundError(id);
    }
    return this.get(id);
  }

  // Under the intake's row lock, so an owner write (which takes the same lock) lands wholly before
  // or after the claim (1.7).
  async claimApproval(id: string, version: number): Promise<ApprovalClaim> {
    const claimed = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, id);
      const row = await tx.intake.findUnique({ where: { id }, omit: OMIT });
      if (!row) throw new IntakeNotFoundError(id);
      const submitted = await tx.intakeProposal.findUnique({
        where: { intakeId_version: { intakeId: id, version } },
        select: { consumedRevision: true },
      });
      if (!claimTakes(intakeOf(row), version, submitted)) return false;
      await tx.intake.update({ where: { id }, data: { status: 'approving' } });
      return true;
    });
    const intake = await this.get(id);
    if (!intake) throw new IntakeNotFoundError(id);
    if (claimed) return { outcome: 'claimed', intake };
    return { outcome: lostClaimOutcome(intake, version), intake };
  }

  async setSession(id: string, sessionKey: string | null): Promise<Intake> {
    return this.updateIntake(id, { sessionKey });
  }

  async rereadWorkItem(id: string, reading: WorkItemReading): Promise<Intake> {
    return this.updateIntake(id, readingColumns(reading));
  }

  // ── proposal versions ──

  async addProposal(intakeId: string, input: NewProposalVersion): Promise<ProposalVersion> {
    return this.refusingSecondOpen(intakeId, () =>
      this.prisma.$transaction(async (tx) => {
        await this.lock(tx, intakeId);
        const last = await tx.intakeProposal.aggregate({
          where: { intakeId },
          _max: { version: true },
        });
        const version = (last._max.version ?? 0) + 1;
        const row = await tx.intakeProposal.create({
          data: {
            intakeId,
            version,
            proposal: json(input.proposal),
            changed: json(input.changed),
            submitted: input.submitted === true,
            consumedRevision: input.submitted === true ? (input.consumedRevision ?? null) : null,
          },
        });
        const current =
          input.submitted === true
            ? await tx.intake.findUnique({
                where: { id: intakeId },
                select: { status: true, ownerRevision: true },
              })
            : null;
        if (
          input.submitted === true &&
          current !== null &&
          submitMoves(
            {
              status: member(INTAKE_STATUSES, current.status, 'status'),
              ownerRevision: current.ownerRevision,
            },
            input.consumedRevision,
          )
        ) {
          await tx.intake.update({
            where: { id: intakeId },
            data: { status: 'submitted', submittedVersion: version, verdict: input.verdict },
          });
        }
        return proposalOf(row);
      }),
    );
  }

  async latestProposal(intakeId: string): Promise<ProposalVersion | null> {
    const row = await this.prisma.intakeProposal.findFirst({
      where: { intakeId },
      orderBy: { version: 'desc' },
    });
    return row ? proposalOf(row) : null;
  }

  async proposalAt(intakeId: string, version: number): Promise<ProposalVersion | null> {
    const row = await this.prisma.intakeProposal.findUnique({
      where: { intakeId_version: { intakeId, version } },
    });
    return row ? proposalOf(row) : null;
  }

  // ── questions ──

  async upsertQuestions(
    intakeId: string,
    questions: readonly NewQuestion[],
  ): Promise<IntakeQuestion[]> {
    const askedAt = new Date();
    const rows = await this.childWrite(intakeId, () =>
      this.prisma.$transaction(
        questions.map((q) => {
          const asked = {
            batch: q.batch,
            question: q.question,
            why: q.why,
            affects: json(q.affects),
            location: q.location ?? null,
            options: json(q.options),
            callId: q.callId ?? null,
            askedAt,
            ...(q.level === undefined ? {} : { level: q.level, levelSetBy: q.levelSetBy ?? null }),
          };
          return this.prisma.intakeQuestion.upsert({
            where: { intakeId_id: { intakeId, id: q.id } },
            create: { intakeId, id: q.id, ...asked },
            update: asked,
          });
        }),
      ),
    );
    return rows.map((row) => questionOf(row)).toSorted(compareQuestions);
  }

  async questions(intakeId: string): Promise<IntakeQuestion[]> {
    const rows = await this.prisma.intakeQuestion.findMany({ where: { intakeId } });
    return rows.map((row) => questionOf(row)).toSorted(compareQuestions);
  }

  async setQuestionLevel(
    intakeId: string,
    questionId: string,
    level: QuestionLevel,
    by: string,
  ): Promise<IntakeQuestion> {
    const written = await this.prisma.intakeQuestion.updateMany({
      where: { intakeId, id: questionId },
      data: { level, levelSetBy: by },
    });
    if (written.count === 0) throw new IntakeQuestionNotFoundError(intakeId, questionId);
    const row = await this.prisma.intakeQuestion.findUniqueOrThrow({
      where: { intakeId_id: { intakeId, id: questionId } },
    });
    return questionOf(row);
  }

  async waitingBatch(intakeId: string): Promise<IntakeQuestion[] | null> {
    return waitingBatchOf(await this.questions(intakeId));
  }

  async answer(
    intakeId: string,
    answers: readonly AnswerInput[],
    by: string | null,
  ): Promise<IntakeQuestion[]> {
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, intakeId);
      const ids = answers.map((a) => a.questionId);
      const rows = await tx.intakeQuestion.findMany({ where: { intakeId, id: { in: ids } } });
      const current = new Map(rows.map((r) => [r.id, questionOf(r)]));
      const missing = ids.find((id) => !current.has(id));
      if (missing !== undefined) throw new IntakeQuestionNotFoundError(intakeId, missing);
      const at = new Date();
      const written = new Map<string, IntakeQuestion>();
      for (const a of answers) {
        const before = written.get(a.questionId) ?? current.get(a.questionId);
        if (!before) continue;
        const next = answered(before, a.answer, by, at);
        written.set(a.questionId, next);
      }
      for (const q of written.values()) {
        await tx.intakeQuestion.update({
          where: { intakeId_id: { intakeId, id: q.id } },
          data: {
            answer: json(q.answer),
            answeredBy: q.answeredBy,
            answeredAt: q.answeredAt,
            history: json(storedHistory(q.history)),
          },
        });
      }
      await tx.intake.update({
        where: { id: intakeId },
        data: { ownerRevision: { increment: 1 } },
      });
      return [...written.values()].toSorted(compareQuestions);
    });
  }

  // ── decisions and comments ──

  async upsertDecisions(
    intakeId: string,
    decisions: readonly NewDecision[],
  ): Promise<IntakeDecision[]> {
    const rows = await this.childWrite(intakeId, () =>
      this.prisma.$transaction(
        decisions.map((d) => {
          const fields = {
            decision: d.decision,
            chosen: d.chosen,
            reason: d.reason,
            source: d.source,
            questionId: d.questionId ?? null,
            location: d.location ?? null,
            basedOnRevision: d.basedOnRevision ?? null,
          };
          return this.prisma.intakeDecision.upsert({
            where: { intakeId_id: { intakeId, id: d.id } },
            create: { intakeId, id: d.id, ...fields },
            update: fields,
          });
        }),
      ),
    );
    return rows.map((row) => decisionOf(row)).toSorted((a, b) => compareNumberedIds(a.id, b.id));
  }

  async decisions(intakeId: string): Promise<IntakeDecision[]> {
    const rows = await this.prisma.intakeDecision.findMany({ where: { intakeId } });
    return rows.map((row) => decisionOf(row)).toSorted((a, b) => compareNumberedIds(a.id, b.id));
  }

  // With the owner revision, under the intake's row lock (1.7).
  async addComment(intakeId: string, comment: NewComment): Promise<IntakeComment> {
    const row = await this.childWrite(intakeId, () =>
      this.prisma.$transaction(async (tx) => {
        await this.lock(tx, intakeId);
        const created = await tx.intakeComment.create({
          data: { intakeId, anchor: comment.anchor, text: comment.text, by: comment.by },
        });
        await tx.intake.update({
          where: { id: intakeId },
          data: { ownerRevision: { increment: 1 } },
        });
        return created;
      }),
    );
    return commentOf(row);
  }

  async comments(intakeId: string): Promise<IntakeComment[]> {
    const rows = await this.prisma.intakeComment.findMany({
      where: { intakeId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => commentOf(row));
  }

  // ── the change requests approving created ──

  async recordChangeRequest(
    intakeId: string,
    input: RecordChangeRequestInput,
  ): Promise<CreatedChangeRequest> {
    const fields = {
      position: input.position,
      repositoryId: input.repositoryId,
      title: input.title,
      changeRequestId: input.changeRequestId,
      linked: input.linked,
    };
    const row = await this.childWrite(intakeId, () =>
      this.prisma.$transaction(async (tx) => {
        // A change request another intake recorded moves to this one: a rework restated it, and
        // its brief is now this intake's (stage 4, 9b). One intake records a CR at a time.
        await tx.intakeChangeRequest.deleteMany({
          where: { changeRequestId: input.changeRequestId, intakeId: { not: intakeId } },
        });
        return tx.intakeChangeRequest.upsert({
          where: { intakeId_key: { intakeId, key: input.key } },
          create: {
            intakeId,
            key: input.key,
            ...fields,
            startedAt: input.startedAt ?? null,
            createdAt: new Date(),
          },
          // `createdAt` stays the first record's; `startedAt` is never cleared.
          update: { ...fields, ...(input.startedAt && { startedAt: input.startedAt }) },
        });
      }),
    );
    return createdOf(row);
  }

  async changeRequests(intakeId: string): Promise<CreatedChangeRequest[]> {
    const rows = await this.prisma.intakeChangeRequest.findMany({
      where: { intakeId },
      orderBy: { position: 'asc' },
    });
    return rows.map((row) => createdOf(row));
  }

  async byChangeRequest(changeRequestId: string): Promise<Intake | null> {
    const row = await this.prisma.intakeChangeRequest.findUnique({
      where: { changeRequestId },
      select: { intake: { omit: OMIT } },
    });
    return row ? intakeOf(row.intake) : null;
  }

  // ── the contract engine's draft of a run ──

  async readEngineDraft(id: string): Promise<Record<string, unknown> | null> {
    const row = await this.prisma.intake.findUnique({
      where: { id },
      select: { engineDraft: true },
    });
    const draft = row?.engineDraft;
    return draft === null || draft === undefined ? null : (draft as Record<string, unknown>);
  }

  // One statement, as `mergeOutputData` merges a CR's draft: concurrent
  // merges of different keys both land.
  async mergeEngineDraft(id: string, patch: Record<string, unknown>): Promise<void> {
    const rows = await this.prisma.$executeRaw`
      UPDATE change_requests.intakes
      SET engine_draft = COALESCE(engine_draft, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb
      WHERE id = ${id}::uuid`;
    if (rows === 0) throw new IntakeNotFoundError(id);
  }

  // ── inside ──

  // Takes the intake's row lock for the rest of the transaction.
  private async lock(tx: Tx, id: string): Promise<void> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM change_requests.intakes WHERE id = ${id}::uuid FOR UPDATE`;
    if (locked.length === 0) throw new IntakeNotFoundError(id);
  }

  private async updateIntake(id: string, data: Prisma.IntakeUpdateInput): Promise<Intake> {
    try {
      return intakeOf(await this.prisma.intake.update({ where: { id }, data, omit: OMIT }));
    } catch (error) {
      if (isNotFound(error)) throw new IntakeNotFoundError(id);
      throw error;
    }
  }

  // A write of a row of the intake: the foreign key refusing it means there
  // is no such intake.
  private async childWrite<T>(intakeId: string, write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (isForeignKeyViolation(error)) throw new IntakeNotFoundError(intakeId);
      throw error;
    }
  }

  // A write that can move an intake to an open status: the partial unique
  // index refusing it becomes `IntakeOpenError`, naming the open one.
  private async refusingSecondOpen<T>(intakeId: string, write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const intake = await this.get(intakeId);
      if (!intake) throw error;
      throw new IntakeOpenError(intake.workItemId, await this.openFor(intake.workItemId));
    }
  }
}
