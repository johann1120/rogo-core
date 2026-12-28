// The gate in front of a subscription harness's headless runner
// (_plans/subscription-fallback/design.md, D5–D8). Registered with
// `registerHeadlessRunner(<harness>, …)` in place of the harness's own runner,
// so every caller of `getHeadlessRunner` passes through it: the agents, the
// feature headless runs and the artifact route.
//
// A run's links are its main — the params themselves — then the agent's
// fallbacks (`RunParams.subscription.links`, each already resolved to its own
// profile's model, caps and effort by the agent). Before a run, each link is
// checked (`chooseLinks`, D5 rules 1–5: disabled, no login, cooling down, at
// its threshold, the producer's family, a look-only run it cannot hold and has
// no copy of the worktree for), and
// the first usable one with a free slot runs (rule 6; a busy link is passed
// over, and the gate waits only when every usable one is busy). A snapshot
// older than ten minutes is read again under the run's own lease.
//
// A look-only run on a link whose harness cannot hold one (`readOnly:
// 'checked'`, Codex) works in its own copy of the worktree when the executor
// handed one in (codex-look-only-steps.md): each such link opens its own copy
// before it launches — a copy that cannot be opened fails the step, no
// failover — and, however the run ends, what changed there is read and the copy
// removed before anything else: the attempt filed, the lease released, the next
// link started. A write is logged and carried on the run record
// (`lookOnlyWrite`); a copy that cannot be read fails the step, closed.
//
// When a run fails with a class another plan could answer (D6) — used up,
// rate-limited, down, failing, silent, its login refused — before any submit
// was accepted, the subscription cools down (D7), the attempt is filed, the
// worktree and the draft go back to how the attempt found them (a writing run
// only), and the step starts over on the next usable link, fresh session and
// fresh caps. With less than `MIN_RESTART_MS` of the attempt left it parks
// instead, naming the next link. A bad request, a cap, a cancel, a refused
// submit or an unclassed error is not a failover: the step fails as it would.
//
// What the harness's runner returns or throws comes back as it was, with only
// the run record (`RunResult.subscription`) added for an agent with a chain or
// a run in a copy: any other run is untouched (`subscription-gate.spec.ts`,
// pass-through).
// `registerHeadlessRunnerOverride` (tests, replay) bypasses it — a replay
// touches no account. A fallback link runs on its harness's own runner, never
// through another gate, so a run holds one lease at a time.

import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Logger } from 'pino';
import {
  type HarnessId,
  harnessCapabilities,
} from '../../../../agent-execution/core/domain/execution-profile.js';
import {
  KEEPS_NO_TRANSCRIPT,
  type TranscriptRead,
} from '../../../../agent-execution/core/domain/session-transcript.js';
import {
  HeadlessRunError,
  type IHeadlessAgentRunner,
  type RunParams,
  type RunResult,
  runFailureOf,
  type SubscriptionRunRecord,
  type TranscriptRun,
} from '../../../../agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { ActivityCancelledError } from '../../../../change-requests/core/domain/cancellation.js';
import { submitEvidenceOf } from '../../../../change-requests/core/domain/submit-evidence.js';
import { getActivityHeartbeat } from '../../../../change-requests/core/ports/ActivityHeartbeat.port.js';
import { currentRunIds, type RunIds, withRunContext } from '../../../../run-context.js';
import { DomainError } from '../../../../shared/core/domain/errors.js';
import { isInsideRoot } from '../../../../shared/core/domain/fs-paths.js';
import { historyEvent } from '../../../../shared/core/domain/question-history.js';
import { SUBSCRIPTION_FAILOVER_CLASSES } from '../../../core/domain/providers/errors.js';
import {
  type ChainLink,
  chooseLinks,
  type LinkSubscription,
} from '../../../core/domain/subscriptions/choose-link.js';
import { cooldownFor, overageCooldown } from '../../../core/domain/subscriptions/cooldown.js';
import {
  LookOnlyCopyError,
  type SkippedLink,
  SubscriptionFailoverTooLateError,
  SubscriptionsUnavailableError,
} from '../../../core/domain/subscriptions/errors.js';
import {
  changedAnything,
  LOOK_ONLY_INSTRUCTION,
  type LookOnlyChanges,
  type LookOnlyCopy,
  type LookOnlyCopyAccess,
} from '../../../core/domain/subscriptions/look-only-copy.js';
import {
  type Cooldown,
  MIN_RESTART_MS,
  SLOT_WAIT_MS,
  type SubscriptionLease,
  type UsageSnapshot,
} from '../../../core/domain/subscriptions/subscription.js';
import { hasSubscriptionLogin } from '../../../core/ports/SubscriptionLogin.port.js';
import { observeSubscriptionFailover } from '../../../core/ports/SubscriptionMetrics.port.js';
import type { ISubscriptionStore } from '../../../core/ports/SubscriptionStore.port.js';
import {
  getSubscriptionUsageProbe,
  USAGE_STALE_MS,
} from '../../../core/ports/SubscriptionUsageProbe.port.js';
import { acquireFirstSlot, holdSlot, type SlotClock } from './slots.js';

