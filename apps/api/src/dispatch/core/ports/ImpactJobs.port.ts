import type { JudgementWrite } from './DispatchStore.port.js';
import type { OverlapSourceCapture } from './OverlapSources.port.js';

export const IMPACT_JOB_STATES = [
  'queued',
  'running',
  'ready',
  'waiting_budget',
  'waiting_model',
  'retryable_failed',
  'unsupported',
  'obsolete',
] as const;
export type ImpactJobState = (typeof IMPACT_JOB_STATES)[number];
// Immutable references only. The worker reloads selected content and current landed facts.
export interface ImpactJobInput {
  customerId: string;
  repositoryId: string;
  changeRequestId: string;
  sinceKey: string;
  headSha: string;
  sourceVersion: string;
  codeMapVersion: string;
  sourceIdentity: OverlapSourceCapture['identity'];
}
export interface ImpactJob extends ImpactJobInput {
  id: string;
  key: string;
  state: ImpactJobState;
  epoch: number;
  owner: string | null;
  attemptId: string | null;
  attempts: number;
  leaseUntil: Date | null;
  retryAt: Date | null;
  askId: string | null;
  failureClass: string | null;
  reason: string | null;
  createdAt: Date;
  updatedAt: Date;
}
export interface ImpactClaim {
  id: string;
  epoch: number;
  owner: string;
  attemptId: string;
}
export interface ImpactAttempt {
  attemptId: string;
  jobId: string;
  epoch: number;
  owner: string;
  budgetDay: Date;
  paid: boolean;
  state: ImpactJobState | 'expired';
  createdAt: Date;
  finishedAt: Date | null;
  askId: string | null;
  failureClass: string | null;
  reason: string | null;
}
export type ImpactOutcome =
  | { state: 'ready'; judgement: JudgementWrite }
  | {
      state: 'waiting_model';
      judgement: JudgementWrite;
      retryAt: Date;
      failureClass?: string;
      reason?: string;
    }
  | {
      state: 'retryable_failed';
      judgement: JudgementWrite;
      retryAt: Date | null;
      failureClass: string;
      reason: string;
    }
  | { state: 'unsupported'; judgement: JudgementWrite; failureClass: string; reason: string }
  | { state: 'obsolete' };
export interface ImpactClaimRequest {
  id: string;
  owner: string;
  attemptId: string;
  now: Date;
  leaseMs: number;
  maxPerDay: number;
  maxAttempts: number;
  hasModel: boolean;
  maxConcurrentPerCustomer?: number;
}
export interface ImpactDueRequest {
  now: Date;
  limit: number;
  perCustomer: number;
  excludeCustomerIds?: readonly string[];
}
export interface IImpactJobReader {
  get(id: string): Promise<ImpactJob | null>;
  forCustomer(customerId: string): Promise<ImpactJob[]>;
  attemptsOf(id: string): Promise<ImpactAttempt[]>;
  budgetUsed(customerId: string, now: Date): Promise<number>;
}
export interface IImpactJobCommands {
  enqueue(input: ImpactJobInput, now: Date, transaction?: unknown): Promise<ImpactJob>;
  deferModelCheck(id: string, epoch: number, now: Date, retryAt: Date): Promise<boolean>;
  obsoleteForChangeRequest(changeRequestId: string, now: Date): Promise<void>;
  removeForChangeRequest(changeRequestId: string): Promise<void>;
  removeForRepository(repositoryId: string): Promise<void>;
}
export interface IImpactJobWorker {
  due(request: ImpactDueRequest): Promise<ImpactJob[]>;
  claim(request: ImpactClaimRequest): Promise<ImpactJob | null>;
  heartbeat(claim: ImpactClaim, now: Date, leaseMs: number): Promise<boolean>;
  settle(
    claim: ImpactClaim,
    outcome: ImpactOutcome,
    now: Date,
    transaction?: unknown,
  ): Promise<boolean>;
}
export interface IImpactJobs extends IImpactJobReader, IImpactJobCommands, IImpactJobWorker {}
