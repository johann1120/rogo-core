// Composes the three layers — base → role → activity — and hands back the
// FIRST finding: one instruction per follow-up, so the model is never asked
// two things at once. It composes; it does not judge (every rule is a check).
//
// Pure checks first, filtered by the trigger that asked. I/O checks only at the
// end of a turn and only once every pure check has passed, each bounded by its
// own time limit (or none, `timeoutMs: null`); one that times out or throws is
// reported to the caller as unavailable and never to the model — except a
// `CompletionCheckBlockedError`, which is thrown on: that check must not be
// passed over, and the run ends on it. A check that times out is also told so —
// its signal is aborted — so a call it holds open is cancelled, not left to
// answer a verifier that stopped listening (in-session-doer-validation 5.5).

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { HeadlessRunCaps } from '../../../../agent-execution/core/domain/agent.js';
import { getLogger } from '../../../../logger.js';
import { withTimeout } from '../../../../shared/core/domain/timeout.js';
import { BASE_COMPLETION_CHECKS } from './base-checks.js';
import {
  type AsyncCompletionCheck,
  type CompletionCheck,
  CompletionCheckBlockedError,
  type CompletionCheckSet,
  type CompletionContext,
  type CompletionFinding,
  type CompletionWorkspace,
  completionLimits,
  DEFAULT_TRIGGERS,
  fixUpFollowUpBound,
} from './completion-check.js';
import { ROLE_COMPLETION_CHECKS, type RoleCompletionChecks } from './role-checks.js';

export interface CompletionLayers<TPayload = unknown, TGateCtx = unknown> {
  // `ActivitySpec.activityRole`; selects the role layer.
  readonly role?: string;
  // The activity's own (`StructuredContract.completionChecks` / `ioCompletionChecks`).
  readonly activity?: CompletionCheckSet<TPayload, TGateCtx>;
  // The role registry; the default is the shipped one. Tests pass their own.
  readonly roles?: RoleCompletionChecks;
}

// An I/O check that could not answer — timed out or threw.
export interface UnavailableCheck {
  readonly checkId: string;
  readonly reason: string;
}

// What one check came to (`completion.check.ran`): a finding sent back to the model, nothing to
// say, or — an I/O check only — no answer.
type CheckVerdict = 'finding' | 'passed' | 'unavailable';

export class CompletionVerifier<TPayload = unknown, TGateCtx = unknown> {
  private readonly checks: readonly CompletionCheck<TPayload, TGateCtx>[];
  private readonly ioChecks: readonly AsyncCompletionCheck<TPayload, TGateCtx>[];

  constructor(layers: CompletionLayers<TPayload, TGateCtx> = {}) {
    // The role layer is typed for any payload: a role spans activities.
    const role = (
      layers.role === undefined ? undefined : (layers.roles ?? ROLE_COMPLETION_CHECKS)[layers.role]
    ) as CompletionCheckSet<TPayload, TGateCtx> | undefined;
    this.checks = [
      ...(BASE_COMPLETION_CHECKS as readonly CompletionCheck<TPayload, TGateCtx>[]),
      ...(role?.checks ?? []),
      ...(layers.activity?.checks ?? []),
    ];
    this.ioChecks = [...(role?.ioChecks ?? []), ...(layers.activity?.ioChecks ?? [])];
  }

  followUpBounds(
    limits: HeadlessRunCaps,
    workspace?: CompletionWorkspace,
  ): ReadonlyMap<string, number | null> {
    const bounds = new Map<string, number | null>();
    for (const check of this.checks) {
      if ((check.triggers ?? DEFAULT_TRIGGERS).includes('end_turn')) {
        bounds.set(check.id, (check.followUpBound ?? fixUpFollowUpBound)(limits));
      }
    }
    if (workspace !== undefined) {
      for (const check of this.ioChecks) {
        if (check.available?.(workspace) === false) continue;
        bounds.set(check.id, (check.followUpBound ?? fixUpFollowUpBound)(limits));
      }
    }
    return bounds;
  }

