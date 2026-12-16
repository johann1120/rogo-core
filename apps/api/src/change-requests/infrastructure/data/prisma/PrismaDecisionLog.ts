// The decision record in Postgres (_plans/jev/jev-pilots-implementation.md 2.3), beside the ask
// record: one `change_requests.model_decisions` row per (purpose, subject), claimed before the call,
// and its `change_requests.decision_labels`, one per (decision, question, source). Best-effort as a
// whole: `decide()` bounds every call by DECIDE_TIMEOUT_MS, and a write that fails only logs.

import { Prisma, type PrismaClient } from '@prisma/client';
import { getLogger } from '../../../../logger.js';

import type {
  ClaimResult,
  DecisionAttempt,
  DecisionClaim,
  DecisionCompletion,
  DecisionLabel,
  DecisionOutcome,
  DecisionReportRow,
  DecisionRow,
  DeclaredMode,
  IDecisionLog,
  LabelSource,
} from '../../../core/decide/ports/DecisionLog.port.js';
import type { Answer, DecisionQuestion, DecisionSubject } from '../../../core/decide/types.js';

type StoredDecision = Prisma.ModelDecisionGetPayload<object>;
type StoredLabel = Prisma.DecisionLabelGetPayload<object>;

// A unique index reaches the model API as Prisma's P2002: here, the subject asked already.
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
  );
}

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

function rowOf(stored: StoredDecision): DecisionRow {
  return {
    id: stored.id,
    purpose: stored.purpose,
    questionVersion: stored.questionVersion,
    mode: stored.mode as DeclaredMode,
    subject: { kind: stored.subjectKind, key: stored.subjectKey },
    clientId: stored.clientId,
    customerId: stored.customerId,
    repositoryId: stored.repositoryId,
    changeRequestId: stored.changeRequestId,
    correlationId: stored.correlationId,
    questions: stored.questions as unknown as DecisionQuestion[],
    stateSummary: stored.stateSummary,
    state: stored.state,
    createdAt: stored.createdAt,
    outcome: stored.outcome as DecisionOutcome,
    model: stored.model,
    provider: stored.provider,
    modelEntryId: stored.modelEntryId,
    modelVersion: stored.modelVersion,
    attempts: stored.attempts as unknown as DecisionAttempt[],
    answers: stored.answers as unknown as Readonly<Record<string, Answer>> | null,
    tokensInput: stored.tokensInput,
    durationMs: stored.durationMs,
    costUsd: stored.costUsd === null ? null : stored.costUsd.toNumber(),
    completedAt: stored.completedAt,
  };
}

function labelOf(stored: StoredLabel): DecisionLabel {
  return {
    decisionId: stored.decisionId,
    questionId: stored.questionId,
    source: stored.source as LabelSource,
    value: stored.value,
    labelledBy: stored.labelledBy,
    labelledAt: stored.labelledAt,
  };
}

export class PrismaDecisionLog implements IDecisionLog {
  constructor(private readonly prisma: PrismaClient) {}

  async claim(claim: DecisionClaim): Promise<ClaimResult> {
    try {
      const stored = await this.prisma.modelDecision.create({
        data: {
          id: claim.id,
          purpose: claim.purpose,
          questionVersion: claim.questionVersion,
          mode: claim.mode,
          subjectKind: claim.subject.kind,
          subjectKey: claim.subject.key,
          clientId: claim.clientId,
          customerId: claim.customerId,
          repositoryId: claim.repositoryId,
          changeRequestId: claim.changeRequestId,
          correlationId: claim.correlationId,
          questions: json(claim.questions),
          stateSummary: claim.stateSummary,
          state: claim.state,
          createdAt: claim.createdAt,
        },
      });
      return { claimed: true, row: rowOf(stored) };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      getLogger().debug(
        { changeRequestId: claim.changeRequestId, purpose: claim.purpose, err: error },
        'decision_log.write_raced',
      );
      const existing = await this.bySubject(claim.purpose, claim.subject);
      if (existing === null) throw error;
      return { claimed: false, row: existing };
    }
  }

  async complete(id: string, completion: DecisionCompletion): Promise<void> {
    await this.prisma.modelDecision.update({
      where: { id },
      data: {
        outcome: completion.outcome,
        model: completion.model,
        provider: completion.provider,
        modelEntryId: completion.modelEntryId,
        modelVersion: completion.modelVersion,
        attempts: json(completion.attempts),
        answers: completion.answers === null ? Prisma.DbNull : json(completion.answers),
        tokensInput: completion.tokensInput,
        durationMs: completion.durationMs,
        costUsd: completion.costUsd,
        completedAt: completion.completedAt,
      },
    });
  }

  // A person's label is written only where none is: `skipDuplicates` keeps the first, and the
  // count says whether this one went in. Any other source replaces its own last label.
  async label(label: DecisionLabel): Promise<{ written: boolean }> {
    const data = {
      decisionId: label.decisionId,
      questionId: label.questionId,
      source: label.source,
      value: json(label.value),
      labelledBy: label.labelledBy,
      labelledAt: label.labelledAt,
    };
    if (label.source === 'person') {
      const { count } = await this.prisma.decisionLabel.createMany({
        data: [data],
        skipDuplicates: true,
      });
      return { written: count === 1 };
    }
    await this.prisma.decisionLabel.upsert({
      where: {
        decisionId_questionId_source: {
          decisionId: label.decisionId,
          questionId: label.questionId,
          source: label.source,
        },
      },
      create: data,
      update: { value: data.value, labelledBy: data.labelledBy, labelledAt: data.labelledAt },
    });
    return { written: true };
  }

  async get(id: string): Promise<DecisionRow | null> {
    const stored = await this.prisma.modelDecision.findUnique({ where: { id } });
    return stored === null ? null : rowOf(stored);
  }

  async bySubject(purpose: string, subject: DecisionSubject): Promise<DecisionRow | null> {
    const stored = await this.prisma.modelDecision.findUnique({
      where: {
        purpose_subjectKind_subjectKey: {
          purpose,
          subjectKind: subject.kind,
          subjectKey: subject.key,
        },
      },
    });
    return stored === null ? null : rowOf(stored);
  }

  async unlabelled(
    purpose: string,
    options: { limit: number; exceptSubjectKinds?: readonly string[] },
  ): Promise<DecisionRow[]> {
    const stored = await this.prisma.modelDecision.findMany({
      where: {
        purpose,
        outcome: 'ok',
        labels: { none: { source: 'person' } },
        ...(options.exceptSubjectKinds !== undefined && {
          subjectKind: { notIn: [...options.exceptSubjectKinds] },
        }),
      },
      orderBy: { createdAt: 'desc' },
      take: options.limit,
    });
    return stored.map((row) => rowOf(row));
  }

  async forReport(purpose: string, options: { since?: Date }): Promise<DecisionReportRow[]> {
    const stored = await this.prisma.modelDecision.findMany({
      where: { purpose, ...(options.since !== undefined && { createdAt: { gte: options.since } }) },
      orderBy: { createdAt: 'asc' },
      include: { labels: true },
    });
    return stored.map(({ labels, ...row }) => ({
      row: rowOf(row),
      labels: labels.map((label) => labelOf(label)),
    }));
  }
}
