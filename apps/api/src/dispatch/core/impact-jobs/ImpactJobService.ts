// Impact judgements retain their CR/basis/landed-head identity and independent budget.
import { randomUUID } from 'node:crypto';
import { observeRuntimeOperation } from '../../../platform/core/ports/RuntimeOperations.port.js';
import { withRunContext } from '../../../run-context.js';
import { TimeoutError, withTimeout } from '../../../shared/core/domain/timeout.js';
import {
  type BackgroundResult,
  type BackgroundRun,
  BoundedJobRunner,
} from '../background/BoundedJobRunner.js';
import { startClaimHeartbeat } from '../background/claim-heartbeat.js';
import { type JudgeInput, type JudgeResult, judgeResult } from '../design-currency/judge.js';
import { judgeable, judgementKeyOf, landedFor } from '../design-currency/landed.js';
import type { DispatchChangeRequest, DispatchFacts } from '../facts/facts.js';
import { impactJudgementMatchesSource, impactSourceVersion } from '../facts/impact-identity.js';
import { selectedSourceIdentity } from '../facts/selected-source-identity.js';
import type { JudgementWrite } from '../ports/DispatchStore.port.js';
import type {
  IImpactJobs,
  ImpactClaim,
  ImpactJob,
  ImpactJobInput,
  ImpactOutcome,
} from '../ports/ImpactJobs.port.js';
import type { ILandedChanges } from '../ports/LandedChanges.port.js';
import type { WorkSignal } from '../ports/WorkSignal.port.js';
import type { ImpactEvidenceService } from './ImpactEvidenceService.js';

export type ImpactAvailability =
  | { kind: 'ready' | 'no_model' }
  | { kind: 'unread' | 'unsupported'; failureClass: string };
