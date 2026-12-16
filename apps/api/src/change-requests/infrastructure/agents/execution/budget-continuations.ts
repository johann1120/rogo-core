import {
  BudgetContinuationUnavailableError,
  checkpointEvidenceKey,
  decodeBudgetContinuationCheckpoint,
  decodeStoredBudgetContinuation,
  digestOf,
  parseBudgetContinuationSnapshot,
  validateAcceptedPartial,
  validateSourceIdentity,
} from '../../../core/structured-contract/budget-continuation-evidence.js';

export {
  BudgetContinuationUnavailableError,
  decodeBudgetContinuationCheckpoint,
  decodeStoredBudgetContinuation,
} from '../../../core/structured-contract/budget-continuation-evidence.js';

import type {
  BudgetContinuationOwner,
  BudgetContinuationReceipt,
  BudgetContinuationRef,
  BudgetContinuationSnapshot,
  BudgetContinuationSourceHeader,
  BudgetContinuations,
  StoredBudgetContinuation,
} from '../../../../agent-execution/core/ports/BudgetContinuations.port.js';
import type { IWorkflowEngine } from '../../../../shared/core/ports/WorkflowEngine.port.js';
import type { ICrEvidence } from '../../../core/ports/CrEvidence.port.js';
import { canonicalJson } from '../../../core/state/projection.js';
import {
  budgetContinuationOwnerSchema,
  budgetContinuationReceiptSchema,
  budgetContinuationSourceHeaderSchema,
  budgetContinuationSourceSchema,
  sourceMatchesReceipt,
} from '../../../core/structured-contract/budget-continuation-state.js';

export interface BudgetContinuationDelegatePorts {
  evidence: ICrEvidence;
  workflow: Pick<IWorkflowEngine, 'update'>;
  // The reader must validate the exact active eligible canonical descriptor, not recordIds.
  assertOwner(owner: BudgetContinuationOwner): Promise<void>;
  maxBytes: number;
  updateDeadlineMs: number;
  now?: () => number;
}