export interface SubscriptionGateConfig {
  readonly harness: HarnessId;
  // The harness's own runner (or its recording wrapper).
  readonly runner: IHeadlessAgentRunner;
  // The other subscription harnesses' own runners, for a fallback link —
  // never their gates. Resolved per run, so wiring order does not matter.
  readonly runners?: () => ReadonlyMap<HarnessId, IHeadlessAgentRunner>;
  readonly store: () => ISubscriptionStore;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
  readonly slotWaitMs?: number;
  readonly clock?: SlotClock;
  // Beats while a run waits for a slot; the activity's heartbeat by default.
  readonly beat?: () => void;
  readonly now?: () => Date;
}

// A link with what it runs.
interface RunLink extends ChainLink {
  readonly params: RunParams;
}

type FailedOver = NonNullable<SubscriptionRunRecord['failedOverFrom']>;

// What one link's run returned, and what it changed in its copy of the
// worktree — null when it ran in place.
interface LinkRun {
  readonly result: RunResult;
  readonly inCopy: LookOnlyChanges | null;
}

type Outcome = { ok: true; result: RunResult } | { ok: false; error: unknown };

// What can change the worktree. A run permitted none of these is read-only.
const WRITING_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash'];

export class SubscriptionGate implements IHeadlessAgentRunner {
  constructor(private readonly config: SubscriptionGateConfig) {}

  // The gate in the run's frame (run-logging 3.7): its link, lease and cooldown lines — and the
  // slot renewals, which re-enter the frame the lease was taken in — name the run's change
  // request, record and step, from its identity or decision context when no step frame is open.
  run(params: RunParams): Promise<RunResult> {
    return withRunContext(gateFrameOf(params), () => this.runInFrame(params));
  }

  private async runInFrame(params: RunParams): Promise<RunResult> {
    const store = this.config.store();
    const links = this.linksOf(params);
    const chained = links.length > 1 || (params.subscription?.unresolved?.length ?? 0) > 0;
    const skipped = new Map<number, SkippedLink>(
      (params.subscription?.unresolved ?? []).map((skip, i) => [100 + i, skip]),
    );
    let failedOverFrom: FailedOver | undefined;
    let remaining = links;
    // The link the resume anchor ran on, when this drive resumes one: first in `links`.
    const anchored = links.find((l) => l.params.resume !== undefined);
    for (;;) {
      const asked = Date.now();
      const { link, lease } = await this.takeSlot(store, remaining, params, skipped).catch(
        (error: unknown) => {
          if (params.subscription?.leaseKind === 'question')
            historyEvent({
              stage: 'session',
              operation: 'lease',
              result: params.signal?.aborted ? 'cancelled' : 'failed',
              waitMs: Date.now() - asked,
              cause: error instanceof SubscriptionsUnavailableError ? error.why : 'lease_failed',
            });
          throw error;
        },
      );
      this.config.logger.info(
        {
          harness: link.harness,
          model: link.model,
          linkIndex: link.index,
          leaseKind: lease.kind,
          holder: lease.holder,
          leaseId: lease.id,
          waitedMs: Date.now() - asked,
          skipped: [...skipped.values()].map(
            (skip) => `${skip.harness}/${skip.model}:${skip.reason}`,
          ),
        },
        'subscription.lease.acquired',
      );
      const release = holdSlot(store, lease, this.config.logger);
      const started = Date.now();
      try {
        if (failedOverFrom === undefined) await this.startedFresh(anchored, link, params);
        const stale = await this.refreshStaleUsage(store, link);
        if (stale !== null) {
          skipped.set(link.index, stale);
          remaining = after(remaining, link);
          continue;
        }
        await this.noteLinkChosen(link, params);
        const { result, inCopy } = await this.runLink(link, params);
        await this.afterRun(store, link, result.planUsage);
        if (!chained && failedOverFrom === undefined && inCopy === null) return result;
        return { ...result, subscription: recordOf(link, skipped, failedOverFrom, inCopy) };
      } catch (error) {
        await this.afterFailure(store, link, error);
        const next = after(remaining, link).at(0);
        if (next === undefined || !this.failsOver(error, link.params)) throw error;
        this.assertTimeToRestart(error, next, params);
        failedOverFrom = await this.fileAttempt(link, next, error, started, params, skipped);
        remaining = after(remaining, link);
      } finally {
        await release();
      }
    }
  }

