// Data-only execution protocol. The workflow owns the allowance and the exact physical
// execution owner; hosts retain payloads/reports outside workflow state and reserve by source.

export interface BudgetContinuationOwner {
  readonly workflowId: string;
  readonly changeRequestId: string;
  readonly generation: number;
  readonly executionEpoch: number;
  readonly stepKey: string;
  readonly cycle: number;
  readonly activityType: string;
  readonly activityRecordId: string;
  readonly seat: {
    readonly kind: 'single' | 'panel_member' | 'panel_consolidator';
    readonly key: string;
  };
}

export interface BudgetContinuationRef {
  readonly kind: 'record_bundle';
  readonly id: string;
}

export interface BudgetContinuationSourceHeader {
  readonly sourceId: string;
  readonly owner: BudgetContinuationOwner;
  readonly contractId: string;
  readonly draftRevision: number;
  readonly segment: number;
  readonly originalDeadlineAt: number;
}

export interface BudgetContinuationSource extends BudgetContinuationSourceHeader {
  readonly partialRef: BudgetContinuationRef;
}

export type BudgetContinuationRefusal =
  | 'stale_generation'
  | 'stale_epoch'
  | 'stale_step'
  | 'stale_cycle'
  | 'stale_record'
  | 'source_conflict'
  | 'limit'
  | 'deadline'
  | 'unavailable';

export type BudgetContinuationReceipt =
  | {
      readonly accepted: true;
      readonly sourceId: string;
      readonly reservationId: string;
      readonly ordinal: number;
      readonly generation: number;
      readonly seq?: number;
    }
  | {
      readonly accepted: false;
      readonly sourceId: string;
      readonly reason: BudgetContinuationRefusal;
    };

export interface BudgetContinuationSnapshot {
  readonly payload: unknown;
  readonly draft: Record<string, unknown>;
  readonly report: Record<string, unknown>;
  readonly agentSessionId: string | null;
}

export interface StoredBudgetContinuation extends BudgetContinuationSnapshot {
  readonly header: BudgetContinuationSourceHeader;
  readonly digest: string;
}

export interface BudgetContinuations {
  // Checkpoints preserve progress/reporting without claiming an accepted submission.
  persistCheckpoint(
    owner: BudgetContinuationOwner,
    snapshot: BudgetContinuationSnapshot,
  ): Promise<BudgetContinuationRef>;
  loadCheckpoint(
    ref: BudgetContinuationRef,
    owner: BudgetContinuationOwner,
  ): Promise<BudgetContinuationSnapshot>;
  persistPartial(
    header: BudgetContinuationSourceHeader,
    snapshot: BudgetContinuationSnapshot,
  ): Promise<BudgetContinuationRef>;
  findPartial(header: BudgetContinuationSourceHeader): Promise<{
    readonly ref: BudgetContinuationRef;
    readonly stored: StoredBudgetContinuation;
  } | null>;
  reserve(
    source: BudgetContinuationSource,
    options?: { readonly signal?: AbortSignal; readonly deadlineAt?: number },
  ): Promise<BudgetContinuationReceipt>;
  load(
    ref: BudgetContinuationRef,
    owner: BudgetContinuationOwner,
  ): Promise<StoredBudgetContinuation>;
}

export interface BudgetContinuationStop {
  readonly kind: 'limit' | 'deadline' | 'ownership';
  readonly sourceId: string;
  readonly partialRef: BudgetContinuationRef;
}

export interface BudgetContinuationContext {
  readonly owner: BudgetContinuationOwner;
  readonly delegate: BudgetContinuations;
}