// Composition supplies the canonical ownership reader. This adapter never discovers an owner
// from a rendered activity path or grants an allowance locally.
export function createBudgetContinuations(
  ports: BudgetContinuationDelegatePorts,
): BudgetContinuations {
  if (
    !Number.isSafeInteger(ports.maxBytes) ||
    ports.maxBytes <= 0 ||
    !Number.isSafeInteger(ports.updateDeadlineMs) ||
    ports.updateDeadlineMs <= 0
  )
    throw new BudgetContinuationUnavailableError('Continuation storage bounds are unavailable');
  const now = ports.now ?? Date.now;
  const owned = async <T>(
    owner: BudgetContinuationOwner,
    operation: () => Promise<T>,
  ): Promise<T> => {
    budgetContinuationOwnerSchema.parse(owner);
    await ports.assertOwner(owner);
    const result = await operation();
    await ports.assertOwner(owner);
    return result;
  };
  const assertStorable = (value: unknown): void => {
    if (Buffer.byteLength(canonicalJson(value), 'utf8') > ports.maxBytes)
      throw new BudgetContinuationUnavailableError(
        'Continuation evidence exceeds its storage bound',
      );
  };
  const decodePartial = (
    value: unknown,
    owner: BudgetContinuationOwner,
  ): StoredBudgetContinuation => decodeStoredBudgetContinuation(value, owner, ports.maxBytes);
  const verifyRow = async (
    owner: BudgetContinuationOwner,
    ref: BudgetContinuationRef,
    key: string,
    value: Record<string, unknown>,
  ): Promise<void> => {
    const row = await ports.evidence.findByKey(owner.changeRequestId, owner.generation, key);
    if (
      row?.id !== ref.id ||
      row.kind !== 'record_bundle' ||
      canonicalJson(row.payload) !== canonicalJson(value)
    )
      throw new BudgetContinuationUnavailableError(
        'Continuation evidence row kind or identity does not match',
      );
  };
  return {
    async persistCheckpoint(owner, snapshot) {
      const body = { owner, ...parseBudgetContinuationSnapshot(snapshot) };
      const digest = digestOf(body);
      const payload = { purpose: 'budget_checkpoint', version: 1, ...body, digest };
      assertStorable(payload);
      const saved = await owned(owner, () =>
        ports.evidence.save({
          changeRequestId: owner.changeRequestId,
          generation: owner.generation,
          key: checkpointEvidenceKey(owner, digest),
          kind: 'record_bundle',
          payload,
        }),
      );
      return { kind: 'record_bundle', id: saved.id };
    },
    async loadCheckpoint(ref, owner) {
      return await owned(owner, async () => {
        const value = await ports.evidence.load(owner.changeRequestId, ref.id);
        const snapshot = decodeBudgetContinuationCheckpoint(value, owner, ports.maxBytes);
        await verifyRow(
          owner,
          ref,
          checkpointEvidenceKey(owner, digestOf({ owner, ...snapshot })),
          value,
        );
        return snapshot;
      });
    },
    async persistPartial(header, snapshot) {
      budgetContinuationSourceHeaderSchema.parse(header);
      validateSourceIdentity(header);
      const body = { header, ...parseBudgetContinuationSnapshot(snapshot) };
      validateAcceptedPartial(body);
      const payload = { purpose: 'budget_partial', version: 1, ...body, digest: digestOf(body) };
      assertStorable(payload);
      const saved = await owned(header.owner, () =>
        ports.evidence.save({
          changeRequestId: header.owner.changeRequestId,
          generation: header.owner.generation,
          key: partialKey(header),
          kind: 'record_bundle',
          payload,
        }),
      );
      return { kind: 'record_bundle', id: saved.id };
    },
    async findPartial(header) {
      budgetContinuationSourceHeaderSchema.parse(header);
      validateSourceIdentity(header);
      return await owned(header.owner, async () => {
        const saved = await ports.evidence.findByKey(
          header.owner.changeRequestId,
          header.owner.generation,
          partialKey(header),
        );
        if (saved === null) return null;
        if (saved.kind !== 'record_bundle')
          throw new BudgetContinuationUnavailableError('Continuation evidence kind does not match');
        const stored = decodePartial(saved.payload, header.owner);
        if (canonicalJson(stored.header) !== canonicalJson(header))
          throw new BudgetContinuationUnavailableError(
            'Continuation source header conflicts with stored evidence',
          );
        return { ref: { kind: 'record_bundle' as const, id: saved.id }, stored };
      });
    },
    async load(ref, owner) {
      return await owned(owner, async () => {
        const value = await ports.evidence.load(owner.changeRequestId, ref.id);
        const stored = decodePartial(value, owner);
        await verifyRow(owner, ref, partialKey(stored.header), value);
        return stored;
      });
    },
    async reserve(source, options) {
      budgetContinuationSourceSchema.parse(source);
      validateSourceIdentity(source);
      options?.signal?.throwIfAborted();
      const remaining =
        Math.min(source.originalDeadlineAt, options?.deadlineAt ?? Infinity) - now();
      if (remaining <= 0) return { accepted: false, sourceId: source.sourceId, reason: 'deadline' };
      // A transport uncertainty is deliberately not translated to refusal/acceptance. Retrying
      // this operation reuses precisely sourceId and immutable args through Temporal's Update.
      return await owned(source.owner, async () => {
        const parsed = budgetContinuationReceiptSchema.parse(
          await ports.workflow.update({
            workflowId: source.owner.workflowId,
            update: 'reserveContinuation',
            updateId: source.sourceId,
            args: [source],
            deadlineMs: Math.max(1, Math.floor(Math.min(remaining, ports.updateDeadlineMs))),
          }),
        );
        const receipt: BudgetContinuationReceipt = parsed.accepted
          ? {
              accepted: true,
              sourceId: parsed.sourceId,
              reservationId: parsed.reservationId,
              ordinal: parsed.ordinal,
              generation: parsed.generation,
              ...(parsed.seq === undefined ? {} : { seq: parsed.seq }),
            }
          : parsed;
        options?.signal?.throwIfAborted();
        if (!sourceMatchesReceipt(source, receipt))
          throw new BudgetContinuationUnavailableError(
            'Continuation reservation receipt does not match its source',
          );
        return receipt;
      });
    },
  };
}

function partialKey(header: BudgetContinuationSourceHeader): string {
  return `continuation:${header.owner.activityRecordId}:submission:${String(header.draftRevision)}`;
}
export type BudgetContinuationResolver = (owner: BudgetContinuationOwner) => BudgetContinuations;
let resolver: BudgetContinuationResolver | undefined;
export function registerBudgetContinuationResolver(value: BudgetContinuationResolver): void {
  resolver = value;
}
export function resolveBudgetContinuations(owner: BudgetContinuationOwner): BudgetContinuations {
  if (resolver === undefined)
    throw new BudgetContinuationUnavailableError('Continuation delegate is not wired');
  return resolver(owner);
}
export function resetBudgetContinuationResolver(): void {
  resolver = undefined;
}

export type BudgetContinuationHandoffResolver = (
  newOwner: BudgetContinuationOwner,
  sourceRecordId: string,
  ref: BudgetContinuationRef,
) => Promise<BudgetContinuationSnapshot>;
let handoffResolver: BudgetContinuationHandoffResolver | undefined;
export function registerBudgetContinuationHandoffResolver(
  value: BudgetContinuationHandoffResolver,
): void {
  handoffResolver = value;
}
export async function resolveBudgetContinuationHandoff(
  newOwner: BudgetContinuationOwner,
  sourceRecordId: string,
  ref: BudgetContinuationRef,
): Promise<BudgetContinuationSnapshot> {
  if (handoffResolver === undefined)
    throw new BudgetContinuationUnavailableError('Continuation progress handoff is not wired');
  return await handoffResolver(newOwner, sourceRecordId, ref);
}
export function resetBudgetContinuationHandoffResolver(): void {
  handoffResolver = undefined;
}