  private async startedFresh(
    anchored: RunLink | undefined,
    link: RunLink,
    params: RunParams,
  ): Promise<void> {
    if (params.resume === undefined || link.params.resume !== undefined) return;
    if (anchored !== undefined) {
      // The anchor's link cannot run now (cooling, busy, skipped): the first usable one runs
      // fresh rather than waiting for it (01-session-resume, decided).
      this.config.logger.info(
        {
          reason: 'link_unavailable',
          anchored: `${anchored.harness}/${anchored.model}`,
          running: `${link.harness}/${link.model}`,
        },
        'session.resume_skipped',
      );
    }
    if (!isReadOnly(params)) await params.subscription?.restoreWorkspace?.();
  }

  // The transcript of the harness that wrote it: the main's, or a fallback's own runner's.
  transcriptFiles(run: { sessionId: string; cwd: string; harness?: HarnessId }): Promise<string[]> {
    const runner = this.runnerFor(run.harness ?? this.config.harness);
    return runner.transcriptFiles?.(run) ?? Promise.resolve([]);
  }

  // The transcript as entries, read by the harness that wrote it; null when its file is not
  // there, `KEEPS_NO_TRANSCRIPT` when that harness keeps none Rogo reads.
  readTranscript(run: TranscriptRun): Promise<TranscriptRead> {
    const runner = this.runnerFor(run.harness ?? this.config.harness);
    return runner.readTranscript?.(run) ?? Promise.resolve(KEEPS_NO_TRANSCRIPT);
  }

  private now(): Date {
    return this.config.now?.() ?? new Date();
  }

  // One link's run: in place, or — a `checked` link on a look-only run that
  // carries a copy — in its own copy of the worktree, opened here and read and
  // removed before this returns or throws.
  private async runLink(link: RunLink, params: RunParams): Promise<LinkRun> {
    const runner = this.runnerFor(link.harness);
    const access = params.subscription?.lookOnlyCopy;
    if (access === undefined || link.readOnly !== 'checked' || !isReadOnly(params)) {
      return { result: await runner.run(link.params), inCopy: null };
    }
    let copy: LookOnlyCopy;
    try {
      copy = await access.open();
    } catch (error) {
      throw new LookOnlyCopyError('open', error);
    }
    let outcome: Outcome;
    try {
      // A look-only copy is a resumed session's home only when it is kept at one path
      // (01-session-resume, Decision 5).
      const inCopy = inCopyParams(
        access.kept === true ? link.params : withoutResume(link.params),
        copy,
      );
      outcome = { ok: true, result: await runner.run(inCopy) };
    } catch (error) {
      outcome = { ok: false, error };
    }
    const changes = await this.closeCopy(access, copy, link, outcome);
    if (!outcome.ok) throw outcome.error;
    return { result: outcome.result, inCopy: changes };
  }

