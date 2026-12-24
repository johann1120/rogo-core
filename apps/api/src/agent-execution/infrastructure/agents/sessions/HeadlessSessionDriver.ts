// The headless session driver (_plans/mvp-rework/01-session-resume.md, Decisions 1-5): a headless
// step's run, driven as a SESSION that lasts across attempts. It wraps the agent's runner; each
// `run()` through it is one DRIVE of the seat's session:
//
//   1. take the seat's session lease (`stepSessionKey(seat)`), waiting the full background bound;
//      a takeover of an EXPIRED lease first checks the anchored transcript has stopped moving
//   2. read the anchor and decide (`decideResume`): resume its provider id when the last drive
//      ended resumable and the tuple matches one of the agent's links, else start fresh, logged
//      `session.resume_skipped {reason}`. An expired takeover of a harness that `forks` resumes
//      as a fork. A resumed drive opens with a continuation prompt; every drive has full limits
//   3. run the agent's runner under the lease: its leash, a `signal` that also fires when the
//      lease is lost, the anchor written (fenced) before the first prompt, and the submit tool's
//      handler checking the lease first — a late driver cannot deliver
//   4. write how the drive ended (Decision 3's table), fenced, and release the lease once the
//      harness child has exited
//
// Writes go through the anchor store's lease-guarded upsert; a fenced write before the model is
// asked fails the drive closed, one on the way out is logged (`session.write_fenced`).
//
// A write the store THREW on is tried again, with backoff, while the lease is still ours
// (_plans/cr-diagnosis-finds-the-cause.md 1b.2); a write the fence refused is never retried — that
// is the takeover the fence exists for. The `budget_continuation` end that still cannot be written
// is a `SessionAnchorWriteError` carrying the store's error (1.2): a run with no accepted submit
// parks interrupted on it; a run whose submit was accepted delivers anyway (1b.3) — its end is
// written as an ordinary `interrupted`, the failure is logged and noted for the step's record, and
// the next drive of the seat never resumes from an end that was never written.

import { setTimeout as sleepFor } from 'node:timers/promises';

import type { Logger } from 'pino';

import {
  ActivityCancelledError,
  LeaseLostInterruptedError,
  WorkerInterruptedError,
} from '../../../../change-requests/core/domain/cancellation.js';
import { interruptionMessage } from '../../../../change-requests/core/domain/interruption.js';
import { isSubmitCall } from '../../../../change-requests/core/domain/submit-evidence.js';
import { withRunContext } from '../../../../run-context.js';
import type { RunContinuation, TokenUsage } from '../../../core/domain/agent.js';
import { messageChainOf } from '../../../core/domain/error-detail.js';
import { type HarnessId, harnessCapabilities } from '../../../core/domain/execution-profile.js';
import {
  continuationPrompt,
  decideResume,
  nextRoundPrompt,
  type ResumeSkipReason,
  type RoundSessions,
  resumableAfter,
  type SessionBaseline,
  type SessionEndReason,
  type SessionSeat,
  seatSessionKey,
} from '../../../core/domain/session-anchor.js';
import {
  SESSION_LEASE_TIMINGS,
  type SessionLeaseTimings,
} from '../../../core/domain/session-lease.js';
import {
  freshOf,
  type IHeadlessAgentRunner,
  ResumeRefusedError,
  type RunParams,
  type RunResult,
  type RunSessionStarted,
  type SessionToolServer,
} from '../../../core/ports/HeadlessAgentRunner.port.js';
import type {
  AnchorWrite,
  HostedSessionRow,
  IHostedSessionStore,
} from '../../../core/ports/HostedSessionStore.port.js';
import { withRunPartial } from '../../../core/ports/run-partial.js';
import type { ISessionAnchors } from '../../../core/ports/SessionAnchors.port.js';
import {
  type ISessionLeaseStore,
  SessionAnchorWriteError,
  SessionLeaseLostError,
} from '../../../core/ports/SessionLease.port.js';
import {
  getSessionTracker,
  type ISessionTracker,
} from '../../../core/ports/SessionTracker.port.js';
import { noteSessionSaveFailure } from '../../../core/ports/session-save-failures.js';
import {
  leaseHolderFor,
  type ProcessLeaseIdentity,
  processLeaseIdentity,
} from './lease-identity.js';
import { acquireSessionLease, type SessionLeaseHolder } from './SessionLeaseHolder.js';
import {
  emitSessionInterrupted,
  emitSessionResumed,
  type SessionInterruptCause,
  stepSubject,
} from './session-audit.js';
import { transcriptSettled } from './transcript-settle.js';

type DriverLogger = Pick<Logger, 'info' | 'warn' | 'debug'>;

