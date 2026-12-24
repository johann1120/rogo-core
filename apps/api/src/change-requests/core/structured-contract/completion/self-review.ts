import type { SelfReviewState, ValidationRecord } from '@rogo/api-schemas';
import { payloadDigest } from '../../../../shared/core/domain/content-digest.js';
import {
  type AsyncCompletionCheck,
  type CompletionCheck,
  type CompletionContext,
  type CompletionFinding,
  fixUpFollowUpBound,
  onceFollowUpBound,
} from './completion-check.js';

export const SELF_REVIEW_CHECK_ID = 'self-review';
export const WORK_REPORTED_CHECK_ID = 'self-review.work-reported';

export interface SelfReview {
  readonly ask: string;
}

export interface SelfReviewCapable {
  selfReview?: SelfReview;
}

export interface WorkBinding {
  readonly digest: string;
  readonly tree: string | null;
}

export function withWorkBinding(
  record: ValidationRecord,
  binding: WorkBinding,
  at: string,
): ValidationRecord {
  const asked = record.selfReview?.askedAt;
  return {
    ...record,
    selfReview: {
      acceptedDigest: binding.digest,
      tree: binding.tree,
      boundAt: at,
      ...(asked !== undefined && { askedAt: asked }),
    },
  };
}

export function withSelfReviewAsked(record: ValidationRecord, at: string): ValidationRecord {
  const state = record.selfReview;
  if (state === undefined || state.askedAt !== undefined) return record;
  return { ...record, selfReview: { ...state, askedAt: at } };
}

export function boundStateOf(
  record: ValidationRecord | undefined,
  submitted: unknown,
): SelfReviewState | null {
  const state = record?.selfReview;
  if (state === undefined || submitted === undefined) return null;
  return state.acceptedDigest === payloadDigest(submitted) ? state : null;
}

export function workChangedSinceAccepted(
  record: ValidationRecord | undefined,
  submitted: unknown,
  treeNow: string | null,
): boolean {
  const state = boundStateOf(record, submitted);
  const previous = state?.tree ?? null;
  return previous !== null && treeNow !== null && previous !== treeNow;
}

export function unreportedWorkMessage(submitTool: string): string {
  return `The work changed after your \`${submitTool}\` was accepted, so the accepted report no longer describes it. Call \`${submitTool}\` again with the report of the work as it is now.`;
}

export function selfReviewCheckOf<TPayload, TGateCtx>(
  contract: SelfReviewCapable,
): CompletionCheck<TPayload, TGateCtx> | null {
  const declared = contract.selfReview;
  if (declared === undefined) return null;
  return {
    id: SELF_REVIEW_CHECK_ID,
    followUpBound: onceFollowUpBound,
    check(ctx: CompletionContext<TPayload, TGateCtx>): CompletionFinding | null {
      if (ctx.followUpsSent.includes(SELF_REVIEW_CHECK_ID)) return null;
      const state = boundStateOf(ctx.validation, ctx.submitted);
      if (state === null || state.askedAt !== undefined) return null;
      return {
        checkId: SELF_REVIEW_CHECK_ID,
        message: `${declared.ask}\n\nIf you change anything, call \`${ctx.submitTool}\` again with the report of the work as it is now. If nothing needs changing, end your turn: the accepted \`${ctx.submitTool}\` stands.`,
        sent: withSelfReviewAsked,
      };
    },
  };
}

export function workReportedCheckOf<TPayload, TGateCtx>(
  contract: SelfReviewCapable,
): AsyncCompletionCheck<TPayload, TGateCtx> | null {
  if (contract.selfReview === undefined) return null;
  return {
    id: WORK_REPORTED_CHECK_ID,
    followUpBound: fixUpFollowUpBound,
    available: (workspace) => workspace.workTree !== undefined,
    async check(ctx, workspace) {
      if (boundStateOf(ctx.validation, ctx.submitted) === null) return null;
      const treeNow = (await workspace.workTree?.()) ?? null;
      if (!workChangedSinceAccepted(ctx.validation, ctx.submitted, treeNow)) return null;
      return { checkId: WORK_REPORTED_CHECK_ID, message: unreportedWorkMessage(ctx.submitTool) };
    },
  };
}