  // What the run changed in its copy, read and logged, and the copy removed.
  // A copy that cannot be read fails the step (closed), with the run's own
  // error as the cause when it threw — and with what it did as the partial
  // when it did not. A copy that cannot be removed is logged: the CR's
  // worktree cleanup sweeps it.
  private async closeCopy(
    access: LookOnlyCopyAccess,
    copy: LookOnlyCopy,
    link: RunLink,
    outcome: Outcome,
  ): Promise<LookOnlyChanges> {
    let changes: LookOnlyChanges;
    try {
      changes = await access.changes(copy);
    } catch (error) {
      await this.removeCopy(access, copy, link);
      throw new LookOnlyCopyError(
        'read',
        error,
        outcome.ok ? new HeadlessRunError(error, outcome.result) : outcome.error,
      );
    }
    await this.removeCopy(access, copy, link);
    this.config.logger.info(
      { harness: link.harness, path: copy.path, changed: changes.paths.length },
      'subscription.look_only_copy',
    );
    if (changedAnything(changes)) {
      this.config.logger.warn(
        {
          harness: link.harness,
          model: link.model,
          paths: changes.paths,
          indexMoved: changes.indexMoved,
          headMoved: changes.headMoved,
        },
        'subscription.look_only_write',
      );
    }
    return changes;
  }

  private async removeCopy(
    access: LookOnlyCopyAccess,
    copy: LookOnlyCopy,
    link: RunLink,
  ): Promise<void> {
    await access.remove(copy).catch((error: unknown) => {
      this.config.logger.warn(
        { harness: link.harness, path: copy.path, err: error },
        'subscription.look_only_copy_unremoved',
      );
    });
  }

  private runnerFor(harness: HarnessId): IHeadlessAgentRunner {
    if (harness === this.config.harness) return this.config.runner;
    const runner = this.config.runners?.().get(harness);
    if (runner === undefined) {
      throw new Error(`No subscription runner for harness '${harness}' to fail over to.`);
    }
    return runner;
  }

  // The link the run now holds a lease on, told to the agent before it runs, so its session row
  // names the subscription this link's spend counts against (tokens-and-cost-everywhere 6.1) —
  // stamped at the first lease and again on each failover. Never stops the run: a stamp that
  // fails is logged, and the session counts as unattributed.
  private async noteLinkChosen(link: RunLink, params: RunParams): Promise<void> {
    const chosen = params.subscription?.onLinkChosen;
    if (chosen === undefined) return;
    try {
      await chosen({
        index: link.index,
        harness: link.harness,
        model: link.model,
        authMode: link.params.authMode,
      });
    } catch (error) {
      this.config.logger.warn(
        { harness: link.harness, model: link.model, linkIndex: link.index, err: error },
        'subscription.link_stamp_failed',
      );
    }
  }

  // The failed attempt, handed to the agent to file as its own session; the
  // worktree and the draft put back (a writing run only); the move logged.
  private async fileAttempt(
    link: RunLink,
    next: RunLink,
    error: unknown,
    started: number,
    params: RunParams,
    skipped: ReadonlyMap<number, SkippedLink>,
  ): Promise<FailedOver> {
    const failure = runFailureOf(error);
    await params.subscription?.onAttemptEnded?.({
      link: link.index,
      harness: link.harness,
      model: link.model,
      error,
      errorClass: failure.errorClass,
      partial: failure.partial,
      durationMs: Date.now() - started,
      ...(skipped.size > 0 && { skipped: [...skipped.values()] }),
    });
    if (params.subscription?.acceptedSubmission?.() === true) throw error;
    if (!isReadOnly(params)) await params.subscription?.restoreWorkspace?.();
    observeSubscriptionFailover({
      from: link.harness,
      to: next.harness,
      reason: failure.errorClass,
    });
    this.config.logger.warn(
      {
        from: `${link.harness}/${link.model}`,
        to: `${next.harness}/${next.model}`,
        errorClass: failure.errorClass,
        err: error,
      },
      'subscription.failover',
    );
    return {
      link: link.index,
      harness: link.harness,
      model: link.model,
      errorClass: failure.errorClass,
    };
  }