export interface HeadlessSessionDriverDeps {
  readonly anchors: () => IHostedSessionStore;
  readonly leases: () => ISessionLeaseStore;
  readonly logger: DriverLogger;
  readonly timings?: SessionLeaseTimings;
  readonly identity?: ProcessLeaseIdentity;
  // Where a drive that died hard gets its spend filed (Decision 4); absent: the registered
  // session tracker. A tracker without `fileInterruptedSpend` files nothing.
  readonly sessions?: () => ISessionTracker;
  // The waits before each retry of an anchor write the store threw on (1b.2); absent: 250 ms, 1 s,
  // 3 s. Its length is the number of retries.
  readonly anchorWriteRetryDelaysMs?: readonly number[];
  // How a retry waits; absent: a timer. Specs pass one that does not sleep.
  readonly sleep?: (ms: number) => Promise<void>;
}

const ANCHOR_WRITE_RETRY_DELAYS_MS: readonly number[] = [250, 1000, 3000];

// What a drive needs to know about the run it drives.
export interface HeadlessDrive {
  readonly seat: SessionSeat;
  readonly agentId: string;
  // The agent's own harness — its main link.
  readonly harness: HarnessId;
  readonly activityRecordId: string;
  // A carry-on (04-join-any-session, `continueRun`): a resumed drive opens with `message` instead
  // of the interruption's continuation; a drive 01's rules start fresh gets `freshSection` added
  // to its prompt. Either way `onResumeDecided` is told which.
  readonly continuation?: RunContinuation;
  readonly rounds?: RoundSessions;
}

// The links a run may land on, for the tuple check: its main, then its subscription fallbacks.
function linksOf(drive: HeadlessDrive, params: RunParams): { harness: HarnessId; model: string }[] {
  return [
    { harness: drive.harness, model: params.model },
    ...(params.subscription?.links ?? []).map((link) => ({
      harness: link.harness,
      model: link.model,
    })),
  ];
}

export class HeadlessSessionDriver implements ISessionAnchors {
  // Seats whose last drive delivered but whose end could not be written at all (1b.3): the anchor
  // still says the drive is live, so the next drive here starts fresh rather than resume from it.
  private readonly unsaved = new Set<string>();

  constructor(private readonly deps: HeadlessSessionDriverDeps) {}

  // A Redo starts every seat of the change request over (Decision 3): each anchor is taken under
  // a lease of its own, cleared fenced, and let go. A key still held after the full wait fails
  // closed (`SessionBusyError`); the redo's retry tries again.
  async clearChangeRequest(changeRequestId: string): Promise<number> {
    return await withRunContext({ changeRequestId }, async () => {
      const keys = await this.deps.anchors().keysOfChangeRequest(changeRequestId);
      return await this.clearKeys(changeRequestId, keys);
    });
  }

  async clearSteps(
    changeRequestId: string,
    stepPrefixes: readonly string[],
    beforeClear?: () => Promise<void>,
  ): Promise<number> {
    const keys: string[] = [];
    for (const key of await this.deps.anchors().keysOfChangeRequest(changeRequestId)) {
      const anchor = await this.deps.anchors().get(key);
      if (
        anchor?.seat !== null &&
        anchor?.seat !== undefined &&
        stepPrefixes.some((prefix) => anchor.seat?.stepId.startsWith(`${prefix}--`))
      )
        keys.push(key);
    }
    return await withRunContext({ changeRequestId }, () =>
      this.clearKeys(changeRequestId, keys, beforeClear),
    );
  }

  private async clearKeys(
    changeRequestId: string,
    keys: readonly string[],
    beforeClear?: () => Promise<void>,
  ): Promise<number> {
    for (const key of keys) {
      const lease = await acquireSessionLease(key, {
        store: this.deps.leases(),
        holder: leaseHolderFor('worker', this.deps.identity ?? processLeaseIdentity()),
        logger: this.deps.logger,
        timings: this.timings(),
        waitMs: this.timings().acquireWaitMs,
      });
      try {
        await beforeClear?.();
        await this.writeOrFail(key, lease, {
          providerSessionId: null,
          endReason: 'cancelled',
          status: 'ended',
        });
      } finally {
        await lease.release();
      }
    }
    if (keys.length > 0) {
      this.deps.logger.info({ changeRequestId, cleared: keys.length }, 'session.anchors_cleared');
    }
    return keys.length;
  }

  // The agent's runner, each run of it a drive of the seat's session.
  runner(inner: IHeadlessAgentRunner, drive: HeadlessDrive): IHeadlessAgentRunner {
    return { run: (params) => this.drive(inner, drive, params) };
  }

