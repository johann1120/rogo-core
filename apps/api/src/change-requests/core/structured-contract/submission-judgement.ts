// Pure submission steps. Live submit, finalization and diagnosis use the same coordinator.

import { isRecord } from '@rogo/api-schemas/primitives';
import type { ZodSafeParseResult } from 'zod';
import type { $ZodIssue as ZodIssue } from 'zod/v4/core';
import type { StructuredContract } from './contract.js';
import { type GateRefusal, judgeGate } from './obligations.js';
import { isReviseSubmission, mergeRevise } from './revise-merge.js';
import { repairShape, type ShapeRepair } from './shape-repair.js';

export type SubmitGateContract<TPayload, TGateCtx> = Pick<
  StructuredContract<TPayload, TGateCtx>,
  | 'id'
  | 'submitTool'
  | 'schema'
  | 'normalise'
  | 'advertisedSchema'
  | 'prepareGate'
  | 'gate'
  | 'gateFindings'
  | 'answersObligations'
  | 'attestsObligations'
  | 'reviewProtocol'
  | 'revise'
> &
  Partial<
    Pick<StructuredContract<TPayload, TGateCtx>, 'toOutput' | 'activityType' | 'writesWorktree'>
  >;

export type SubmissionCandidate<T> =
  | {
      kind: 'candidate';
      payload: T;
      raw: Record<string, unknown>;
      merged: boolean;
      repairs?: ShapeRepair[];
    }
  | {
      kind: 'schema';
      issues: ZodIssue[];
      merged: boolean;
      mergeFailure?: true;
      repairs?: ShapeRepair[];
    }
  | { kind: 'merge_refused'; code: string; reason: string };

export function submissionCandidate<P, C>(
  contract: SubmitGateContract<P, C>,
  ctx: C,
  sent: unknown,
): SubmissionCandidate<P> {
  const envelope =
    isRecord(sent) && contract.revise !== undefined && isReviseSubmission(contract, sent)
      ? repairShape(contract.advertisedSchema ?? contract.schema, sent).payload
      : sent;
  const merge = mergeRevise(contract, ctx, envelope);
  if (merge.kind === 'refused') return { ...merge, kind: 'merge_refused' };
  if (merge.kind === 'invalid')
    return { kind: 'schema', issues: merge.issues, merged: false, mergeFailure: true };
  if (!isRecord(merge.payload)) {
    const parsed = contract.schema.safeParse(merge.payload);
    if (!parsed.success) return { kind: 'schema', issues: parsed.error.issues, merged: false };
    throw new Error('A structured submission schema must return an object');
  }
  const first = repairShape(contract.schema, merge.payload);
  // Some contracts synthesize required fields, so only a shape that cannot yet parse needs the
  // old pre-parse normalization fallback. Ordinary candidates normalize after fact preparation.
  const firstParse = contract.schema.safeParse(first.payload);
  const normalized = firstParse.success
    ? first.payload
    : (contract.normalise?.(first.payload, ctx) ?? first.payload);
  const repaired = repairShape(contract.schema, normalized);
  const raw = repaired.payload;
  const parsed: ZodSafeParseResult<P> = contract.schema.safeParse(raw);
  const repairs = [...first.repairs, ...repaired.repairs];
  return parsed.success
    ? { kind: 'candidate', payload: parsed.data, raw, merged: merge.kind === 'merged', repairs }
    : { kind: 'schema', issues: parsed.error.issues, merged: merge.kind === 'merged', repairs };
}

export function normalizeCandidate<P, C>(
  contract: SubmitGateContract<P, C>,
  ctx: C,
  candidate: Extract<SubmissionCandidate<P>, { kind: 'candidate' }>,
): SubmissionCandidate<P> {
  const normalized = contract.normalise?.(candidate.raw, ctx) ?? candidate.raw;
  const repaired = repairShape(contract.schema, normalized);
  const raw = repaired.payload;
  const repairs = [...(candidate.repairs ?? []), ...repaired.repairs];
  const parsed = contract.schema.safeParse(raw);
  return parsed.success
    ? { ...candidate, payload: parsed.data, raw, repairs }
    : { kind: 'schema', issues: parsed.error.issues, merged: candidate.merged, repairs };
}

/** Pure over the parsed candidate and the facts preparation supplied. */
export function judgeSubmission<P, C>(
  contract: SubmitGateContract<P, C>,
  ctx: C,
  payload: P,
): GateRefusal | null {
  return judgeGate(contract, payload, ctx);
}
