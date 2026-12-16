import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import { ownsBackgroundClaim } from '../background/claims.js';
import { impactSourceVersion } from '../facts/impact-identity.js';
import { selectedSourceIdentity } from '../facts/selected-source-identity.js';
import type {
  ImpactAttempt,
  ImpactClaim,
  ImpactClaimRequest,
  ImpactJob,
  ImpactJobInput,
  ImpactOutcome,
} from '../ports/ImpactJobs.port.js';

export { ownsBackgroundClaim as ownsImpactClaim } from '../background/claims.js';
export function canonicalImpactInput(input: ImpactJobInput): ImpactJobInput {
  const sourceIdentity = selectedSourceIdentity(input.sourceIdentity);
  if (
    sourceIdentity === null ||
    input.changeRequestId !== input.sourceIdentity.changeRequestId ||
    input.sourceIdentity.sourceVersion === 'unavailable' ||
    input.sourceVersion !== impactSourceVersion(input.sourceIdentity, input.codeMapVersion) ||
    input.sinceKey === '' ||
    input.headSha === ''
  )
    throw new Error('Invalid impact job identity');
  return structuredClone({
    customerId: input.customerId,
    repositoryId: input.repositoryId,
    changeRequestId: input.changeRequestId,
    sinceKey: input.sinceKey,
    headSha: input.headSha,
    sourceVersion: input.sourceVersion,
    codeMapVersion: input.codeMapVersion,
    sourceIdentity,
  });
}
export function impactJobKeyOf(input: ImpactJobInput): string {
  return sha256(canonicalJson(canonicalImpactInput(input)));
}
export function impactBudgetDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}
export function nextImpactBudgetDay(now: Date): Date {
  return new Date(impactBudgetDay(now).getTime() + 86_400_000);
}
export function impactClaimCanRun(
  job: Pick<ImpactJob, 'leaseUntil'>,
  paid: boolean,
  day: Date,
  now: Date,
): boolean {
  return (
    (!paid || impactBudgetDay(now).getTime() === day.getTime()) &&
    job.leaseUntil !== null &&
    job.leaseUntil > now
  );
}
export function impactJobDue(job: ImpactJob, now: Date): boolean {
  if (job.state === 'queued') return true;
  if (job.state === 'running') return job.leaseUntil !== null && job.leaseUntil <= now;
  return (
    ['waiting_budget', 'waiting_model', 'retryable_failed'].includes(job.state) &&
    job.retryAt !== null &&
    job.retryAt <= now
  );
}
export function validateImpactClaim(request: ImpactClaimRequest): void {
  if (
    ![request.leaseMs, request.maxAttempts, request.maxConcurrentPerCustomer ?? 1].every(
      (value) => Number.isSafeInteger(value) && value > 0,
    ) ||
    !Number.isSafeInteger(request.maxPerDay) ||
    request.maxPerDay < 0 ||
    request.owner === ''
  )
    throw new RangeError('Invalid impact claim limits');
}
export function impactClaimOf(job: ImpactJob): ImpactClaim {
  if (job.owner === null || job.attemptId === null) throw new Error('Expected impact claim');
  return { id: job.id, epoch: job.epoch, owner: job.owner, attemptId: job.attemptId };
}
export function isRepeatedImpactClaim(
  job: ImpactJob,
  receipt: ImpactAttempt,
  request: ImpactClaimRequest,
  now: Date,
): boolean {
  return (
    receipt.jobId === job.id &&
    receipt.owner === request.owner &&
    receipt.state === 'running' &&
    ownsBackgroundClaim(
      job,
      { id: request.id, epoch: receipt.epoch, owner: request.owner, attemptId: request.attemptId },
      now,
    )
  );
}
export function impactSettlement(job: ImpactJob, receipt: ImpactAttempt, outcome: ImpactOutcome) {
  if (outcome.state === 'obsolete')
    return {
      state: outcome.state,
      attempts: job.attempts,
      paid: receipt.paid,
      refund: false,
      retryAt: null,
      askId: null,
      failureClass: null,
      reason: null,
    };
  const write = outcome.judgement;
  if (
    write.customerId !== job.customerId ||
    write.changeRequestId !== job.changeRequestId ||
    write.sinceKey !== job.sinceKey ||
    write.headSha !== job.headSha ||
    write.sourceVersion !== job.sourceVersion
  )
    throw new Error('Impact judgement does not match its claimed job');
  const accepted = ['affects', 'unaffected', 'unsure'].includes(write.verdict);
  if (
    (outcome.state === 'ready') !== accepted ||
    (accepted && !receipt.paid) ||
    (outcome.state === 'waiting_model' && !['no_model', 'failed'].includes(write.verdict)) ||
    (['retryable_failed', 'unsupported'].includes(outcome.state) && write.verdict !== 'failed')
  )
    throw new Error('Invalid impact judgement transition');
  const noModel = write.verdict === 'no_model';
  const refund = receipt.paid && noModel;
  const attempts =
    job.attempts + (!receipt.paid && write.verdict === 'failed' ? 1 : 0) - (refund ? 1 : 0);
  return {
    state: outcome.state,
    attempts,
    paid: noModel ? false : receipt.paid,
    refund,
    retryAt: 'retryAt' in outcome ? outcome.retryAt : null,
    askId: write.askId,
    failureClass: 'failureClass' in outcome ? (outcome.failureClass ?? null) : null,
    reason: 'reason' in outcome ? (outcome.reason ?? null) : null,
  };
}