  // A drive in its seat's frame (run-logging 3.6): its change request, record, step and phase on
  // every session, lease and anchor line — never only the hashed `step:<sha1>` key. Inside the
  // executor's step frame these are the same ids; a drive started elsewhere gets them here.
  async drive(
    inner: IHeadlessAgentRunner,
    drive: HeadlessDrive,
    params: RunParams,
  ): Promise<RunResult> {
    return await withRunContext(
      {
        changeRequestId: drive.seat.changeRequestId,
        activityRecordId: drive.activityRecordId,
        stepActivityType: drive.seat.activityType,
        ...(drive.seat.phaseId !== null && { phaseId: drive.seat.phaseId }),
      },
      () => this.driveInFrame(inner, drive, params),
    );
  }

  private timings(): SessionLeaseTimings {
    return this.deps.timings ?? SESSION_LEASE_TIMINGS;
  }

  private async driveInFrame(
    inner: IHeadlessAgentRunner,
    drive: HeadlessDrive,
    params: RunParams,
  ): Promise<RunResult> {
    const key = seatSessionKey(drive.seat);
    const { logger } = this.deps;
    const lease = await acquireSessionLease(key, {
      store: this.deps.leases(),
      holder: leaseHolderFor('worker', this.deps.identity ?? processLeaseIdentity()),
      logger,
      timings: this.timings(),
      waitMs: this.timings().acquireWaitMs,
      settle: () => this.transcriptStopped(key, inner, params.cwd),
      ...(params.signal !== undefined && { signal: params.signal }),
    });
    let anchor: HostedSessionRow | null;
    try {
      // An anchor that cannot be read fails the drive closed: a guess could split the session.
      anchor = await this.deps.anchors().get(key);
    } catch (error) {
      await lease.release();
      throw error;
    }
    const dead = hardDeathOf(key, drive, anchor, lease);
    // The last drive here delivered but its end was never written (1b.3): nothing to resume from.
    const unwritten = this.unsaved.delete(key);
    let resumed: { params: Partial<RunParams> };
    try {
      resumed = await this.resumeOrNextRound(key, drive, params, anchor, lease, unwritten);
    } catch (error) {
      await lease.release();
      throw error;
    }
    const accepted = { submit: false };
    // The provider's id this drive runs on, once it started one.
    const started: { providerSessionId: string | null; opened: boolean } = {
      providerSessionId: resumed.params.resume ?? null,
      opened: false,
    };
    const signal = combined(params.signal, lease.lost);
    const driven: RunParams = {
      ...withoutResume(params),
      ...resumed.params,
      leash: lease,
      signal,
      ...(params.sessionTools !== undefined && {
        sessionTools: leaseCheckedTools(params.sessionTools, params.submitTool, lease, accepted),
      }),
      onSessionStarted: async (session) => {
        started.opened = true;
        await this.writeOrFail(key, lease, startedWrite(drive, session));
        started.providerSessionId = session.providerSessionId;
        if (dead !== null) await this.fileDeadSpend(key, dead, session);
        await params.onSessionStarted?.(session);
      },
    };
    const at: DriveAt = { key, lease, drive, accepted, started };
    // The run's result once it returned: a later step that throws still carries what it did (1.3).
    let returned: RunResult | null = null;
    try {
      const result = await this.runOrFresh(inner, driven, at, params);
      returned = result;
      const ordinary = endOfResult(result, params.asked?.() === true);
      const endReason =
        ordinary === 'stepped_in' || ordinary === 'asked'
          ? ordinary
          : ((await params.sessionEndReason?.()) ?? ordinary);
      await this.endNoted(at, endReason, result);
      return result;
    } catch (error) {
      throw await this.endAfterError(at, error, returned, params);
    } finally {
      await lease.release();
    }
  }

  private async runOrFresh(
    inner: IHeadlessAgentRunner,
    driven: RunParams,
    at: DriveAt,
    params: RunParams,
  ): Promise<RunResult> {
    try {
      return await inner.run(driven);
    } catch (error) {
      if (
        !(error instanceof ResumeRefusedError) ||
        driven.resume === undefined ||
        at.started.opened ||
        at.accepted.submit
      )
        throw error;
      this.deps.logger.info(
        {
          key: at.key,
          reason: 'resume_refused',
          requested: 'resume',
          seat: at.drive.seat,
          record: at.drive.activityRecordId,
          providerSessionId: driven.resume,
          err: error,
        },
        'session.resume_skipped',
      );
      at.started.providerSessionId = null;
      (params.continuationBrief ?? at.drive.continuation)?.onResumeDecided?.(false);
      return await inner.run(freshOf(driven));
    }
  }

  private async resumeOrNextRound(
    key: string,
    drive: HeadlessDrive,
    params: RunParams,
    anchor: HostedSessionRow | null,
    lease: SessionLeaseHolder,
    unwritten: boolean,
  ): Promise<{ params: Partial<RunParams> }> {
    const continuation = params.continuationBrief ?? drive.continuation;
    const own = anchor?.providerSessionId != null && anchor.endReason !== 'delivered';
    if (
      drive.rounds === undefined ||
      drive.rounds.earlier.length === 0 ||
      continuation !== undefined ||
      unwritten ||
      anchor?.endReason === 'delivered' ||
      (own && resumableAfter(anchor.endReason))
    )
      return this.resumeOf(key, drive, params, anchor, lease, unwritten);
    return await this.nextRoundOf(key, drive, params);
  }

