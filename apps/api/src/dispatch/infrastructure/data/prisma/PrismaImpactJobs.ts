import { randomUUID } from 'node:crypto';
import { type DispatchImpactJob, Prisma, type PrismaClient } from '@prisma/client';
import { inFlightChangeRequestSchema } from '@rogo/api-schemas';
import { z } from 'zod';
import { canonicalJson } from '../../../../shared/core/domain/content-digest.js';
import {
  canonicalImpactInput,
  impactBudgetDay,
  impactClaimCanRun,
  impactJobDue,
  impactJobKeyOf,
  impactSettlement,
  isRepeatedImpactClaim,
  nextImpactBudgetDay,
  ownsImpactClaim,
  validateImpactClaim,
} from '../../../core/impact-jobs/jobs.js';
import type { IDispatchStore } from '../../../core/ports/DispatchStore.port.js';
import {
  type IImpactJobs,
  IMPACT_JOB_STATES,
  type ImpactAttempt,
  type ImpactClaim,
  type ImpactClaimRequest,
  type ImpactDueRequest,
  type ImpactJob,
  type ImpactJobInput,
  type ImpactOutcome,
} from '../../../core/ports/ImpactJobs.port.js';
import { PrismaDispatchStore } from './PrismaDispatchStore.js';

type Tx = Prisma.TransactionClient;
const identitySchema = inFlightChangeRequestSchema.shape.overlapIdentity
  .unwrap()
  .extend({ sourceVersion: z.string() });
const stateSchema = z.enum(IMPACT_JOB_STATES);
const attemptStateSchema = z.enum([...IMPACT_JOB_STATES, 'expired']);
function jobOf(row: DispatchImpactJob): ImpactJob {
  return {
    ...row,
    sourceIdentity: identitySchema.parse(row.sourceIdentity),
    state: stateSchema.parse(row.state),
  };
}

