import { z } from 'zod';
import type {
  BudgetContinuationOwner,
  BudgetContinuationSnapshot,
  BudgetContinuationSourceHeader,
  StoredBudgetContinuation,
} from '../../../agent-execution/core/ports/BudgetContinuations.port.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import { DomainError } from '../../../shared/core/domain/errors.js';
import { canonicalJson } from '../state/projection.js';
import {
  budgetContinuationOwnerSchema,
  budgetContinuationSourceHeaderSchema,
  parsedBudgetContinuation,
  sameBudgetOwner,
} from './budget-continuation-state.js';

const snapshotSchema = z.strictObject({
  payload: z.unknown(),
  draft: z.record(z.string(), z.unknown()),
  report: z.record(z.string(), z.unknown()),
  agentSessionId: z.string().min(1).nullable(),
});
const storedSchema = snapshotSchema.extend({
  purpose: z.literal('budget_partial'),
  version: z.literal(1),
  header: budgetContinuationSourceHeaderSchema,
  digest: z.string().regex(/^[a-f0-9]{64}$/u),
});
const checkpointSchema = snapshotSchema.extend({
  purpose: z.literal('budget_checkpoint'),
  version: z.literal(1),
  owner: budgetContinuationOwnerSchema,
  digest: z.string().regex(/^[a-f0-9]{64}$/u),
});

export class BudgetContinuationUnavailableError extends DomainError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'BudgetContinuationUnavailableError';
  }
}

export function validateSourceIdentity(header: BudgetContinuationSourceHeader): void {
  if (
    header.sourceId !==
    `${header.owner.activityRecordId}:submission:${String(header.draftRevision)}`
  )
    throw new BudgetContinuationUnavailableError(
      'Continuation source identity does not match its accepted revision',
    );
}
export function digestOf(value: unknown): string {
  return sha256(canonicalJson(value));
}

// Handoff composition must first authorize sourceRecordId against the new active owner. It may
// then decode using the source record's independently read owner, without pretending that old
// authority is the new record's. This decoder itself grants no right to drive or reserve.
export function decodeBudgetContinuationCheckpoint(
  value: unknown,
  expectedOwner: BudgetContinuationOwner,
  maxBytes: number,
): BudgetContinuationSnapshot {
  assertEvidenceBound(value, maxBytes);
  const parsed = parseEvidence(checkpointSchema, value);
  const { digest, owner: savedOwner } = parsed;
  const snapshot = {
    payload: parsed.payload,
    draft: parsed.draft,
    report: parsed.report,
    agentSessionId: parsed.agentSessionId,
  };
  if (
    !sameBudgetOwner(savedOwner, expectedOwner) ||
    digestOf({ owner: savedOwner, ...snapshot }) !== digest
  )
    throw new BudgetContinuationUnavailableError(
      'Continuation checkpoint owner or digest does not match',
    );
  return snapshot;
}
export function decodeStoredBudgetContinuation(
  value: unknown,
  expectedOwner: BudgetContinuationOwner,
  maxBytes: number,
): StoredBudgetContinuation {
  assertEvidenceBound(value, maxBytes);
  const parsed = parseEvidence(storedSchema, value);
  const { digest } = parsed;
  const body = {
    header: parsed.header,
    payload: parsed.payload,
    draft: parsed.draft,
    report: parsed.report,
    agentSessionId: parsed.agentSessionId,
  };
  if (!sameBudgetOwner(parsed.header.owner, expectedOwner) || digestOf(body) !== digest)
    throw new BudgetContinuationUnavailableError(
      'Continuation evidence owner or digest does not match',
    );
  validateSourceIdentity(parsed.header);
  validateAcceptedPartial(body);
  return { ...body, digest };
}
export function assertEvidenceBound(value: unknown, maxBytes: number): void {
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0 ||
    Buffer.byteLength(canonicalJson(value), 'utf8') > maxBytes
  )
    throw new BudgetContinuationUnavailableError('Continuation evidence exceeds its storage bound');
}

export function validateAcceptedPartial(
  stored: BudgetContinuationSnapshot & { header: BudgetContinuationSourceHeader },
): void {
  const state = parsedBudgetContinuation(stored.draft['budgetContinuation']);
  const { header } = stored;
  if (
    stored.payload === undefined ||
    state.phase !== 'accepted_partial' ||
    state.activeSubmissionRevision !== header.draftRevision ||
    state.segment !== header.segment ||
    state.originalDeadlineAt !== header.originalDeadlineAt ||
    !sameBudgetOwner(state.owner, header.owner) ||
    stored.draft['contractId'] !== header.contractId ||
    !state.nudges.some((nudge) => nudge.segment === header.segment && nudge.status !== 'dropped') ||
    canonicalJson(stored.payload) !== canonicalJson(stored.draft['submitted'])
  )
    throw new BudgetContinuationUnavailableError(
      'Continuation source does not match its durable accepted partial',
    );
}

export function parseBudgetContinuationSnapshot(value: unknown): BudgetContinuationSnapshot {
  return parseEvidence(snapshotSchema, value);
}

function parseEvidence<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    throw new BudgetContinuationUnavailableError(
      `Invalid continuation evidence: ${parsed.error.message}`,
    );
  return parsed.data;
}

export function checkpointEvidenceKey(owner: BudgetContinuationOwner, digest: string): string {
  return `continuation:${owner.activityRecordId}:checkpoint:${digest}`;
}