  private async nextRoundOf(
    key: string,
    drive: HeadlessDrive,
    params: RunParams,
  ): Promise<{ params: Partial<RunParams> }> {
    const source = await this.lastDelivered(drive);
    const skipped = (reason: ResumeSkipReason): { params: Partial<RunParams> } => {
      this.deps.logger.info(
        {
          key,
          reason,
          requested: 'resume',
          trigger: 'next_round',
          seat: drive.seat,
          record: drive.activityRecordId,
          ...(source !== null && { fromCycle: source.seat?.cycle ?? null }),
        },
        'session.resume_skipped',
      );
      return { params: {} };
    };
    if (source === null) return skipped('no_anchor');
    if (
      source.activityRecordId === null ||
      !(await drive.rounds?.accepted(source.activityRecordId))
    )
      return skipped('not_accepted');
    const links = linksOf(drive, params);
    const link =
      links.find((l) => l.harness === source.tuple.harness && l.model === source.tuple.model) ??
      links[0];
    const wanted = {
      agentId: drive.agentId,
      harness: link?.harness ?? drive.harness,
      model: link?.model ?? params.model,
      cwd: params.cwd,
      lookOnly: false,
    };
    const capabilities = harnessCapabilities(wanted.harness);
    const decision = decideResume(source, wanted, capabilities.resumes, {
      contextWindow: params.contextWindow ?? null,
      contextTokens: source.baseline?.contextTokens ?? null,
      lookOnlyCopyKept: params.subscription?.lookOnlyCopy?.kept === true,
    });
    if (!decision.resume) return skipped(decision.reason);
    const fork = capabilities.forks;
    this.deps.logger.info(
      {
        key,
        seat: drive.seat,
        trigger: 'next_round',
        fromCycle: source.seat?.cycle ?? null,
        providerSessionId: decision.providerSessionId,
        previousRecord: source.activityRecordId,
        record: drive.activityRecordId,
        harness: wanted.harness,
        model: wanted.model,
        endReason: decision.endReason,
        fork,
      },
      'session.resumed',
    );
    emitSessionResumed(stepSubject(drive.seat, drive.activityRecordId), {
      key,
      seat: drive.seat,
      providerSessionId: decision.providerSessionId,
      previousActivityRecordId: source.activityRecordId,
      harness: wanted.harness,
      model: wanted.model,
      fork,
      endReason: decision.endReason,
      trigger: 'next_round',
      fromCycle: source.seat?.cycle ?? null,
    });
    return {
      params: {
        resume: decision.providerSessionId,
        resumeLink: { harness: wanted.harness, model: wanted.model },
        ...(fork && { forkSession: true }),
        prompt: nextRoundPrompt(params.prompt),
        freshPrompt: params.prompt,
      },
    };
  }

  private async lastDelivered(drive: HeadlessDrive): Promise<HostedSessionRow | null> {
    for (const seat of drive.rounds?.earlier ?? []) {
      const row = await this.deps.anchors().get(seatSessionKey(seat));
      if (row?.providerSessionId != null && row.endReason === 'delivered') return row;
    }
    return null;
  }

  // `end()`, with a save failure a delivered run survived noted for the step's record (1b.3).
  private async endNoted(
    at: DriveAt,
    endReason: SessionEndReason,
    result: RunResult | null,
  ): Promise<void> {
    const unsaved = await this.end(
      at.key,
      at.lease,
      endReason,
      result,
      at.accepted.submit,
      at.drive.activityRecordId,
      at.drive.rounds !== undefined,
    );
    if (unsaved !== null) noteSessionSaveFailure(at.drive.activityRecordId, unsaved);
  }