  // The main, then the agent's resolved fallbacks: each with the params it
  // runs on — its own model, caps and effort, the turn nudge scaled to its
  // cap, and no model-entry chain (a subscription harness has none).
  private linksOf(params: RunParams): RunLink[] {
    const own = harnessCapabilities(this.config.harness);
    const main: RunLink = {
      index: 0,
      harness: this.config.harness,
      model: params.model,
      family: own.family,
      readOnly: own.readOnly,
      params,
    };
    const fallbacks = (params.subscription?.links ?? []).map((link): RunLink => {
      const caps = harnessCapabilities(link.harness);
      const scaled =
        link.softMaxTurns ??
        (params.softMaxTurns === undefined || params.maxTurns === undefined
          ? undefined
          : Math.floor((link.maxTurns * params.softMaxTurns) / params.maxTurns));
      const base: RunParams = {
        ...params,
        model: link.model,
        maxTurns: link.maxTurns,
        ...(link.maxTurnsSetting !== undefined && { maxTurnsSetting: link.maxTurnsSetting }),
      };
      delete base.effort;
      delete base.maxBudgetUsd;
      delete base.taskBudgetTokens;
      delete base.softMaxTurns;
      delete base.fallbackEntryIds;
      delete base.contextWindow;
      return {
        index: link.index,
        harness: link.harness,
        model: link.model,
        family: link.family ?? caps.family,
        readOnly: caps.readOnly,
        params: {
          ...base,
          ...(link.effort !== undefined && { effort: link.effort }),
          ...(link.maxBudgetUsd !== undefined && { maxBudgetUsd: link.maxBudgetUsd }),
          ...(link.taskBudgetTokens !== undefined && { taskBudgetTokens: link.taskBudgetTokens }),
          ...(scaled !== undefined && { softMaxTurns: scaled }),
          ...(link.contextWindow !== undefined && { contextWindow: link.contextWindow }),
          ...(link.prompt !== undefined && { prompt: link.prompt, freshPrompt: link.prompt }),
        },
      };
    });
    return resumeOrdered([main, ...fallbacks], params, this.config.logger);
  }

  // D5: the usable links, in order, and the first with a free slot. A link
  // that may not run is named in `skipped`; with none usable the step fails at
  // once, and with every usable one busy for the whole wait it fails then.
  private async takeSlot(
    store: ISubscriptionStore,
    candidates: readonly RunLink[],
    params: RunParams,
    skipped: Map<number, SkippedLink>,
  ): Promise<{ link: RunLink; lease: SubscriptionLease }> {
    const asked = Date.now();
    const question = params.subscription?.leaseKind === 'question';
    if (question)
      historyEvent({
        stage: 'session',
        operation: 'lease',
        result: 'started',
        limitMs: params.subscription?.slotWaitMs,
      });
    const usable = await this.usableOf(store, candidates, params, skipped);
    const taken = await acquireFirstSlot({
      store,
      candidates: usable,
      kind: params.subscription?.leaseKind ?? 'headless',
      holder: params.subscription?.holder ?? params.correlationId ?? randomUUID(),
      waitMs: params.subscription?.slotWaitMs ?? this.config.slotWaitMs ?? SLOT_WAIT_MS,
      ...(params.signal !== undefined && { signal: params.signal }),
      onWait: this.config.beat ?? beatActivity,
      ...(this.config.clock !== undefined && { clock: this.config.clock }),
    });
    // The usable links before the one that ran were busy.
    for (const link of usable) {
      if (taken?.candidate.index === link.index) break;
      skipped.set(link.index, {
        harness: link.harness,
        model: link.model,
        reason: 'busy',
        detail: 'busy: no free slot',
      });
    }
    if (taken === null) {
      this.config.logger.warn({ links: usable.map((l) => l.harness) }, 'subscription.all_busy');
      throw new SubscriptionsUnavailableError('all_busy', [...skipped.values()]);
    }
    if (question)
      historyEvent({
        stage: 'session',
        operation: 'lease',
        result: 'ok',
        operationId: taken.lease.id,
        waitMs: Date.now() - asked,
        model: taken.candidate.model,
        harness: taken.candidate.harness,
        fallback: taken.candidate.index > 0,
      });
    return { link: taken.candidate, lease: taken.lease };
  }

