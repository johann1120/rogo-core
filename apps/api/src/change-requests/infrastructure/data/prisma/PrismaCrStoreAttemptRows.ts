// IActivityRecordRepository over Prisma (cr:test seeds): read a CR's records,
// insert the ones an instantiated CR inherits. Part of the CR store's adapter (one-cr-store 10.1;
// was `PrismaActivityRecordRepository.ts`): its rows are the store's attempts, and
// `ICrAttempts.list` reads through it.

import type { Prisma, PrismaClient } from '@prisma/client';
import type { ActivityRecordRow } from '../../../core/domain/activity-record.js';
import { attemptLinkOf, seatColumnOf } from '../../../core/domain/cr-store/attempt.js';
import { failureClassOf } from '../../../core/domain/failure-class.js';
import type {
  IActivityRecordRepository,
  NewActivityRecord,
  RestoredRunHistory,
} from '../../../core/ports/ActivityRecordRepository.port.js';
import { assertRestorable } from '../../../core/seeds/run-history.js';
import { restoreRunsIn } from './PrismaCrStoreRuns.js';

function toRow(r: {
  id: string;
  changeRequestId: string;
  phaseId: string | null;
  activityType: string;
  agentId: string | null;
  status: string;
  attemptNumber: number;
  maxAttempts: number;
  inputData: unknown;
  outputData: unknown;
  errorMessage: string | null;
  failureClass: unknown;
  correlationId: string | null;
  runId: string | null;
  deliveredSha: string | null;
  headAtStart: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): ActivityRecordRow {
  return {
    id: r.id,
    changeRequestId: r.changeRequestId,
    phaseId: r.phaseId,
    activityType: r.activityType,
    agentId: r.agentId,
    status: r.status,
    attemptNumber: r.attemptNumber,
    maxAttempts: r.maxAttempts,
    inputData: (r.inputData as Record<string, unknown> | null) ?? null,
    outputData: (r.outputData as Record<string, unknown> | null) ?? null,
    errorMessage: r.errorMessage,
    failureClass: failureClassOf(r.failureClass),
    correlationId: r.correlationId,
    runId: r.runId,
    deliveredSha: r.deliveredSha,
    headAtStart: r.headAtStart,
    startedAt: r.startedAt,
    completedAt: r.completedAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

// A seed's run history, before its records (activity-data-model 3.6): the runs, each with its
// steps and rounds, into the new change request's CR store document (`runsRestored`, one-cr-store
// 6.1), its current run the new one's. The runs' own redo requests are the source CR's and are
// never restored.
async function restoreRunHistory(
  tx: Prisma.TransactionClient,
  rows: readonly NewActivityRecord[],
  history: RestoredRunHistory,
): Promise<void> {
  assertRestorable(rows, history);
  const crId = history.runs[0]?.changeRequestId ?? rows[0]?.changeRequestId;
  if (crId === undefined) return;
  await restoreRunsIn(tx, crId, history);
}

function linkColumns(
  history: RestoredRunHistory | undefined,
  placement: { roundId: string; seat: { kind: string; key: string } },
) {
  const link = history === undefined ? null : attemptLinkOf(history, placement.roundId);
  return link === null
    ? {}
    : {
        stepKey: link.stepKey,
        runNumber: link.run,
        roundNumber: link.round,
        seat: seatColumnOf({ seatKind: placement.seat.kind as never, seatKey: placement.seat.key }),
      };
}

export class PrismaActivityRecordRepository implements IActivityRecordRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async listForChangeRequest(changeRequestId: string): Promise<ActivityRecordRow[]> {
    const rows = await this.prisma.activityRecord.findMany({
      where: { changeRequestId },
      orderBy: [{ createdAt: 'asc' }],
    });
    return rows.map((r) => toRow(r));
  }

  async insertMany(
    rows: readonly NewActivityRecord[],
    history?: RestoredRunHistory,
  ): Promise<ActivityRecordRow[]> {
    return this.prisma.$transaction(
      async (tx) => {
        if (history !== undefined) await restoreRunHistory(tx, rows, history);
        const out: ActivityRecordRow[] = [];
        for (const r of rows) {
          const created = await tx.activityRecord.create({
            data: {
              ...(r.id === undefined ? {} : { id: r.id }),
              changeRequestId: r.changeRequestId,
              phaseId: r.phaseId,
              activityType: r.activityType,
              agentId: r.agentId,
              status: r.status,
              attemptNumber: r.attemptNumber,
              maxAttempts: r.maxAttempts,
              // A null column is the default; only a value is written.
              ...(r.inputData !== null && { inputData: r.inputData as Prisma.InputJsonObject }),
              ...(r.outputData !== null && { outputData: r.outputData as Prisma.InputJsonObject }),
              errorMessage: r.errorMessage,
              // An inherited failure keeps its class, as it keeps its message.
              ...(r.failureClass != null && {
                failureClass: r.failureClass,
              }),
              correlationId: r.correlationId,
              deliveredSha: r.deliveredSha ?? null,
              // The seed's commits keep their shas on the instantiated branch, so
              // the head each step started from still names a commit it holds.
              headAtStart: r.headAtStart ?? null,
              startedAt: r.startedAt,
              completedAt: r.completedAt,
              ...(r.placement != null && {
                runId: r.placement.runId,
                roundId: r.placement.roundId,
                seatKind: r.placement.seat.kind,
                seatKey: r.placement.seat.key,
                // The link on the attempt (one-cr-store 5.1), from the restored history.
                ...linkColumns(history, r.placement),
              }),
            },
          });
          out.push(toRow(created));
        }
        return out;
        // A seed carries dozens of records; the default 5 s would cut a large one short.
      },
      { timeout: 60_000 },
    );
  }
}