  // A drive that threw — the run, or the save after it: the end written, an interruption said on
  // the record, and the error the drive throws, with the run's result on it when it returned.
  private async endAfterError(
    at: DriveAt,
    thrown: unknown,
    returned: RunResult | null,
    params: RunParams,
  ): Promise<unknown> {
    const { key, lease, drive } = at;
    let error = thrown;
    const ordinary = endOfError(error, params.signal, lease, at.accepted.submit);
    let endReason =
      ordinary === 'failed' ? ((await params.sessionEndReason?.()) ?? ordinary) : ordinary;
    try {
      await this.endNoted(at, endReason, returned);
    } catch (endError) {
      // The run failed AND its continuation could not be saved (or the fence refused it): the
      // run's own error is logged here, and the save's failure is what leaves — an interruption,
      // as the same failure after a run that returned is (1.2).
      this.deps.logger.warn(
        { key, record: drive.activityRecordId, err: error },
        'session.run_failed_before_save',
      );
      error = endError;
      endReason = 'interrupted';
      await this.endNoted(at, endReason, returned);
    }
    if (endReason !== 'interrupted' && endReason !== 'interrupted_submitted') {
      return withRunPartial(error, returned);
    }
    const cause = interruptCauseOf(error, lease);
    emitSessionInterrupted(stepSubject(drive.seat, drive.activityRecordId), {
      key,
      seat: drive.seat,
      cause,
      providerSessionId: at.started.providerSessionId,
      activityRecordId: drive.activityRecordId,
      submitted: endReason === 'interrupted_submitted',
      reason: messageChainOf(error),
    });
    if (cause !== 'lease_lost') return withRunPartial(error, returned);
    // A lost lease aborted the run through the driver's own signal, which the activity never
    // sees: say so in the error, so the step parks interrupted rather than as a cancel
    // (Decision 7 — the Dispatcher resumes only an interrupted park). The wrapped error is logged
    // once, here, with its whole chain.
    this.deps.logger.warn(
      { key, record: drive.activityRecordId, cause, err: error },
      'session.drive_interrupted',
    );
    return withRunPartial(new LeaseLostInterruptedError({ cause: error }), returned);
  }

  // Decision 3's rules, through `decideResume`: what this drive resumes, and how.
  private resumeOf(
    key: string,
    drive: HeadlessDrive,
    params: RunParams,
    anchor: HostedSessionRow | null,
    lease: SessionLeaseHolder,
    unwritten = false,
  ): { params: Partial<RunParams> } {
    const continuation = params.continuationBrief ?? drive.continuation;
    const links = linksOf(drive, params);
    // The link the anchor ran on, when it is one of this agent's; else the main.
    const link =
      links.find((l) => l.harness === anchor?.tuple.harness && l.model === anchor.tuple.model) ??
      links[0];
    const wanted = {
      agentId: drive.agentId,
      harness: link?.harness ?? drive.harness,
      model: link?.model ?? params.model,
      cwd: params.cwd,
      lookOnly: false,
    };
    const anchored =
      anchor === null
        ? null
        : {
            providerSessionId: anchor.providerSessionId,
            endReason: anchor.endReason,
            tuple: anchor.tuple,
          };
    const decision: ReturnType<typeof decideResume> = unwritten
      ? { resume: false, reason: 'not_resumable' }
      : decideResume(anchored, wanted, harnessCapabilities(wanted.harness).resumes);
    if (!decision.resume) {
      if (decision.reason !== 'no_anchor' || continuation !== undefined) {
        this.deps.logger.info(
          {
            key,
            reason: decision.reason,
            seat: drive.seat,
            record: drive.activityRecordId,
            ...(unwritten && { unwritten }),
          },
          'session.resume_skipped',
        );
      }
      continuation?.onResumeDecided?.(false);
      return continuation === undefined
        ? { params: {} }
        : { params: { prompt: freshPromptOf(params, continuation) } };
    }
    continuation?.onResumeDecided?.(true);
    const fork = lease.takeover === 'expired' && harnessCapabilities(wanted.harness).forks;
    this.deps.logger.info(
      {
        key,
        seat: drive.seat,
        providerSessionId: decision.providerSessionId,
        previousRecord: anchor?.activityRecordId ?? null,
        record: drive.activityRecordId,
        harness: wanted.harness,
        model: wanted.model,
        endReason: decision.endReason,
        fork,
      },
      'session.resumed',
    );
    emitSessionResumed(stepSubject(drive.seat, drive.activityRecordId), {
      key,
      seat: drive.seat,
      providerSessionId: decision.providerSessionId,
      previousActivityRecordId: anchor?.activityRecordId ?? null,
      harness: wanted.harness,
      model: wanted.model,
      fork,
      endReason: decision.endReason,
    });
    return {
      params: {
        resume: decision.providerSessionId,
        resumeLink: { harness: wanted.harness, model: wanted.model },
        ...(fork && { forkSession: true }),
        prompt: continuation?.message ?? continuationPrompt(decision.endReason),
        freshPrompt: freshPromptOf(params, continuation),
      },
    };
  }