  // The pure checks only. Null when none of them finds anything.
  // Each check that ran is a debug `completion.check.ran`: pure checks run at every turn end and
  // take no time, so their verdicts are detail, not the run's story.
  firstFinding(ctx: CompletionContext<TPayload, TGateCtx>): CompletionFinding | null {
    for (const check of this.checks) {
      if (!(check.triggers ?? DEFAULT_TRIGGERS).includes(ctx.trigger)) continue;
      const started = Date.now();
      const finding = check.check(ctx);
      logCheckRan('debug', {
        check: check.id,
        kind: 'pure',
        trigger: ctx.trigger,
        verdict: finding === null ? 'passed' : 'finding',
        durationMs: Date.now() - started,
      });
      if (finding !== null) return finding;
    }
    return null;
  }

  // Every layer, the I/O checks included when a workspace is given. Null when
  // the run is finished.
  async finding(
    ctx: CompletionContext<TPayload, TGateCtx>,
    workspace?: CompletionWorkspace,
    onUnavailable?: (unavailable: UnavailableCheck) => void | Promise<void>,
  ): Promise<CompletionFinding | null> {
    const pure = this.firstFinding(ctx);
    if (pure !== null || ctx.trigger !== 'end_turn' || workspace === undefined) return pure;
    for (const check of this.ioChecks) {
      // An I/O check (the repository's checks, the document scripts, the claim verifier) takes seconds to
      // minutes and decides the turn: each is an info `completion.check.ran`.
      const started = Date.now();
      const outcome = await bounded(check, ctx, workspace);
      const durationMs = Date.now() - started;
      if ('unavailable' in outcome) {
        logCheckRan('info', {
          check: check.id,
          kind: 'io',
          trigger: ctx.trigger,
          verdict: 'unavailable',
          durationMs,
          reason: outcome.unavailable,
          ...(outcome.err !== undefined && { err: outcome.err }),
        });
        await onUnavailable?.({ checkId: check.id, reason: outcome.unavailable });
        continue;
      }
      logCheckRan('info', {
        check: check.id,
        kind: 'io',
        trigger: ctx.trigger,
        verdict: outcome.finding === null ? 'passed' : 'finding',
        durationMs,
      });
      if (outcome.finding !== null) return outcome.finding;
    }
    return null;
  }
}

function logCheckRan(
  level: 'debug' | 'info',
  fields: {
    check: string;
    kind: 'pure' | 'io';
    trigger: string;
    verdict: CheckVerdict;
    durationMs: number;
    reason?: string;
    err?: unknown;
  },
): void {
  if (level === 'debug') getLogger().debug(fields, 'completion.check.ran');
  else getLogger().info(fields, 'completion.check.ran');
}

async function bounded<TPayload, TGateCtx>(
  check: AsyncCompletionCheck<TPayload, TGateCtx>,
  ctx: CompletionContext<TPayload, TGateCtx>,
  workspace: CompletionWorkspace,
): Promise<{ finding: CompletionFinding | null } | { unavailable: string; err?: unknown }> {
  let timeoutMs: number | null = completionLimits(ctx).completionIoTimeoutMs;
  if (check.timeoutMs !== undefined) {
    timeoutMs =
      typeof check.timeoutMs === 'function'
        ? await check.timeoutMs(ctx, workspace)
        : check.timeoutMs;
  }
  const controller = new AbortController();
  // No bound (`null`): the check runs as long as it runs.
  const unavailable = `timed out after ${String(timeoutMs)} ms`;
  try {
    const finding = await withTimeout(check.check(ctx, workspace, controller.signal), timeoutMs, {
      // Before the verifier hears the timeout: the check hears it first, so what it records of a
      // cancelled call is in place when the verifier returns.
      onTimeout: () => {
        controller.abort(new Error(unavailable));
      },
      makeError: () => new CheckTimedOut(unavailable),
    });
    return { finding };
  } catch (error) {
    // The bound passing is the reason itself; nothing failed, so no `err`.
    if (error instanceof CheckTimedOut) return { unavailable: error.message };
    if (error instanceof CompletionCheckBlockedError) throw error;
    // The message is the caller's reason; the error itself (its stack and cause) goes on the log.
    return { unavailable: errorMessage(error), err: error };
  }
}

// The verifier's own timeout, told apart from anything the check throws (a check's own
// `TimeoutError` included).
class CheckTimedOut extends Error {
  override readonly name = 'CheckTimedOut';
}