  private async usableOf(
    store: ISubscriptionStore,
    candidates: readonly RunLink[],
    params: RunParams,
    skipped: Map<number, SkippedLink>,
  ): Promise<RunLink[]> {
    const states = new Map<HarnessId, LinkSubscription>();
    for (const harness of new Set(candidates.map((l) => l.harness))) {
      states.set(harness, await stateOf(store, harness));
    }
    const choice = chooseLinks({
      links: candidates,
      stateOf: (harness) => states.get(harness) ?? { subscription: null, loggedIn: false },
      now: this.now(),
      readOnly: isReadOnly(params) && !isDataOnly(params),
      lookOnlyCopy: params.subscription?.lookOnlyCopy !== undefined,
    });
    for (const skip of choice.skipped) {
      const link = candidates.find((l) => l.harness === skip.harness && l.model === skip.model);
      if (link !== undefined) skipped.set(link.index, skip);
      this.config.logger.warn({ ...skip }, 'subscription.skip');
    }
    const usable = candidates.filter((l) => choice.usable.some((u) => u.index === l.index));
    if (usable.length === 0) {
      throw new SubscriptionsUnavailableError('none_usable', [...skipped.values()]);
    }
    return usable;
  }

  // A snapshot older than `USAGE_STALE_MS` is read again before the run, under
  // the run's own lease — a probe may refresh the login, which must not race a
  // run (review #14). Returns the skip when what it says puts the link at or
  // below its threshold; a probe that fails keeps the snapshot there was.
  private async refreshStaleUsage(
    store: ISubscriptionStore,
    link: RunLink,
  ): Promise<SkippedLink | null> {
    const probe = getSubscriptionUsageProbe(link.harness);
    if (probe === null) return null;
    const current = await store.get(link.harness);
    const observed = current?.usage?.observedAt;
    if (observed !== undefined && this.now().getTime() - observed.getTime() < USAGE_STALE_MS) {
      return null;
    }
    try {
      await this.recordUsage(store, link.harness, await probe.read());
    } catch (error) {
      this.config.logger.warn(
        { harness: link.harness, err: error },
        'subscription.usage_probe_failed',
      );
      return null;
    }
    const state = await stateOf(store, link.harness);
    const skip = chooseLinks({ links: [link], stateOf: () => state, now: this.now() }).skipped[0];
    if (skip === undefined) return null;
    this.config.logger.warn({ ...skip }, 'subscription.skip');
    return skip;
  }

  // Whether a failed run moves on to the next link (D6): a class another plan
  // could answer, the run not cancelled, and nothing delivered — a run whose
  // submit was accepted has its deliverable, and starting over would redo it.
  private failsOver(error: unknown, params: RunParams): boolean {
    if (params.subscription?.acceptedSubmission?.() === true) return false;
    if (error instanceof ActivityCancelledError || error instanceof DomainError) return false;
    // The next link would meet the same worktree.
    if (error instanceof LookOnlyCopyError) return false;
    if (params.signal?.aborted === true) return false;
    const failure = runFailureOf(error);
    if (!SUBSCRIPTION_FAILOVER_CLASSES.has(failure.errorClass)) return false;
    // Counted by `isSubmitCall`, which reads Codex's `mcp.<server>.<tool>` too
    // since design-review-convergence 1.4: a Codex run with an accepted submit
    // no longer fails over.
    const submits = submitEvidenceOf(failure.partial?.turns ?? [], params.submitTool ?? null);
    return submits.attempts - submits.rejected === 0;
  }

  // A restart needs the time a run needs: with less than `MIN_RESTART_MS` of
  // the attempt left the step parks, naming the next link (D6).
  private assertTimeToRestart(error: unknown, next: RunLink, params: RunParams): void {
    const deadline = params.subscription?.deadlineAt;
    if (deadline === undefined) return;
    const left = deadline - this.now().getTime();
    if (left >= MIN_RESTART_MS) return;
    throw new SubscriptionFailoverTooLateError(
      error,
      { harness: next.harness, model: next.model },
      left / 60_000,
    );
  }

  private async afterRun(
    store: ISubscriptionStore,
    link: RunLink,
    usage: UsageSnapshot | undefined,
  ): Promise<void> {
    if (usage === undefined) return;
    await this.recordUsage(store, link.harness, usage);
    const overage = overageCooldown(usage, this.now());
    if (overage !== null) await this.coolDown(store, link, overage, 'overage');
  }