  // The interrupted drive's own spend (Decision 4): a drive that died hard filed nothing, and its
  // session row stayed `active` with 0 tokens. The drive that resumed its session read the
  // harness's cumulative record before its first prompt — baseline(now) — and the dead drive's
  // start left baseline(then) on the anchor; the difference is what the dead drive spent. Only an
  // ACP harness reports a baseline; a fresh drive (another session) cannot measure it. Never
  // fails the drive.
  private async fileDeadSpend(
    key: string,
    dead: DeadDrive,
    session: RunSessionStarted,
  ): Promise<void> {
    const { logger } = this.deps;
    const now = session.baseline;
    if (session.providerSessionId !== dead.providerSessionId || now?.usage == null) {
      logger.info(
        { key, record: dead.activityRecordId, resumed: now !== undefined },
        'session.interrupted_spend_unknown',
      );
      return;
    }
    const usage = usageSince(now.usage, dead.baseline?.usage ?? null);
    try {
      const tracker = this.deps.sessions?.() ?? getSessionTracker();
      const closed =
        (await tracker.fileInterruptedSpend?.(dead.activityRecordId, {
          usage,
          errorMessage: interruptionMessage('heartbeat'),
        })) ?? 0;
      logger.info(
        {
          key,
          record: dead.activityRecordId,
          closed,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          requests: requestsSince(now.maxRequestIndex, dead.baseline?.maxRequestIndex ?? null),
        },
        'session.interrupted_spend_filed',
      );
    } catch (error) {
      logger.warn(
        { key, record: dead.activityRecordId, err: error },
        'session.interrupted_spend_failed',
      );
    }
  }

  // The takeover proof for an EXPIRED lease: the anchored transcript must have stopped moving.
  private async transcriptStopped(
    key: string,
    inner: IHeadlessAgentRunner,
    cwd: string,
  ): Promise<boolean> {
    const row = await this.deps.anchors().get(key);
    const sessionId = row?.providerSessionId ?? null;
    if (row === null || sessionId === null || inner.transcriptFiles === undefined) return true;
    const files = await inner.transcriptFiles({
      sessionId,
      cwd: row.tuple.cwd ?? cwd,
      ...(row.tuple.harness !== null && { harness: row.tuple.harness as HarnessId }),
    });
    const result = await transcriptSettled(files, this.timings().takeoverSettleMs);
    if (!result.settled) {
      this.deps.logger.warn({ key, moved: result.moved }, 'session.takeover.transcript_moving');
    }
    return result.settled;
  }

  // How the drive ended, written while the lease is still held (Decision 3): an interruption —
  // and a person stepping in (04), whose chat and carry-on resume the session — keeps the anchor
  // for the next drive; every other end clears the provider id.
  //
  // The `budget_continuation` end is required: the next segment resumes from it. When it cannot
  // be written (the store threw on every try) it is a `SessionAnchorWriteError` with the store's
  // error as its cause, logged `session.continuation_write_failed`. A run with no accepted submit
  // throws it (1.2: it parks interrupted). A run whose submit was accepted delivers (1b.3): its end
  // becomes an ordinary `interrupted`, and the error is RETURNED for the caller to record. A fence
  // that refused the write is a lost lease, thrown either way. Null: nothing failed.
  private async end(
    key: string,
    lease: SessionLeaseHolder,
    endReason: SessionEndReason,
    result: RunResult | null,
    submitted: boolean,
    activityRecordId: string,
    keepDelivered = false,
  ): Promise<SessionAnchorWriteError | null> {
    if (endReason !== 'budget_continuation') {
      await this.writeEnd(key, lease, endReason, result, keepDelivered);
      return null;
    }
    try {
      await this.writeOrFail(key, lease, endWrite(endReason, result));
      return null;
    } catch (error) {
      if (error instanceof SessionLeaseLostError) throw error;
      const failed = new SessionAnchorWriteError(key, lease.epoch, { cause: error });
      this.deps.logger.warn(
        { key, activityRecordId, endReason, epoch: lease.epoch, submitted, err: failed },
        'session.continuation_write_failed',
      );
      if (!submitted) throw failed;
      // The continuation becomes an ordinary end: resumable from the transcript when it lands;
      // when it does not either, the next drive here starts fresh.
      if (!(await this.writeEnd(key, lease, 'interrupted', result))) this.unsaved.add(key);
      return failed;
    }
  }

  // An end that is not required: written, retried when the store throws, and logged when it does
  // not land. Never throws. Whether it landed.
  private async writeEnd(
    key: string,
    lease: SessionLeaseHolder,
    endReason: SessionEndReason,
    result: RunResult | null,
    keepDelivered = false,
  ): Promise<boolean> {
    try {
      const landed = await this.writeWithRetry(
        key,
        lease,
        endWrite(endReason, result, keepDelivered),
      );
      if (!landed)
        this.deps.logger.warn({ key, endReason, epoch: lease.epoch }, 'session.write_fenced');
      return landed;
    } catch (error) {
      this.deps.logger.warn({ key, endReason, err: error }, 'session.end_write_failed');
      return false;
    }
  }

