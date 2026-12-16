import { z } from 'zod';
import type {
  BudgetContinuationOwner,
  BudgetContinuationSource,
} from '../../../agent-execution/core/ports/BudgetContinuations.port.js';
import { DomainError } from '../../../shared/core/domain/errors.js';

export class BudgetContinuationStateError extends DomainError {}

export const BUDGET_CONTINUATION_KEY = 'budgetContinuation';
export const BUDGET_CONTINUATION_CHECKPOINT_KEY = 'budgetContinuationCheckpoint';

const text = z.string().min(1).max(2048);
export const budgetContinuationOwnerSchema = z.strictObject({
  workflowId: text,
  changeRequestId: text,
  generation: z.number().int().nonnegative(),
  executionEpoch: z.number().int().nonnegative(),
  stepKey: text,
  cycle: z.number().int().positive(),
  activityType: text,
  activityRecordId: text,
  seat: z.strictObject({
    kind: z.enum(['single', 'panel_member', 'panel_consolidator']),
    key: text,
  }),
});
export const budgetContinuationRefSchema = z.strictObject({
  kind: z.literal('record_bundle'),
  id: text,
});
export const budgetContinuationCheckpointSchema = z.strictObject({
  version: z.literal(1),
  ref: budgetContinuationRefSchema,
});
export const budgetContinuationSourceHeaderSchema = z.strictObject({
  sourceId: text,
  owner: budgetContinuationOwnerSchema,
  contractId: text,
  draftRevision: z.number().int().positive(),
  segment: z.number().int().positive(),
  originalDeadlineAt: z.number().int().positive(),
});
export const budgetContinuationSourceSchema = budgetContinuationSourceHeaderSchema.extend({
  partialRef: budgetContinuationRefSchema,
});
export const budgetContinuationReceiptSchema = z.discriminatedUnion('accepted', [
  z.strictObject({
    accepted: z.literal(true),
    sourceId: text,
    reservationId: text,
    ordinal: z.number().int().positive(),
    generation: z.number().int().nonnegative(),
    seq: z.number().int().nonnegative().optional(),
  }),
  z.strictObject({
    accepted: z.literal(false),
    sourceId: text,
    reason: z.enum([
      'stale_generation',
      'stale_epoch',
      'stale_step',
      'stale_cycle',
      'stale_record',
      'source_conflict',
      'limit',
      'deadline',
      'unavailable',
    ]),
  }),
]);
export const budgetContinuationStateSchema = z.strictObject({
  version: z.literal(1),
  owner: budgetContinuationOwnerSchema,
  originalDeadlineAt: z.number().int().positive(),
  segment: z.number().int().positive(),
  acceptedRevision: z.number().int().nonnegative(),
  activeSubmissionRevision: z.number().int().positive().nullable(),
  phase: z.enum(['driving', 'accepted_partial', 'reserved', 'stopped', 'final']),
  nudges: z
    .array(
      z.strictObject({
        segment: z.number().int().positive(),
        checkId: z.enum(['submit-before-turn-cap', 'submit-before-deadline']),
        status: z.enum(['offered', 'sent', 'dropped']),
      }),
    )
    .max(80),
  source: budgetContinuationSourceSchema.nullable(),
  receipt: budgetContinuationReceiptSchema.nullable(),
  completedSegments: z
    .array(
      z.strictObject({
        segment: z.number().int().positive(),
        reportRef: budgetContinuationRefSchema,
        agentSessionId: text.nullable(),
      }),
    )
    .max(21),
});
export type BudgetContinuationState = z.infer<typeof budgetContinuationStateSchema>;
export type BudgetNudgeId = BudgetContinuationState['nudges'][number]['checkId'];

export function initialBudgetContinuation(
  owner: BudgetContinuationOwner,
  deadlineAt: number,
): BudgetContinuationState {
  return budgetContinuationStateSchema.parse({
    version: 1,
    owner,
    originalDeadlineAt: deadlineAt,
    segment: 1,
    acceptedRevision: 0,
    activeSubmissionRevision: null,
    phase: 'driving',
    nudges: [],
    source: null,
    receipt: null,
    completedSegments: [],
  });
}

export function parsedBudgetContinuation(value: unknown): BudgetContinuationState {
  const parsed = budgetContinuationStateSchema.safeParse(value);
  if (!parsed.success)
    throw new BudgetContinuationStateError(
      `Invalid continuation metadata: ${parsed.error.message}`,
    );
  const state = parsed.data;
  if (
    state.activeSubmissionRevision !== null &&
    state.activeSubmissionRevision !== state.acceptedRevision
  )
    throw new BudgetContinuationStateError(
      'Continuation active submission revision does not match its accepted revision',
    );
  if (
    (state.phase === 'final' ||
      state.phase === 'accepted_partial' ||
      state.phase === 'reserved' ||
      state.phase === 'stopped') &&
    state.activeSubmissionRevision === null
  )
    throw new BudgetContinuationStateError(
      'Continuation delivery phase has no active accepted submission',
    );
  if (state.phase === 'driving' && state.activeSubmissionRevision !== null)
    throw new BudgetContinuationStateError(
      'Driving continuation retains a previous active submission',
    );
  if (
    state.source !== null &&
    (!sameBudgetOwner(state.source.owner, state.owner) ||
      state.source.draftRevision !== state.acceptedRevision ||
      state.source.segment !== state.segment ||
      state.source.originalDeadlineAt !== state.originalDeadlineAt ||
      state.source.sourceId !==
        `${state.owner.activityRecordId}:submission:${String(state.acceptedRevision)}`)
  )
    throw new BudgetContinuationStateError('Continuation source does not own its accepted segment');
  if (
    state.receipt !== null &&
    (state.source === null || !sourceMatchesReceipt(state.source, state.receipt))
  )
    throw new BudgetContinuationStateError(
      'Continuation receipt does not match its immutable source',
    );
  if (state.phase === 'reserved' && state.receipt?.accepted !== true)
    throw new BudgetContinuationStateError(
      'Reserved continuation has no accepted workflow receipt',
    );
  if (
    state.nudges.some((nudge) => nudge.segment > state.segment) ||
    state.completedSegments.some(
      (entry) =>
        entry.segment > state.segment ||
        (entry.segment === state.segment && state.phase !== 'reserved'),
    )
  )
    throw new BudgetContinuationStateError('Continuation history is ahead of its driving segment');
  return state;
}

export function isBudgetNudge(value: string): value is BudgetNudgeId {
  return value === 'submit-before-turn-cap' || value === 'submit-before-deadline';
}

export function sameBudgetOwner(a: BudgetContinuationOwner, b: BudgetContinuationOwner): boolean {
  return (
    a.workflowId === b.workflowId &&
    a.changeRequestId === b.changeRequestId &&
    a.generation === b.generation &&
    a.executionEpoch === b.executionEpoch &&
    a.stepKey === b.stepKey &&
    a.cycle === b.cycle &&
    a.activityType === b.activityType &&
    a.activityRecordId === b.activityRecordId &&
    a.seat.kind === b.seat.kind &&
    a.seat.key === b.seat.key
  );
}

export function sourceMatchesReceipt(
  source: BudgetContinuationSource,
  receipt: z.infer<typeof budgetContinuationReceiptSchema>,
): boolean {
  return (
    source.sourceId === receipt.sourceId &&
    (!receipt.accepted || receipt.generation === source.owner.generation)
  );
}