  private async afterFailure(
    store: ISubscriptionStore,
    link: RunLink,
    error: unknown,
  ): Promise<void> {
    const failure = runFailureOf(error);
    if (failure.partial?.planUsage !== undefined) {
      await this.recordUsage(store, link.harness, failure.partial.planUsage);
    }
    if (!SUBSCRIPTION_FAILOVER_CLASSES.has(failure.errorClass)) return;
    const cooldown = cooldownFor(failure, this.now());
    if (cooldown !== null) await this.coolDown(store, link, cooldown, failure.errorClass);
  }

  private async recordUsage(
    store: ISubscriptionStore,
    harness: HarnessId,
    usage: UsageSnapshot,
  ): Promise<void> {
    await store.recordUsage(harness, usage).catch((error: unknown) => {
      this.config.logger.warn({ harness, err: error }, 'subscription.usage_unrecorded');
    });
  }

  private async coolDown(
    store: ISubscriptionStore,
    link: RunLink,
    cooldown: Cooldown,
    cause: string,
  ): Promise<void> {
    this.config.logger.warn(
      {
        harness: link.harness,
        model: link.model,
        reason: cooldown.reason,
        until: cooldown.until.toISOString(),
        cooldownModel: cooldown.model,
        cause,
      },
      'subscription.cooldown',
    );
    await store
      .setCooldown(link.harness, {
        until: cooldown.until,
        reason: cooldown.reason,
        model: cooldown.model,
      })
      .catch((error: unknown) => {
        this.config.logger.warn(
          { harness: link.harness, err: error },
          'subscription.cooldown_unrecorded',
        );
      });
  }
}

async function stateOf(store: ISubscriptionStore, harness: HarnessId): Promise<LinkSubscription> {
  return {
    subscription: await store.get(harness),
    loggedIn: await hasSubscriptionLogin(harness),
  };
}

// A run that may change nothing: none of the writing tools is on its surface
// (the contract's `READ_ONLY_DISALLOWED_TOOLS`, Q11).
function isReadOnly(params: RunParams): boolean {
  return !WRITING_TOOLS.some(
    (tool) =>
      (params.tools === undefined || params.tools.includes(tool)) &&
      !(params.disallowedTools ?? []).includes(tool),
  );
}

// No built-in tools, and either no hosted tools or only trusted in-memory data tools. Neither
// needs the harness to read a filesystem: Codex can run with its shell off in read-only mode.
// Unmarked hosted servers still require the normal checked-copy protection.
function isDataOnly(params: RunParams): boolean {
  return (
    params.tools?.length === 0 &&
    (params.sessionTools === undefined || params.sessionTools.dataOnly === true)
  );
}

// A look-only run in its copy of the worktree: there, told so, and with the
// access its harness reads with (`lookOnly`). A directory it may read inside
// the worktree (the CR's docs folder) is read inside the copy.
function inCopyParams(params: RunParams, copy: LookOnlyCopy): RunParams {
  const told = params.systemPromptAppend;
  // A directory inside the run's cwd (the cwd itself included) moves into the copy with it.
  const inside = (dir: string): string =>
    isInsideRoot(params.cwd, dir, { rootCounts: true })
      ? path.join(copy.path, path.relative(params.cwd, dir))
      : dir;
  return {
    ...params,
    cwd: copy.path,
    lookOnly: 'checked',
    ...(params.additionalDirectories !== undefined && {
      additionalDirectories: params.additionalDirectories.map((dir) => inside(dir)),
    }),
    systemPromptAppend:
      told === undefined || told === ''
        ? LOOK_ONLY_INSTRUCTION
        : `${told}\n\n${LOOK_ONLY_INSTRUCTION}`,
  };
}

// The links after `link` in the order they are tried.
function after(links: readonly RunLink[], link: RunLink): RunLink[] {
  const at = links.findIndex((l) => l.index === link.index);
  return links.slice(at + 1);
}