  private async writeOrFail(
    key: string,
    lease: SessionLeaseHolder,
    write: AnchorWrite,
  ): Promise<void> {
    const landed = await this.writeWithRetry(key, lease, write);
    if (landed) return;
    this.deps.logger.warn({ key, epoch: lease.epoch }, 'session.write_fenced');
    throw new SessionLeaseLostError(key, lease.epoch, 'anchor write fenced');
  }

  // One anchor write, tried again while the store THROWS and the lease is still ours (1b.2): each
  // retry logged `session.anchor_write_retry`, the last error thrown. A write the fence refused
  // (false) is returned at once — another epoch holds the key, and retrying cannot change that.
  // A lease lost between tries is a lost lease, with the store's error as its cause.
  private async writeWithRetry(
    key: string,
    lease: SessionLeaseHolder,
    write: AnchorWrite,
  ): Promise<boolean> {
    const delays = this.deps.anchorWriteRetryDelaysMs ?? ANCHOR_WRITE_RETRY_DELAYS_MS;
    const sleep = this.deps.sleep ?? sleepFor;
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.deps.anchors().writeAnchor(key, lease.epoch, write);
      } catch (error) {
        const delay = delays.at(attempt);
        if (delay === undefined) throw error;
        if (lease.lost.aborted) {
          throw new SessionLeaseLostError(key, lease.epoch, 'lost while writing the anchor', {
            cause: error,
          });
        }
        this.deps.logger.warn(
          {
            key,
            endReason: write.endReason ?? null,
            epoch: lease.epoch,
            retry: attempt + 1,
            delayMs: delay,
            err: error,
          },
          'session.anchor_write_retry',
        );
        await sleep(delay);
      }
    }
  }
}

// The anchor write of a drive's end: kept for the next drive (`parked`) or cleared (`ended`).
function endWrite(
  endReason: SessionEndReason,
  result: RunResult | null,
  keepDelivered = false,
): AnchorWrite {
  const keep = resumableAfter(endReason);
  const forNextRound = keepDelivered && endReason === 'delivered';
  return {
    endReason,
    status: keep ? 'parked' : 'ended',
    ...(!keep && !forNextRound && { providerSessionId: null }),
    ...(result !== null && {
      costUsd: result.sessionCostUsd ?? result.totalCostUsd,
      baseline: forNextRound ? withContextTokens(result) : (result.baseline ?? null),
    }),
  };
}

function withContextTokens(result: RunResult): SessionBaseline {
  const last = result.requests?.at(-1);
  return {
    usage: result.baseline?.usage ?? null,
    maxRequestIndex: result.baseline?.maxRequestIndex ?? null,
    costUsd: result.baseline?.costUsd ?? null,
    contextTokens:
      last === undefined
        ? null
        : last.uncachedInputTokens + last.cachedInputTokens + last.outputTokens,
  };
}

function freshPromptOf(params: RunParams, continuation: RunContinuation | undefined): string {
  return continuation === undefined
    ? params.prompt
    : `${params.prompt}\n\n${continuation.freshSection}`;
}

// What a drive's end needs of the drive: its seat key and lease, the drive, whether its submit
// was accepted, and the provider session it ran.
interface DriveAt {
  readonly key: string;
  readonly lease: SessionLeaseHolder;
  readonly drive: HeadlessDrive;
  readonly accepted: { readonly submit: boolean };
  readonly started: { providerSessionId: string | null; readonly opened: boolean };
}

// The anchor a started drive writes before its first prompt: the link that ran it, the seat and
// the record, and no end yet — a drive that dies hard leaves `endReason` null, which resumes.
function startedWrite(drive: HeadlessDrive, started: RunSessionStarted): AnchorWrite {
  return {
    status: 'live',
    providerSessionId: started.providerSessionId,
    tuple: {
      agentId: drive.agentId,
      harness: started.link.harness,
      model: started.link.model,
      cwd: started.link.cwd,
      lookOnly: started.link.lookOnly,
    },
    changeRequestId: drive.seat.changeRequestId,
    seat: drive.seat,
    activityRecordId: drive.activityRecordId,
    driver: 'worker',
    endReason: null,
    // What this drive started from, so a hard death leaves it for the next drive (Decision 4).
    baseline: started.baseline ?? null,
  };
}

// A drive that died hard, as the next drive found it: its record, its session, and the baseline
// it started from (null: a fresh drive, from zero).
interface DeadDrive {
  readonly activityRecordId: string;
  readonly providerSessionId: string;
  readonly baseline: SessionBaseline | null;
}