export class PrismaImpactJobs implements IImpactJobs {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: () => Date = () => new Date(),
    private readonly judgements: Pick<
      IDispatchStore,
      'saveJudgement' | 'judgedSince'
    > = new PrismaDispatchStore(prisma),
  ) {}
  async get(id: string): Promise<ImpactJob | null> {
    const row = await this.prisma.dispatchImpactJob.findUnique({ where: { id } });
    return row === null ? null : jobOf(row);
  }
  async forCustomer(customerId: string): Promise<ImpactJob[]> {
    const rows = await this.prisma.dispatchImpactJob.findMany({
      where: { customerId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => jobOf(row));
  }
  async attemptsOf(id: string): Promise<ImpactAttempt[]> {
    const rows = await this.prisma.dispatchImpactAttempt.findMany({
      where: { jobId: id },
      orderBy: { epoch: 'asc' },
    });
    return rows.map((row) => ({ ...row, state: attemptStateSchema.parse(row.state) }));
  }
  async budgetUsed(customerId: string, now: Date): Promise<number> {
    const day = impactBudgetDay(now);
    const row = await this.prisma.dispatchImpactBudget.findUnique({
      where: { customerId_day: { customerId, day } },
    });
    return row?.attempts ?? this.judgements.judgedSince(customerId, day, { legacyOnly: true });
  }
  enqueue(input: ImpactJobInput, now: Date, transaction?: unknown): Promise<ImpactJob> {
    return this.inTransaction(transaction, async (tx) => {
      const canonical = canonicalImpactInput(input);
      const key = impactJobKeyOf(canonical);
      await this.lockCustomer(tx, input.customerId);
      const old = await tx.dispatchImpactJob.findMany({
        where: {
          customerId: input.customerId,
          changeRequestId: input.changeRequestId,
          key: { not: key },
          state: { not: 'obsolete' },
        },
        select: { id: true },
      });
      await this.obsoleteIn(
        tx,
        old.map((job) => job.id),
        now,
      );
      let row = await tx.dispatchImpactJob.findUnique({ where: { key } });
      if (row === null)
        row = await tx.dispatchImpactJob.create({
          data: {
            ...canonical,
            id: randomUUID(),
            key,
            sourceIdentity: JSON.parse(
              canonicalJson(canonical.sourceIdentity),
            ) as Prisma.InputJsonValue,
            state: 'queued',
            retryAt: now,
            createdAt: now,
            updatedAt: now,
          },
        });
      else if (row.state === 'obsolete')
        row = await tx.dispatchImpactJob.update({
          where: { id: row.id },
          data: { state: 'queued', attempts: 0, retryAt: now, updatedAt: now },
        });
      return jobOf(row);
    });
  }
  async due(request: ImpactDueRequest): Promise<ImpactJob[]> {
    if (request.limit <= 0 || request.perCustomer <= 0) return [];
    const excluded = request.excludeCustomerIds ?? [];
    const excludedIds = excluded.map((id) => Prisma.sql`${id}::uuid`);
    const exclude =
      excluded.length === 0
        ? Prisma.empty
        : Prisma.sql`AND customer_id NOT IN (${Prisma.join(excludedIds)})`;
    const ids = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      WITH due AS (
        SELECT id,customer_id,COALESCE(retry_at,created_at) AS due_at,
          row_number() OVER(PARTITION BY customer_id ORDER BY COALESCE(retry_at,created_at),id) AS turn
        FROM dispatch.change_impact_jobs
        WHERE(state='queued' OR(state IN('waiting_budget','waiting_model','retryable_failed') AND retry_at<=${request.now})
          OR(state='running' AND lease_until<=${request.now})) ${exclude}
      ) SELECT id FROM due WHERE turn<=${request.perCustomer} ORDER BY turn,due_at,customer_id,id LIMIT ${request.limit}`);
    const rows = await this.prisma.dispatchImpactJob.findMany({
      where: { id: { in: ids.map((row) => row.id) } },
    });
    const indexed = new Map(rows.map((row) => [row.id, jobOf(row)]));
    return ids.flatMap((row) => indexed.get(row.id) ?? []);
  }
  async claim(request: ImpactClaimRequest): Promise<ImpactJob | null> {
    validateImpactClaim(request);
    return this.prisma.$transaction(async (tx) => {
      const operation = 'dispatch.impact-attempt:' + request.attemptId;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${operation},0))`;
      const initial = await tx.dispatchImpactJob.findUnique({
        where: { id: request.id },
        select: { customerId: true },
      });
      if (initial === null) return null;
      await this.lockCustomer(tx, initial.customerId);
      const row = await this.lockJob(tx, request.id);
      if (row === null) return null;
      const job = jobOf(row);
      let now = this.currentTime(request.now);
      const previous = await tx.dispatchImpactAttempt.findUnique({
        where: { attemptId: request.attemptId },
      });
      now = this.currentTime(now);
      if (previous !== null)
        return isRepeatedImpactClaim(
          job,
          { ...previous, state: attemptStateSchema.parse(previous.state) },
          request,
          now,
        )
          ? job
          : null;
      if (!impactJobDue(job, now)) return null;
      if (job.attempts >= request.maxAttempts) {
        await this.expireAttempt(tx, job, now);
        await tx.dispatchImpactJob.update({
          where: { id: job.id },
          data: {
            state: 'retryable_failed',
            owner: null,
            leaseUntil: null,
            retryAt: null,
            failureClass: 'attempts_exhausted',
            reason: 'The impact judgement retry limit was reached.',
            updatedAt: now,
          },
        });
        return null;
      }
      const active = await tx.dispatchImpactJob.count({
        where: { customerId: job.customerId, state: 'running', leaseUntil: { gt: now } },
      });
      if (active >= (request.maxConcurrentPerCustomer ?? 1)) return null;
      now = this.currentTime(now);
      const day = impactBudgetDay(now);
      await tx.$executeRaw`SAVEPOINT impact_job_claim`;
      if (request.hasModel && !(await this.reserveBudget(tx, job, request.maxPerDay, now, day)))
        return null;
      await this.expireAttempt(tx, job, now);
      now = this.currentTime(now);
      if (request.hasModel && impactBudgetDay(now).getTime() !== day.getTime()) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT impact_job_claim`;
        await tx.$executeRaw`RELEASE SAVEPOINT impact_job_claim`;
        return null;
      }
      const claimed = await tx.dispatchImpactJob.update({
        where: { id: job.id },
        data: {
          state: 'running',
          epoch: { increment: 1 },
          owner: request.owner,
          attemptId: request.attemptId,
          attempts: { increment: request.hasModel ? 1 : 0 },
          leaseUntil: new Date(now.getTime() + request.leaseMs),
          retryAt: null,
          askId: null,
          failureClass: null,
          reason: null,
          updatedAt: now,
        },
      });
      await tx.dispatchImpactAttempt.create({
        data: {
          attemptId: request.attemptId,
          jobId: job.id,
          epoch: claimed.epoch,
          owner: request.owner,
          budgetDay: day,
          paid: request.hasModel,
          state: 'running',
          createdAt: now,
        },
      });
      const finished = this.currentTime(now);
      if (!impactClaimCanRun(claimed, request.hasModel, day, finished)) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT impact_job_claim`;
        await tx.$executeRaw`RELEASE SAVEPOINT impact_job_claim`;
        return null;
      }
      await tx.$executeRaw`RELEASE SAVEPOINT impact_job_claim`;
      return jobOf(claimed);
    });
  }
  async heartbeat(claim: ImpactClaim, now: Date, leaseMs: number): Promise<boolean> {
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1)
      throw new RangeError('Invalid impact heartbeat');
    return this.prisma.$transaction(async (tx) => {
      const row = await this.lockJob(tx, claim.id);
      now = this.currentTime(now);
      if (row === null || !ownsImpactClaim(jobOf(row), claim, now)) return false;
      await tx.dispatchImpactJob.update({
        where: { id: claim.id },
        data: { leaseUntil: new Date(now.getTime() + leaseMs), updatedAt: now },
      });
      return true;
    });
  }
  settle(
    claim: ImpactClaim,
    outcome: ImpactOutcome,
    now: Date,
    transaction?: unknown,
  ): Promise<boolean> {
    return this.inTransaction(transaction, async (tx) => {
      const row = await this.lockJob(tx, claim.id);
      now = this.currentTime(now);
      if (row === null || !ownsImpactClaim(jobOf(row), claim, now)) return false;
      const receipt = await tx.dispatchImpactAttempt.findUnique({
        where: { attemptId: claim.attemptId },
      });
      if (receipt === null) return false;
      const delta = impactSettlement(
        jobOf(row),
        { ...receipt, state: attemptStateSchema.parse(receipt.state) },
        outcome,
      );
      await tx.$executeRaw`SAVEPOINT impact_job_settle`;
      if (delta.refund) {
        const refunded = await tx.dispatchImpactBudget.updateMany({
          where: { customerId: row.customerId, day: receipt.budgetDay, attempts: { gt: 0 } },
          data: { attempts: { decrement: 1 } },
        });
        if (refunded.count !== 1) throw new Error('Missing impact quota reservation');
      }
      if (outcome.state !== 'obsolete')
        await this.judgements.saveJudgement(outcome.judgement, {
          transaction: tx,
          attempts: Math.max(1, delta.attempts),
          now,
        });
      now = this.currentTime(now);
      if (!ownsImpactClaim(jobOf(row), claim, now)) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT impact_job_settle`;
        await tx.$executeRaw`RELEASE SAVEPOINT impact_job_settle`;
        return false;
      }
      await tx.dispatchImpactJob.update({
        where: { id: claim.id },
        data: {
          state: delta.state,
          attempts: delta.attempts,
          owner: null,
          leaseUntil: null,
          retryAt: delta.retryAt,
          askId: delta.askId,
          failureClass: delta.failureClass,
          reason: delta.reason,
          updatedAt: now,
        },
      });
      await tx.dispatchImpactAttempt.update({
        where: { attemptId: claim.attemptId },
        data: {
          state: delta.state,
          paid: delta.paid,
          askId: delta.askId,
          failureClass: delta.failureClass,
          reason: delta.reason,
          finishedAt: now,
        },
      });
      await tx.$executeRaw`RELEASE SAVEPOINT impact_job_settle`;
      return true;
    });
  }
  async deferModelCheck(id: string, epoch: number, now: Date, retryAt: Date): Promise<boolean> {
    if (!Number.isFinite(retryAt.getTime())) throw new RangeError('Invalid impact retry time');
    const changed = await this.prisma.dispatchImpactJob.updateMany({
      where: { id, epoch, state: 'waiting_model' },
      data: { retryAt, updatedAt: this.currentTime(now) },
    });
    return changed.count === 1;
  }
  async obsoleteForChangeRequest(id: string, now: Date): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.dispatchImpactJob.findMany({
        where: { changeRequestId: id },
        select: { id: true },
      });
      await this.obsoleteIn(
        tx,
        rows.map((row) => row.id),
        now,
      );
    });
  }
  async removeForChangeRequest(id: string): Promise<void> {
    await this.prisma.dispatchImpactJob.deleteMany({ where: { changeRequestId: id } });
  }
  async removeForRepository(id: string): Promise<void> {
    await this.prisma.dispatchImpactJob.deleteMany({ where: { repositoryId: id } });
  }
  private async reserveBudget(
    tx: Tx,
    job: ImpactJob,
    maxPerDay: number,
    now: Date,
    day: Date,
  ): Promise<boolean> {
    let budget = await tx.dispatchImpactBudget.findUnique({
      where: { customerId_day: { customerId: job.customerId, day } },
    });
    if (budget === null) {
      const legacy = await this.judgements.judgedSince(job.customerId, day, {
        transaction: tx,
        legacyOnly: true,
      });
      budget = await tx.dispatchImpactBudget.create({
        data: { customerId: job.customerId, day, attempts: legacy },
      });
    }
    now = this.currentTime(now);
    if (impactBudgetDay(now).getTime() !== day.getTime()) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT impact_job_claim`;
      await tx.$executeRaw`RELEASE SAVEPOINT impact_job_claim`;
      return false;
    }
    if (budget.attempts >= maxPerDay) {
      await this.expireAttempt(tx, job, now);
      now = this.currentTime(now);
      if (impactBudgetDay(now).getTime() !== day.getTime()) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT impact_job_claim`;
        await tx.$executeRaw`RELEASE SAVEPOINT impact_job_claim`;
        return false;
      }
      await tx.dispatchImpactJob.update({
        where: { id: job.id },
        data: {
          state: 'waiting_budget',
          owner: null,
          leaseUntil: null,
          retryAt: nextImpactBudgetDay(now),
          failureClass: 'daily_budget',
          reason: 'Waiting for the next UTC-day impact judgement budget.',
          updatedAt: now,
        },
      });
      await tx.$executeRaw`RELEASE SAVEPOINT impact_job_claim`;
      return false;
    }
    await tx.dispatchImpactBudget.update({
      where: { customerId_day: { customerId: job.customerId, day } },
      data: { attempts: { increment: 1 } },
    });
    return true;
  }
  private async expireAttempt(tx: Tx, job: ImpactJob, now: Date): Promise<void> {
    if (job.attemptId !== null)
      await tx.dispatchImpactAttempt.updateMany({
        where: { attemptId: job.attemptId, finishedAt: null },
        data: {
          state: 'expired',
          finishedAt: now,
          failureClass: 'lease_expired',
          reason: 'The impact worker lease expired.',
        },
      });
  }
  private async obsoleteIn(tx: Tx, ids: readonly string[], now: Date): Promise<void> {
    if (ids.length === 0) return;
    await tx.dispatchImpactJob.updateMany({
      where: { id: { in: [...ids] }, state: { not: 'obsolete' } },
      data: {
        state: 'obsolete',
        epoch: { increment: 1 },
        owner: null,
        leaseUntil: null,
        retryAt: null,
        updatedAt: now,
      },
    });
    await tx.dispatchImpactAttempt.updateMany({
      where: { jobId: { in: [...ids] }, finishedAt: null },
      data: { state: 'obsolete', finishedAt: now },
    });
  }
  private async lockCustomer(tx: Tx, id: string): Promise<void> {
    const key = 'dispatch.impact-customer:' + id;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`;
  }
  private async lockJob(tx: Tx, id: string): Promise<DispatchImpactJob | null> {
    await tx.$queryRaw`SELECT id FROM dispatch.change_impact_jobs WHERE id=${id}::uuid FOR UPDATE`;
    return tx.dispatchImpactJob.findUnique({ where: { id } });
  }
  private currentTime(now: Date): Date {
    return new Date(Math.max(now.getTime(), this.clock().getTime()));
  }
  private inTransaction<T>(transaction: unknown, work: (tx: Tx) => Promise<T>): Promise<T> {
    return transaction === undefined ? this.prisma.$transaction(work) : work(transaction as Tx);
  }
}