// A link's params with nothing of a resume: a fallback, or a look-only copy, starts fresh.
function withoutResume(params: RunParams): RunParams {
  if (
    params.resume === undefined &&
    params.forkSession === undefined &&
    params.sessionId === undefined
  ) {
    return params;
  }
  const fresh: RunParams = { ...params };
  if (fresh.resume !== undefined && fresh.freshPrompt !== undefined) {
    fresh.prompt = fresh.freshPrompt;
  }
  delete fresh.resume;
  delete fresh.forkSession;
  delete fresh.sessionId;
  delete fresh.freshPrompt;
  return fresh;
}

// A resumed drive's links (01-session-resume, Decision 5): `resume`, `forkSession` and
// `sessionId` stay on the anchor's link only (its harness and REQUESTED model, the main when the
// run names none) and are deleted from every other, so a pre-chosen id or a fork's new id never
// reaches a fallback; the anchor's link goes first, so a recovered main does not start fresh
// ahead of an anchored fallback. Each link tells `onSessionStarted` the link it is. A resume whose
// anchor names no link of this agent runs fresh (`link_unavailable`).
function resumeOrdered(
  links: readonly RunLink[],
  params: RunParams,
  logger: Pick<Logger, 'info'>,
): RunLink[] {
  const wanted = params.resumeLink;
  const anchorIndex = anchorIndexOf(links, params);
  if (params.resume !== undefined && anchorIndex === -1) {
    logger.info(
      {
        reason: 'link_unavailable',
        anchored: `${wanted?.harness ?? '?'}/${wanted?.model ?? '?'}`,
      },
      'session.resume_skipped',
    );
  }
  const told = params.onSessionStarted;
  const shaped = links.map((link, at): RunLink => {
    const own = at === anchorIndex ? link.params : withoutResume(link.params);
    const linkParams: RunParams =
      told === undefined
        ? own
        : {
            ...own,
            onSessionStarted: (started) =>
              told({
                ...started,
                link: { ...started.link, harness: link.harness, model: link.model },
              }),
          };
    return { ...link, params: linkParams };
  });
  if (anchorIndex <= 0) return shaped;
  const anchor = shaped.at(anchorIndex);
  if (anchor === undefined) return shaped;
  return [anchor, ...shaped.filter((_, at) => at !== anchorIndex)];
}

// Where the anchor's link is among the links: none without a resume, the main when the resume
// names no link, -1 when it names one the agent does not have.
function anchorIndexOf(links: readonly RunLink[], params: RunParams): number {
  if (params.resume === undefined) return -1;
  const wanted = params.resumeLink;
  if (wanted === undefined) return 0;
  return links.findIndex((l) => l.harness === wanted.harness && l.model === wanted.model);
}

function recordOf(
  link: RunLink,
  skipped: ReadonlyMap<number, SkippedLink>,
  failedOverFrom: FailedOver | undefined,
  inCopy: LookOnlyChanges | null,
): SubscriptionRunRecord {
  return {
    link: link.index,
    harness: link.harness,
    model: link.model,
    ...(link.params.effort !== undefined && { effort: link.params.effort }),
    family: link.family,
    skipped: [...skipped.values()],
    ...(failedOverFrom !== undefined && { failedOverFrom }),
    ...(inCopy !== null && changedAnything(inCopy) && { lookOnlyWrite: inCopy }),
  };
}

// The run's frame for the gate: who the run is — its identity (a judge's, run-logging 2.10), else
// its decision context — and its own correlation only when no frame is open. An id neither names
// is left out, so an outer frame's stands.
function gateFrameOf(params: RunParams): RunIds {
  const context = params.decisionContext;
  const identity = params.identity;
  const changeRequestId = identity?.changeRequestId ?? context?.changeRequestId ?? undefined;
  const activityRecordId = identity?.activityRecordId ?? context?.activityRecordId ?? undefined;
  return {
    ...(currentRunIds().correlationId === undefined &&
      params.correlationId !== undefined && { correlationId: params.correlationId }),
    ...(changeRequestId !== undefined && { changeRequestId }),
    ...(activityRecordId !== undefined && { activityRecordId }),
    ...(identity?.stepActivityType !== undefined && {
      stepActivityType: identity.stepActivityType,
    }),
    ...(identity?.stepAttempt !== undefined && { stepAttempt: identity.stepAttempt }),
  };
}

function beatActivity(): void {
  getActivityHeartbeat().beat({ kind: 'subscription_wait' });
}