// A drive that died hard (SIGKILL, OOM, host loss) wrote no end and emitted nothing: nothing in its
// process ran. The next drive, taking over its EXPIRED lease, finds the anchor started and never
// ended, and says so for it — the attempt died on its heartbeat (01-session-resume, "Audit events").
// Returns the dead drive, whose spend the next drive files once it knows its own baseline.
function hardDeathOf(
  key: string,
  drive: HeadlessDrive,
  anchor: HostedSessionRow | null,
  lease: SessionLeaseHolder,
): DeadDrive | null {
  if (lease.takeover !== 'expired' || anchor === null) return null;
  if (anchor.endReason !== null || anchor.providerSessionId === null) return null;
  const record = anchor.activityRecordId ?? drive.activityRecordId;
  emitSessionInterrupted(stepSubject(drive.seat, record), {
    key,
    seat: drive.seat,
    cause: 'heartbeat',
    providerSessionId: anchor.providerSessionId,
    activityRecordId: record,
  });
  // Another record only: the same record's drive is this attempt's own, still to be filed.
  if (anchor.activityRecordId === null || anchor.activityRecordId === drive.activityRecordId) {
    return null;
  }
  return {
    activityRecordId: anchor.activityRecordId,
    providerSessionId: anchor.providerSessionId,
    baseline: anchor.baseline,
  };
}

function less(a: number, b: number | undefined): number {
  return Math.max(0, a - (b ?? 0));
}

function usageSince(now: TokenUsage, then: TokenUsage | null): TokenUsage {
  return {
    inputTokens: less(now.inputTokens, then?.inputTokens),
    outputTokens: less(now.outputTokens, then?.outputTokens),
    totalTokens: less(now.totalTokens, then?.totalTokens),
    ...(now.cachedInputTokens !== undefined && {
      cachedInputTokens: less(now.cachedInputTokens, then?.cachedInputTokens),
    }),
  };
}

function requestsSince(now: number | null, then: number | null): number | null {
  return now === null ? null : Math.max(0, now - (then ?? 0));
}

// Why an interrupted drive stopped: its lease was lost, or the worker shut down under it.
function interruptCauseOf(error: unknown, lease: SessionLeaseHolder): SessionInterruptCause {
  return lease.lost.aborted || error instanceof SessionLeaseLostError
    ? 'lease_lost'
    : 'worker_shutdown';
}

// A drive that returned: a model that finished delivered (the step may still re-run after a
// post-run failure, fresh); a person stepped in (04), or the run asked the person (05) — the
// session is kept; a cap, a refused-submit loop, a stop for no progress (`no_progress`, the
// host's: one-citation-reader 1.4) or an error stop is a failure.
function endOfResult(result: RunResult, asked: boolean): SessionEndReason {
  if (result.stopReason === 'stepped_in') return 'stepped_in';
  // The run asked the person (05): the session is kept for the answer to resume.
  if (asked && result.stopReason === 'end_turn') return 'asked';
  return result.stopReason === 'end_turn' ? 'delivered' : 'failed';
}

// A drive that threw: an interruption (the worker shutting down, the lease lost) keeps the
// session, `interrupted_submitted` when Rogo's tools had already accepted the submission; a
// person's cancel and every failure start the next drive fresh.
function endOfError(
  error: unknown,
  signal: AbortSignal | undefined,
  lease: SessionLeaseHolder,
  submitted: boolean,
): SessionEndReason {
  const interrupted =
    lease.lost.aborted ||
    error instanceof WorkerInterruptedError ||
    error instanceof SessionLeaseLostError ||
    signal?.reason instanceof WorkerInterruptedError;
  if (interrupted) return submitted ? 'interrupted_submitted' : 'interrupted';
  if (error instanceof ActivityCancelledError || signal?.aborted === true) return 'cancelled';
  return 'failed';
}

// The run's own signal, fired also when the lease is lost: a lost lease aborts the run like a
// cancel (Decision 1).
function combined(signal: AbortSignal | undefined, lost: AbortSignal): AbortSignal {
  return signal === undefined ? lost : AbortSignal.any([signal, lost]);
}

// A caller's resume fields are the driver's to set, never the caller's.
function withoutResume(params: RunParams): RunParams {
  const fresh: RunParams = { ...params };
  delete fresh.resume;
  delete fresh.forkSession;
  delete fresh.sessionId;
  delete fresh.resumeLink;
  return fresh;
}

// The submit gate checks the lease (Decision 1): the submit tool's handler first proves the
// drive still holds the session — a late driver cannot deliver through Rogo's tools — and marks
// a submission it accepted, which an interruption after it reports as `interrupted_submitted`.
function leaseCheckedTools(
  server: SessionToolServer,
  submitTool: string | undefined,
  lease: SessionLeaseHolder,
  accepted: { submit: boolean },
): SessionToolServer {
  if (submitTool === undefined) return server;
  return {
    ...server,
    tools: server.tools.map((tool) =>
      isSubmitCall(tool.name, submitTool)
        ? {
            ...tool,
            handler: async (input, ctx) => {
              await lease.assertHeld();
              const out = await tool.handler(input, ctx);
              accepted.submit = true;
              return out;
            },
          }
        : tool,
    ),
  };
}
