import type {
  AsyncCompletionCheck,
  CompletionCheck,
  CompletionContext,
  IoCheckRun,
} from './completion-check.js';

export interface RevisedWork {
  readonly payload: Record<string, unknown>;
  readonly gateContext: unknown;
}

export interface RevisesWork {
  readonly completionChecks: readonly CompletionCheck[];
  ioCompletionChecks(run?: IoCheckRun): readonly AsyncCompletionCheck[];
  workOf(submitted: unknown): RevisedWork | undefined;
}

export interface RevisingContract {
  revises?: RevisesWork;
}

function contextOfWork(ctx: CompletionContext, work: RevisedWork): CompletionContext {
  return { ...ctx, submitted: work.payload, gateContext: work.gateContext };
}

export function onRevision<TPayload, TGateCtx>(
  check: CompletionCheck,
  revises: RevisesWork,
): CompletionCheck<TPayload, TGateCtx> {
  return {
    ...(check.followUpBound !== undefined && { followUpBound: check.followUpBound }),
    ...(check.triggers !== undefined && { triggers: check.triggers }),
    id: check.id,
    check(ctx) {
      const work = revises.workOf(ctx.submitted);
      return work === undefined ? null : check.check(contextOfWork(ctx, work));
    },
  };
}

export function onRevisionIo<TPayload, TGateCtx>(
  check: AsyncCompletionCheck,
  revises: RevisesWork,
): AsyncCompletionCheck<TPayload, TGateCtx> {
  const { available, followUpBound, askedAtBound, timeoutMs } = check;
  return {
    ...(available !== undefined && {
      available: (workspace) => check.available?.(workspace) !== false,
    }),
    ...(followUpBound !== undefined && { followUpBound }),
    ...(askedAtBound !== undefined && { askedAtBound }),
    ...(timeoutMs !== undefined && { timeoutMs }),
    id: check.id,
    async check(ctx, workspace, signal) {
      const work = revises.workOf(ctx.submitted);
      return work === undefined ? null : check.check(contextOfWork(ctx, work), workspace, signal);
    },
  };
}
