import { randomUUID } from 'node:crypto';
import { FakePublicationTransaction } from '../../../../shared/core/ports/__fakes__/FakePublicationTransaction.js';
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
} from '../../impact-jobs/jobs.js';
import type { IDispatchStore } from '../DispatchStore.port.js';
import type {
  IImpactJobs,
  ImpactAttempt,
  ImpactClaim,
  ImpactClaimRequest,
  ImpactDueRequest,
  ImpactJob,
  ImpactJobInput,
  ImpactOutcome,
} from '../ImpactJobs.port.js';
import { FakeDispatchStore } from './FakeDispatchStore.js';

type Judgements = Pick<IDispatchStore, 'saveJudgement' | 'judgedSince'>;
interface State {
  jobs: Map<string, ImpactJob>;
  receipts: Map<string, ImpactAttempt>;
  budgets: Map<string, number>;
}
export class FakeImpactJobs implements IImpactJobs {
  private state: State = { jobs: new Map(), receipts: new Map(), budgets: new Map() };
  private readonly pending = new WeakMap<
    FakePublicationTransaction,
    { state: State; active: () => boolean }[]
  >();
  private readonly lockKey = 'impact-jobs:' + randomUUID();
  private tail = Promise.resolve();
  constructor(
    readonly judgements: Judgements = new FakeDispatchStore(),
    private readonly clock: () => Date = () => new Date(),
  ) {}
  get(id: string): Promise<ImpactJob | null> {
    return Promise.resolve(structuredClone(this.state.jobs.get(id) ?? null));
  }
  forCustomer(customerId: string): Promise<ImpactJob[]> {
    return Promise.resolve(
      structuredClone(
        [...this.state.jobs.values()]
          .filter((job) => job.customerId === customerId)
          .toSorted(
            (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
          ),
      ),
    );
  }
  attemptsOf(id: string): Promise<ImpactAttempt[]> {
    return Promise.resolve(
      structuredClone(
        [...this.state.receipts.values()]
          .filter((receipt) => receipt.jobId === id)
          .toSorted((a, b) => a.epoch - b.epoch),
      ),
    );
  }
  async budgetUsed(customerId: string, now: Date): Promise<number> {
    return (
      this.state.budgets.get(budgetKey(customerId, now)) ??
      this.judgements.judgedSince(customerId, impactBudgetDay(now), { legacyOnly: true })
    );
  }
  enqueue(input: ImpactJobInput, now: Date, transaction?: unknown): Promise<ImpactJob> {
    return this.transaction(transaction, async (tx) =>
      this.exclusive(async () => {
        const canonical = canonicalImpactInput(input);
        const key = impactJobKeyOf(canonical);
        const state = this.view(tx);
        const previous = [...state.jobs.values()].find((job) => job.key === key);
        const job: ImpactJob = previous ?? {
          ...canonical,
          id: randomUUID(),
          key,
          state: 'queued',
          epoch: 0,
          owner: null,
          attemptId: null,
          attempts: 0,
          leaseUntil: null,
          retryAt: new Date(now),
          askId: null,
          failureClass: null,
          reason: null,
          createdAt: new Date(now),
          updatedAt: new Date(now),
        };
        for (const old of state.jobs.values())
          if (
            old.customerId === input.customerId &&
            old.changeRequestId === input.changeRequestId &&
            old.key !== key
          )
            this.obsolete(state, old, now);
        if (job.state === 'obsolete')
          Object.assign(job, {
            state: 'queued',
            attempts: 0,
            retryAt: new Date(now),
            updatedAt: new Date(now),
          });
        state.jobs.set(job.id, job);
        this.stage(tx, state);
        return structuredClone(job);
      }, tx),
    );
  }
  async due(request: ImpactDueRequest): Promise<ImpactJob[]> {
    if (request.limit <= 0 || request.perCustomer <= 0) return [];
    const groups = new Map<string, ImpactJob[]>();
    for (const job of [...this.state.jobs.values()]
      .filter(
        (job) =>
          !request.excludeCustomerIds?.includes(job.customerId) && impactJobDue(job, request.now),
      )
      .toSorted(byDue)) {
      const group = groups.get(job.customerId) ?? [];
      group.push(job);
      groups.set(job.customerId, group);
    }
    const out: ImpactJob[] = [];
    for (let turn = 0; turn < request.perCustomer && out.length < request.limit; turn++) {
      const round = [...groups.values()].flatMap((group) => group.at(turn) ?? []).toSorted(byDue);
      for (const job of round) if (out.length < request.limit) out.push(job);
    }
    return structuredClone(out);
  }
  claim(request: ImpactClaimRequest): Promise<ImpactJob | null> {
    validateImpactClaim(request);
    return FakePublicationTransaction.run((tx) =>
      this.exclusive(async () => {
        const state = this.view(tx);
        const job = state.jobs.get(request.id);
        if (job === undefined) return null;
        let now = this.currentTime(request.now);
        const receipt = state.receipts.get(request.attemptId);
        if (receipt !== undefined)
          return isRepeatedImpactClaim(job, receipt, request, now) ? structuredClone(job) : null;
        if (!impactJobDue(job, now)) return null;
        if (job.attempts >= request.maxAttempts) {
          this.expire(state, job, now);
          Object.assign(job, {
            state: 'retryable_failed',
            owner: null,
            leaseUntil: null,
            retryAt: null,
            failureClass: 'attempts_exhausted',
            reason: 'The impact judgement retry limit was reached.',
            updatedAt: now,
          });
          this.stage(tx, state);
          return null;
        }
        const active = [...state.jobs.values()].filter(
          (other) =>
            other.customerId === job.customerId &&
            other.state === 'running' &&
            other.leaseUntil !== null &&
            other.leaseUntil > now,
        ).length;
        if (active >= (request.maxConcurrentPerCustomer ?? 1)) return null;
        const day = impactBudgetDay(now);
        if (request.hasModel) {
          const key = budgetKey(job.customerId, day);
          const used =
            state.budgets.get(key) ??
            (await this.judgements.judgedSince(job.customerId, day, {
              transaction: tx,
              legacyOnly: true,
            }));
          now = this.currentTime(now);
          if (impactBudgetDay(now).getTime() !== day.getTime()) return null;
          state.budgets.set(key, used);
          if (used >= request.maxPerDay) {
            this.expire(state, job, now);
            Object.assign(job, {
              state: 'waiting_budget',
              owner: null,
              leaseUntil: null,
              retryAt: nextImpactBudgetDay(now),
              failureClass: 'daily_budget',
              reason: 'Waiting for the next UTC-day impact judgement budget.',
              updatedAt: now,
            });
            this.stage(tx, state);
            return null;
          }
          state.budgets.set(key, used + 1);
        }
        this.expire(state, job, now);
        Object.assign(job, {
          state: 'running',
          epoch: job.epoch + 1,
          owner: request.owner,
          attemptId: request.attemptId,
          attempts: job.attempts + (request.hasModel ? 1 : 0),
          leaseUntil: new Date(now.getTime() + request.leaseMs),
          retryAt: null,
          askId: null,
          failureClass: null,
          reason: null,
          updatedAt: now,
        });
        state.receipts.set(request.attemptId, {
          attemptId: request.attemptId,
          jobId: job.id,
          epoch: job.epoch,
          owner: request.owner,
          budgetDay: day,
          paid: request.hasModel,
          state: 'running',
          createdAt: now,
          finishedAt: null,
          askId: null,
          failureClass: null,
          reason: null,
        });
        if (!impactClaimCanRun(job, request.hasModel, day, this.currentTime(now))) return null;
        this.stage(tx, state);
        return structuredClone(job);
      }, tx),
    );
  }
  heartbeat(claim: ImpactClaim, now: Date, leaseMs: number): Promise<boolean> {
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1)
      return Promise.reject(new RangeError('Invalid impact heartbeat'));
    return FakePublicationTransaction.run((tx) =>
      this.exclusive(async () => {
        const state = this.view(tx);
        const job = state.jobs.get(claim.id);
        now = this.currentTime(now);
        if (job === undefined || !ownsImpactClaim(job, claim, now)) return false;
        job.leaseUntil = new Date(now.getTime() + leaseMs);
        job.updatedAt = now;
        this.stage(tx, state);
        return true;
      }, tx),
    );
  }
  settle(
    claim: ImpactClaim,
    outcome: ImpactOutcome,
    now: Date,
    transaction?: unknown,
  ): Promise<boolean> {
    return this.transaction(transaction, async (tx) =>
      this.exclusive(async () => {
        const state = this.view(tx);
        const job = state.jobs.get(claim.id);
        now = this.currentTime(now);
        if (job === undefined || !ownsImpactClaim(job, claim, now)) return false;
        const receipt = state.receipts.get(claim.attemptId);
        if (receipt === undefined) return false;
        const delta = impactSettlement(job, receipt, outcome);
        const checkpoint = tx.checkpoint();
        if (outcome.state !== 'obsolete')
          await this.judgements.saveJudgement(outcome.judgement, {
            transaction: tx,
            attempts: Math.max(1, delta.attempts),
            now,
          });
        now = this.currentTime(now);
        if (!ownsImpactClaim(job, claim, now)) {
          tx.rollbackTo(checkpoint);
          return false;
        }
        if (delta.refund) {
          const key = budgetKey(job.customerId, receipt.budgetDay);
          const used = state.budgets.get(key);
          if (used === undefined || used < 1) throw new Error('Missing impact quota reservation');
          state.budgets.set(key, used - 1);
        }
        Object.assign(job, {
          state: delta.state,
          attempts: delta.attempts,
          owner: null,
          leaseUntil: null,
          retryAt: delta.retryAt === null ? null : new Date(delta.retryAt),
          askId: delta.askId,
          failureClass: delta.failureClass,
          reason: delta.reason,
          updatedAt: now,
        });
        Object.assign(receipt, {
          state: delta.state,
          paid: delta.paid,
          askId: delta.askId,
          failureClass: delta.failureClass,
          reason: delta.reason,
          finishedAt: now,
        });
        this.stage(tx, state);
        return true;
      }, tx),
    );
  }
  deferModelCheck(id: string, epoch: number, now: Date, retryAt: Date): Promise<boolean> {
    if (!Number.isFinite(retryAt.getTime()))
      return Promise.reject(new RangeError('Invalid impact retry time'));
    return FakePublicationTransaction.run((tx) =>
      this.exclusive(async () => {
        const state = this.view(tx);
        const job = state.jobs.get(id);
        if (job?.state !== 'waiting_model' || job.epoch !== epoch) return false;
        job.retryAt = new Date(retryAt);
        job.updatedAt = this.currentTime(now);
        this.stage(tx, state);
        return true;
      }, tx),
    );
  }
  obsoleteForChangeRequest(id: string, now: Date): Promise<void> {
    return FakePublicationTransaction.run((tx) =>
      this.exclusive(async () => {
        const state = this.view(tx);
        for (const job of state.jobs.values())
          if (job.changeRequestId === id) this.obsolete(state, job, now);
        this.stage(tx, state);
      }, tx),
    );
  }
  removeForChangeRequest(id: string): Promise<void> {
    return this.remove((job) => job.changeRequestId === id);
  }
  removeForRepository(id: string): Promise<void> {
    return this.remove((job) => job.repositoryId === id);
  }
  private remove(matches: (job: ImpactJob) => boolean): Promise<void> {
    return FakePublicationTransaction.run((tx) =>
      this.exclusive(async () => {
        const state = this.view(tx);
        for (const job of state.jobs.values())
          if (matches(job)) {
            state.jobs.delete(job.id);
            for (const receipt of state.receipts.values())
              if (receipt.jobId === job.id) state.receipts.delete(receipt.attemptId);
          }
        this.stage(tx, state);
      }, tx),
    );
  }
  private expire(state: State, job: ImpactJob, now: Date): void {
    const receipt = job.attemptId === null ? undefined : state.receipts.get(job.attemptId);
    if (receipt?.finishedAt === null)
      Object.assign(receipt, {
        state: 'expired',
        finishedAt: now,
        failureClass: 'lease_expired',
        reason: 'The impact worker lease expired.',
      });
  }
  private obsolete(state: State, job: ImpactJob, now: Date): void {
    if (job.state === 'obsolete') return;
    const receipt = job.attemptId === null ? undefined : state.receipts.get(job.attemptId);
    if (receipt?.finishedAt === null)
      Object.assign(receipt, { state: 'obsolete', finishedAt: now });
    Object.assign(job, {
      state: 'obsolete',
      epoch: job.epoch + 1,
      owner: null,
      leaseUntil: null,
      retryAt: null,
      updatedAt: now,
    });
  }
  private currentTime(now: Date): Date {
    return new Date(Math.max(now.getTime(), this.clock().getTime()));
  }
  private view(tx: FakePublicationTransaction): State {
    const pending = this.pending.get(tx)?.findLast((entry) => entry.active());
    return structuredClone(pending?.state ?? this.state);
  }
  private stage(tx: FakePublicationTransaction, state: State): void {
    const active = tx.onCommit(() => {
      this.state = state;
    });
    const pending = this.pending.get(tx) ?? [];
    pending.push({ state, active });
    this.pending.set(tx, pending);
  }
  private transaction<T>(
    transaction: unknown,
    work: (tx: FakePublicationTransaction) => Promise<T>,
  ): Promise<T> {
    if (transaction === undefined) return FakePublicationTransaction.run(work);
    if (!(transaction instanceof FakePublicationTransaction))
      return Promise.reject(new Error('Invalid fake publication transaction'));
    return work(transaction);
  }
  private async exclusive<T>(work: () => Promise<T>, tx: FakePublicationTransaction): Promise<T> {
    if (tx.holds(this.lockKey)) return work();
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    tx.hold(this.lockKey, release);
    return work();
  }
}
function budgetKey(customerId: string, now: Date): string {
  return customerId + ':' + impactBudgetDay(now).toISOString();
}
function byDue(a: ImpactJob, b: ImpactJob): number {
  return (
    (a.retryAt ?? a.createdAt).getTime() - (b.retryAt ?? b.createdAt).getTime() ||
    a.customerId.localeCompare(b.customerId) ||
    a.id.localeCompare(b.id)
  );
}