export interface ImpactJobSettings {
  concurrency: number;
  perCustomer: number;
  maxPerPass: number;
  runtimeMs: number;
  leaseMs: number;
  maxPerDay: number;
  maxAttempts: number;
  retryMs: number;
  pollMs: number;
}
export interface ImpactJobDeps {
  jobs: IImpactJobs;
  facts(customerId: string): Promise<DispatchFacts>;
  evidence: Pick<ImpactEvidenceService, 'read'>;
  // What each landed commit changed, for the judgement's `landed_overlap` and `landed_diff`
  // (model-step-tools 10.4).
  landedChanges?: ILandedChanges;
  availability(input: ImpactJobInput): Promise<ImpactAvailability>;
  publishIfCurrent(
    input: ImpactJobInput,
    write: (transaction?: unknown) => Promise<boolean>,
  ): Promise<boolean>;
  signal: WorkSignal;
  settings: ImpactJobSettings;
  owner: string;
  now?: () => Date;
  judge?: typeof judgeResult;
  shadow?: (input: JudgeInput) => void;
  info?(message: string, fields: Record<string, unknown>): void;
  warn(message: string, fields: Record<string, unknown>): void;
}
interface WorkResult {
  outcome: ImpactOutcome;
  input?: JudgeInput;
}
export function impactJobInputOf(
  facts: DispatchFacts,
  cr: DispatchChangeRequest,
): ImpactJobInput | null {
  const identity = cr.overlapIdentity;
  const sourceIdentity = identity === undefined ? null : selectedSourceIdentity(identity);
  const head = landedFor(cr, facts)?.at(-1)?.sha;
  if (
    !judgeable(cr) ||
    sourceIdentity === null ||
    sourceIdentity.sourceVersion === 'unavailable' ||
    cr.codeMapVersion === undefined ||
    head === undefined
  )
    return null;
  return {
    customerId: facts.customerId,
    repositoryId: cr.ref.repositoryId,
    changeRequestId: cr.ref.id,
    sinceKey: judgementKeyOf(cr),
    headSha: head,
    codeMapVersion: cr.codeMapVersion,
    sourceIdentity,
    sourceVersion: impactSourceVersion(sourceIdentity, cr.codeMapVersion),
  };
}
function sameInput(a: ImpactJobInput, b: ImpactJobInput): boolean {
  return (
    a.customerId === b.customerId &&
    a.repositoryId === b.repositoryId &&
    a.changeRequestId === b.changeRequestId &&
    a.sinceKey === b.sinceKey &&
    a.headSha === b.headSha &&
    a.sourceVersion === b.sourceVersion
  );
}
function claimOf(job: ImpactJob): ImpactClaim {
  if (job.owner === null || job.attemptId === null)
    throw new Error('Impact claim missing ownership');
  return { id: job.id, epoch: job.epoch, owner: job.owner, attemptId: job.attemptId };
}
function failedWrite(
  job: ImpactJob,
  reason: string | null,
  verdict: 'failed' | 'no_model' = 'failed',
): JudgementWrite {
  return {
    customerId: job.customerId,
    changeRequestId: job.changeRequestId,
    sinceKey: job.sinceKey,
    headSha: job.headSha,
    sourceVersion: job.sourceVersion,
    verdict,
    reason,
    redo: null,
    note: null,
    askId: null,
  };
}
export class ImpactJobService {
  private readonly runner: BoundedJobRunner;
  private readonly now: () => Date;
  private passing = false;
  constructor(private readonly deps: ImpactJobDeps) {
    this.now = deps.now ?? (() => new Date());
    this.runner = new BoundedJobRunner(
      deps.settings,
      (message, fields) => {
        deps.warn(message, fields);
      },
      this.now,
    );
    for (const value of [
      deps.settings.maxPerPass,
      deps.settings.leaseMs,
      deps.settings.maxAttempts,
      deps.settings.retryMs,
      deps.settings.pollMs,
    ])
      if (!Number.isSafeInteger(value) || value < 1)
        throw new RangeError('Impact job limits must be positive integers');
  }
  async enqueueNeeded(facts: DispatchFacts): Promise<number> {
    const retained = await this.deps.jobs.forCustomer(facts.customerId);
    let added = 0;
    for (const cr of facts.changeRequests) {
      if (added >= this.deps.settings.maxPerPass) break;
      const input = impactJobInputOf(facts, cr);
      if (
        input === null ||
        retained.some((job) => job.state !== 'obsolete' && sameInput(job, input))
      )
        continue;
      const accepted = (facts.judgements.get(cr.ref.id) ?? []).find(
        (j) =>
          j.sinceKey === input.sinceKey &&
          j.headSha === input.headSha &&
          impactJudgementMatchesSource(cr, j),
      );
      if (accepted !== undefined && !['no_model', 'failed'].includes(accepted.verdict)) continue;
      const published = await this.deps.publishIfCurrent(input, async (transaction) => {
        await this.deps.jobs.enqueue(input, facts.now, transaction);
        return true;
      });
      if (published) added += 1;
    }
    if (added > 0)
      await this.deps.signal.changed(facts.customerId, { type: 'dispatch', id: facts.customerId });
    return added;
  }
  async pass(): Promise<number> {
    if (this.passing || this.runner.room === 0) return 0;
    this.passing = true;
    try {
      const due = await this.deps.jobs.due({
        now: this.now(),
        limit: this.deps.settings.maxPerPass,
        perCustomer: this.deps.settings.perCustomer,
        excludeCustomerIds: this.runner.fullCustomers(),
      });
      let started = 0;
      for (const job of due) {
        if (!this.runner.canRun(job.id, job.customerId)) continue;
        const availability = await withTimeout(
          this.deps.availability(job),
          Math.min(5000, this.deps.settings.runtimeMs),
        ).catch((error: unknown): ImpactAvailability => {
          this.deps.warn('dispatch.impact.availability_unread', { err: error });
          return { kind: 'unread', failureClass: 'availability_unread' };
        });
        if (job.state === 'waiting_model' && availability.kind !== 'ready') {
          await this.deps.jobs.deferModelCheck(
            job.id,
            job.epoch,
            this.now(),
            new Date(this.now().getTime() + this.deps.settings.pollMs),
          );
          continue;
        }
        const claimed = await this.deps.jobs.claim({
          id: job.id,
          owner: this.deps.owner,
          attemptId: randomUUID(),
          now: this.now(),
          leaseMs: this.deps.settings.leaseMs,
          maxPerDay: this.deps.settings.maxPerDay,
          maxAttempts: this.deps.settings.maxAttempts,
          maxConcurrentPerCustomer: this.deps.settings.perCustomer,
          hasModel: availability.kind === 'ready',
        });
        if (claimed === null) continue;
        const claim = claimOf(claimed);
        const heartbeat = startClaimHeartbeat(
          () => this.deps.jobs.heartbeat(claim, this.now(), this.deps.settings.leaseMs),
          this.deps.settings.leaseMs,
        );
        if (
          this.runner.schedule(
            job.id,
            job.customerId,
            (run) =>
              this.perform(claimed, availability, {
                ...run,
                signal: AbortSignal.any([run.signal, heartbeat.signal]),
              }),
            async (result) => {
              heartbeat.stop();
              await this.complete(claimed, claim, result);
            },
          )
        )
          started += 1;
        else heartbeat.stop();
      }
      return started;
    } finally {
      this.passing = false;
    }
  }
  drain(timeoutMs?: number): Promise<void> {
    return this.runner.drain(timeoutMs);
  }
  private current(job: ImpactJobInput, facts: DispatchFacts): DispatchChangeRequest | null {
    const cr = facts.changeRequests.find((one) => one.ref.id === job.changeRequestId);
    const input = cr === undefined ? null : impactJobInputOf(facts, cr);
    return input !== null && sameInput(job, input) ? (cr ?? null) : null;
  }
  private async perform(
    job: ImpactJob,
    availability: ImpactAvailability,
    run: BackgroundRun,
  ): Promise<WorkResult> {
    return withRunContext(
      { customerId: job.customerId, changeRequestId: job.changeRequestId },
      async () => {
        const facts = await observeRuntimeOperation('impact.facts', () =>
          this.deps.facts(job.customerId),
        );
        const cr = this.current(job, facts);
        if (cr === null) return { outcome: { state: 'obsolete' } };
        if (availability.kind !== 'ready') {
          const none = availability.kind === 'no_model';
          return {
            outcome: {
              state: 'waiting_model',
              judgement: failedWrite(
                job,
                none ? null : 'The assessment configuration could not serve evidence.',
                none ? 'no_model' : 'failed',
              ),
              retryAt: new Date(this.now().getTime() + this.deps.settings.pollMs),
              failureClass: 'failureClass' in availability ? availability.failureClass : 'no_model',
              reason: none
                ? 'No capable assessment model is configured.'
                : 'The assessment configuration is unavailable.',
            },
          };
        }
        const landed = landedFor(cr, facts);
        if (landed === null) return { outcome: { state: 'obsolete' } };
        run.signal.throwIfAborted();
        const texts = await observeRuntimeOperation(
          'impact.evidence',
          () => this.deps.evidence.read(cr, landed, run.signal),
          { crs: 1 },
        );
        if (texts === null)
          return {
            outcome: this.retry(
              job,
              failedWrite(job, 'Selected evidence is unavailable.'),
              'evidence_unavailable',
            ),
          };
        const input: JudgeInput = {
          customerId: job.customerId,
          changeRequest: cr,
          sinceKey: job.sinceKey,
          headSha: job.headSha,
          sourceVersion: job.sourceVersion,
          landed,
          ...texts,
        };
        const answer: JudgeResult = await observeRuntimeOperation(
          'impact.model',
          () =>
            (this.deps.judge ?? judgeResult)(input, {
              signal: run.signal,
              ...(this.deps.landedChanges !== undefined && {
                landedChanges: this.deps.landedChanges,
              }),
            }),
          { crs: 1 },
        );
        run.signal.throwIfAborted();
        if (answer.judgement.verdict === 'no_model')
          return {
            input,
            outcome: {
              state: 'waiting_model',
              judgement: answer.judgement,
              failureClass: 'no_model',
              reason: 'No capable assessment model is configured.',
              retryAt: new Date(this.now().getTime() + this.deps.settings.pollMs),
            },
          };
        if (answer.unsupported)
          return {
            input,
            outcome: {
              state: 'unsupported',
              judgement: answer.judgement,
              failureClass: answer.failureClass ?? 'evidence_unsupported',
              reason: 'The selected evidence exceeds the supported assessment limits.',
            },
          };
        return {
          input,
          outcome:
            answer.judgement.verdict === 'failed'
              ? this.retry(job, answer.judgement, answer.failureClass ?? 'failed')
              : { state: 'ready', judgement: answer.judgement },
        };
      },
    );
  }
  private retry(job: ImpactJob, judgement: JudgementWrite, failureClass: string): ImpactOutcome {
    return {
      state: 'retryable_failed',
      judgement,
      failureClass,
      reason: 'The impact assessment failed.',
      retryAt:
        job.attempts >= this.deps.settings.maxAttempts
          ? null
          : new Date(this.now().getTime() + this.deps.settings.retryMs),
    };
  }
  private async complete(
    job: ImpactJob,
    claim: ImpactClaim,
    result: BackgroundResult<WorkResult>,
  ): Promise<void> {
    try {
      const value: WorkResult = result.ok
        ? result.value
        : {
            outcome: this.retry(
              job,
              failedWrite(job, 'The impact assessment failed.'),
              result.error instanceof TimeoutError ? 'timeout' : 'execution_failed',
            ),
          };
      const facts = await observeRuntimeOperation('impact.facts', () =>
        this.deps.facts(job.customerId),
      );
      if (this.current(job, facts) === null || value.outcome.state === 'obsolete') {
        await this.deps.jobs.settle(claim, { state: 'obsolete' }, this.now());
        return;
      }
      const published = await this.deps.publishIfCurrent(job, (transaction) =>
        this.deps.jobs.settle(claim, value.outcome, this.now(), transaction),
      );
      if (!published) {
        await this.deps.jobs.settle(claim, { state: 'obsolete' }, this.now());
        return;
      }
      if (value.input !== undefined && value.outcome.judgement.verdict !== 'no_model') {
        try {
          this.deps.shadow?.(value.input);
        } catch (error: unknown) {
          this.deps.warn('dispatch.impact.shadow_failed', { err: error });
        }
      }
      this.deps.info?.('dispatch.impact.completed', {
        jobId: job.id,
        customerId: job.customerId,
        changeRequestId: job.changeRequestId,
        epoch: job.epoch,
        state: value.outcome.state,
        attempts: job.attempts,
        queueMs: job.updatedAt.getTime() - job.createdAt.getTime(),
        runMs: this.now().getTime() - job.updatedAt.getTime(),
      });
      await this.deps.signal.changed(job.customerId, {
        type: 'change_request',
        id: job.changeRequestId,
      });
    } catch {
      this.deps.warn('dispatch.impact.completion_failed', { changeRequestId: job.changeRequestId });
    }
  }
}
