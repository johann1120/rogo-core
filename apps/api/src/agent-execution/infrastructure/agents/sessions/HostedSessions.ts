// The session host (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4b): what `AgentSessionService` did for a CR ticket that was not about
// tickets, taken out so any owner can hold a hosted session. It keeps the
// per-process concurrency cap, opens the harness's runner, resumes the
// provider's transcript (raising a spent budget cap on the way back), runs the
// idle clock, parks, and watches each session to its end. It knows a key and
// an owner, never a ticket, a CR or an intake.
//
// What resume needs is kept per key in `hosted_sessions` (the store), for a
// CR's ticket as for a feature's record. `AgentSessionService` binds a CR's
// ticket on top: the ticket, the CR's worktree, the contract's tools, the
// workflow signals.
//
// events() is still single-consumer: the relay (`AgentSessionBridge`) is the
// one reader. The host reconciles its registry through `onClosed()`, never
// through events(), so it never competes with the relay for an item.
//
// Every session it holds, it holds under the SESSION LEASE
// (_plans/mvp-rework/01-session-resume.md, Decision 1): one driver at a time per
// key, across the api and the workers. An open takes the lease (a person's
// waits `hostedOpenWaitMs`, a background open the full bound), resumes only on a
// matching tuple (agent, harness, model, cwd), writes the anchor fenced by the
// lease — the provider's id awaited before the first prompt — and runs the
// harness under the lease's leash. Every write after that is fenced too, and the
// lease is released only once the session is torn down. A database error, or a
// lease another process holds, refuses the open.

import type { Logger } from 'pino';

import type { RunOwner } from '../../../../change-requests/core/domain/run-owner.js';
import { sessionSubscriptionOf } from '../../../../models/core/domain/subscriptions/session-subscription.js';
import { withRunContext } from '../../../../run-context.js';
import { matchesTuple, type SessionTuple } from '../../../core/domain/session-anchor.js';
import { featureOfSessionKey } from '../../../core/domain/session-key.js';
import {
  SESSION_LEASE_TIMINGS,
  type SessionLeaseTimings,
} from '../../../core/domain/session-lease.js';
import type {
  AgentSession,
  AgentSessionResult,
  IAgentSessionRunner,
  OwnerAnswerItem,
  SessionEventBody,
} from '../../../core/ports/AgentSessionRunner.port.js';
import { getSessionRunner } from '../../../core/ports/AgentSessionRunner.port.js';
import type {
  ParkedListener,
  ParkedSession,
  ParkReason,
} from '../../../core/ports/AgentSessionService.port.js';
import { findConversationCallers } from '../../../core/ports/ConversationCallers.port.js';
import {
  type AnchorWrite,
  findHostedSessionStore,
  type HostedSessionRow,
  type IHostedSessionStore,
} from '../../../core/ports/HostedSessionStore.port.js';
import type {
  EmitOptions,
  FeatureParkHandler,
  OpenHostedSessionInput,
  SessionHost,
  SessionParkReason,
} from '../../../core/ports/SessionHost.port.js';
import {
  getSessionLeaseStore,
  type ISessionLeaseStore,
  SessionLeaseLostError,
} from '../../../core/ports/SessionLease.port.js';
import { FeatureRunRecorder } from './feature-run-recorder.js';
import { frameBound, type InFrame } from './frame-bound.js';
import { InMemoryHostedSessionStore } from './InMemoryHostedSessionStore.js';
import {
  leaseHolderFor,
  type ProcessLeaseIdentity,
  processLeaseIdentity,
} from './lease-identity.js';
import { acquireSessionLease, type SessionLeaseHolder } from './SessionLeaseHolder.js';
import { emitSessionInterrupted, emitSessionResumed, ownerSubject } from './session-audit.js';
import {
  NoSessionForTicketError,
  SessionAlreadyOpenError,
  SessionCapReachedError,
} from './session-errors.js';
import { transcriptSettled } from './transcript-settle.js';
import { TurnTap, tapped } from './turn-tap.js';

// What an owner that keeps more than the host does is told. A CR ticket keeps
// its terminal result on its activity record, where the workflow and the page
// read it.
export interface HostedSessionHooks {
  onTerminal?(result: AgentSessionResult): Promise<void>;
}

// The relay a feature's session is attached to when it opens, and that an
// owner's own events go out through. `AgentSessionBridge` is it; wired after
// the realtime server exists (`setupRealtime`).
export interface SessionRelay {
  attach(key: string, correlationId: string): void;
  // Throws when the event did not land; `opensTurn` advances the key's turn first.
  recordOwnerEvent(key: string, body: SessionEventBody, opts?: EmitOptions): Promise<void>;
}

interface SessionEntry {
  key: string;
  session: AgentSession;
  owner: RunOwner;
  // A feature's session records its turns and model requests under its
  // owner; a CR ticket's keeps today's record on its activity record.
  recorder: FeatureRunRecorder | undefined;
  // The owner's turn hook (`OpenHostedSessionInput.onTurnEnd`), on the relay's stream.
  tap: TurnTap | undefined;
  // The session lease the session is held under; released once it is torn down.
  lease: SessionLeaseHolder;
  // The owner's frame, taken at the open: an idle park, a lost lease or a watcher's line fires
  // from a timer or a promise and still names the change request (run-logging 3.6).
  inFrame: InFrame;
}

// How the host takes its leases. Each part defaults to what production wires: the registered
// lease store (resolved per call; none wired is an error), this process's identity, the lease
// timings. A spec passes short timings or its own store.
export interface HostedSessionsLeasing {
  readonly leases?: () => ISessionLeaseStore;
  readonly identity?: ProcessLeaseIdentity;
  readonly timings?: SessionLeaseTimings;
}

// The subtype a provider ends a run with when it spent its budget cap.
const BUDGET_CAP_SUBTYPE = 'error_max_budget_usd';

export class HostedSessions implements SessionHost {
  // key → live session. One session per key; cleaned up on close / park / a
  // terminal end.
  private readonly sessions = new Map<string, SessionEntry>();

  // Keys whose session was parked in this process (the process gone, the
  // resume anchor kept). Cleared by the next open, a close, or a forget.
  private readonly parked = new Map<string, ParkedSession>();

  // Per-key idle clock. Armed on open, reset by touch() on activity in either
  // direction, cleared on every teardown so a closed session never leaves a
  // dangling timer.
  private readonly idleTimers = new Map<string, ReturnType<typeof setTimeout>>();

  // The relay's listeners: told before a session is torn down, so the room
  // hears why while it is still open.
  private readonly parkedListeners = new Set<ParkedListener>();

  // A feature's handler for its own parked sessions, by the key's prefix.
  private readonly featureHandlers = new Map<string, FeatureParkHandler>();

  // Keys an open is under way for, between its first check and its registration: a second open
  // of one of them in this process is refused at once (`assertCanOpen`), not after the lease's wait.
  private readonly opening = new Set<string>();

  private readonly memory: InMemoryHostedSessionStore;
  private relay: SessionRelay | undefined;

  // `maxConcurrent` is the per-process cap on open sessions and
  // `idleTimeoutMs` the idle reclaim window (0 disables it); both injected so
  // the host stays unit-testable. The store is resolved per call, so wiring
  // order does not matter; none wired keeps the rows in memory.
  constructor(
    private readonly logger: Logger,
    private readonly maxConcurrent: number,
    private readonly idleTimeoutMs: number,
    private readonly injectedStore?: IHostedSessionStore,
    private readonly leasing: HostedSessionsLeasing = {},
  ) {
    this.memory = new InMemoryHostedSessionStore(() => this.leases());
  }

  attachRelay(relay: SessionRelay): void {
    this.relay = relay;
  }

  // Throws when the key already has a session or the process is at its cap.
  // A SOFT cap, as it always was: two opens for different keys can both pass
  // before either registers, briefly over-admitting. It is a back-off-and-retry
  // hint (the route answers 429), not a reservation; no slot leaks when an
  // open throws, because a slot is taken only once the runner has opened.
  assertCanOpen(key: string): void {
    if (this.sessions.has(key) || this.opening.has(key)) throw new SessionAlreadyOpenError(key);
    if (this.sessions.size + this.opening.size >= this.maxConcurrent) {
      throw new SessionCapReachedError(this.maxConcurrent);
    }
  }

  // The open in its owner's frame (run-logging 3.6): a change request's session lines, its lease's
  // and its watchers' carry the CR and the record, not only the hashed key.
  async open(
    input: OpenHostedSessionInput,
    hooks?: HostedSessionHooks,
  ): Promise<{ sessionId: string; session: AgentSession; resumed: boolean }> {
    // Before the lease: a re-open in this process is refused at once (intended change 8).
    this.assertCanOpen(input.key);
    this.opening.add(input.key);
    try {
      return await withRunContext({ ...ownerFrame(input.owner), harness: input.harness }, () =>
        this.openHeld(input, hooks),
      );
    } finally {
      this.opening.delete(input.key);
    }
  }

  private async openHeld(
    input: OpenHostedSessionInput,
    hooks?: HostedSessionHooks,
  ): Promise<{ sessionId: string; session: AgentSession; resumed: boolean }> {
    const { key, owner } = input;
    const runner = getSessionRunner(input.harness);
    const timings = this.timings();
    const lease = await acquireSessionLease(key, {
      store: this.leases(),
      holder: leaseHolderFor('api', this.identity()),
      logger: this.logger,
      timings,
      waitMs: input.background === true ? timings.acquireWaitMs : timings.hostedOpenWaitMs,
      settle: () => this.transcriptStopped(key, input, runner),
    });
    let session: AgentSession;
    let maxBudgetUsd: number | undefined;
    let resumed = false;
    try {
      // A row that cannot be read refuses the open (intended change 6): the anchor is what keeps
      // two transcripts from splitting, and a guess is no anchor.
      const row = await this.store().get(key);
      const forked = await this.forkSourceOf(input, row);
      const resume = forked?.providerSessionId ?? this.resumeFor(input, row);
      resumed = resume !== undefined;
      if (resume !== undefined) {
        const from = forked ?? row;
        emitSessionResumed(ownerSubject(owner), {
          key,
          providerSessionId: resume,
          previousActivityRecordId: from?.activityRecordId ?? null,
          harness: input.harness,
          model: input.params.model,
          fork: forked !== undefined,
          endReason: from?.endReason ?? null,
        });
      }
      maxBudgetUsd = this.budgetFor(input, row, resume);
      await this.writeAnchor(key, lease, {
        status: 'live',
        ...(owner.kind === 'feature' && { owner }),
        maxBudgetUsd: maxBudgetUsd ?? null,
        tuple: tupleOf(input),
        driver: 'api',
        endReason: null,
        providerSessionId: resume ?? null,
      });
      session = await runner.open({
        ...input.params,
        sessionKey: key,
        ...(resume !== undefined && { resume }),
        ...(forked !== undefined && { forkSession: true }),
        ...(resume !== undefined &&
          input.resumePrompt !== undefined && { initialPrompt: input.resumePrompt }),
        ...(maxBudgetUsd !== undefined && { maxBudgetUsd }),
        leash: lease,
        // The sender of the turn the harness takes up (12, A3): the conversation's callers.
        onMessageConsumed: (by) => {
          findConversationCallers()?.consumed(key, by);
          input.params.onMessageConsumed?.(by);
        },
        // The provider's id, written before the first prompt (Decision 2); fenced, so a session
        // that lost its lease never reaches the model.
        onSessionStarted: async ({ providerSessionId }) => {
          await this.writeAnchor(key, lease, { providerSessionId });
          this.logger.info(
            { key, providerSessionId },
            'agent_session.provider_session_id.persisted',
          );
        },
      });
    } catch (error) {
      await lease.release();
      throw error;
    }

    const entry: SessionEntry = {
      key,
      session,
      owner,
      recorder: this.recorderFor(input),
      tap:
        input.onTurnEnd === undefined || owner.kind !== 'feature'
          ? undefined
          : new TurnTap(input.onTurnEnd, this.logger, key),
      lease,
      inFrame: frameBound(),
    };
    this.sessions.set(key, entry);
    // A parked session is parked no longer: this open resumed it.
    this.parked.delete(key);
    this.armIdleTimer(key);
    this.watchForInit(key, session);
    this.watchForTerminal(key, session, hooks);
    lease.lost.addEventListener(
      'abort',
      () => {
        void this.onLeaseLost(key, session);
      },
      { once: true },
    );
    // A CR's route attaches its relay itself, as it always has; a feature's
    // session is attached here so its owner never touches the transport.
    if (owner.kind === 'feature') {
      this.relay?.attach(key, input.params.correlationId ?? key);
    }
    return { sessionId: session.id, session, resumed };
  }

  // The session a fork open copies (`input.fork`): the source key's anchored row, while this key
  // has no anchor of its own. Its tuple must be this open's, or the fork would read a transcript
  // the harness does not find (another cwd) or run it on another agent. Never the source's lease:
  // a fork writes a new transcript and leaves the source's alone.
  private async forkSourceOf(
    input: OpenHostedSessionInput,
    row: HostedSessionRow | null,
  ): Promise<HostedSessionRow | undefined> {
    if (input.fork === undefined || row?.providerSessionId != null) return undefined;
    const source = await this.store().get(input.fork.from);
    if (source?.providerSessionId == null) {
      throw new Error(`nothing to fork: ${input.fork.from} names no session`);
    }
    const check = matchesTuple(source.tuple, tupleOf(input));
    if (!check.matches) {
      throw new Error(`cannot fork ${input.fork.from}: ${check.reason}`);
    }
    return source;
  }

  // The provider id to resume, or none: a row whose tuple does not match what this open asks
  // for starts fresh (intended change 1); a row from before the tuple (all null) resumes.
  private resumeFor(
    input: OpenHostedSessionInput,
    row: HostedSessionRow | null,
  ): string | undefined {
    const anchored = row?.providerSessionId ?? null;
    if (row === null || anchored === null) return undefined;
    const tuple = tupleOf(input);
    const check = matchesTuple(row.tuple, tuple);
    if (check.matches) return anchored;
    this.logger.info(
      { key: input.key, reason: check.reason, anchored: row.tuple, wanted: tuple },
      'session.resume_skipped',
    );
    return undefined;
  }

  // The takeover proof for an EXPIRED lease (Decision 1, layer 3): the transcript the row names
  // must have stopped moving. Nothing anchored, or a runner that names no files: nothing to watch.
  private async transcriptStopped(
    key: string,
    input: OpenHostedSessionInput,
    runner: IAgentSessionRunner,
  ): Promise<boolean> {
    const row = await this.store().get(key);
    const sessionId = row?.providerSessionId ?? null;
    if (sessionId === null || runner.transcriptFiles === undefined) return true;
    const files = await runner.transcriptFiles({
      sessionId,
      cwd: row?.tuple.cwd ?? input.params.cwd,
    });
    const result = await transcriptSettled(files, this.timings().takeoverSettleMs);
    if (!result.settled) {
      this.logger.warn({ key, moved: result.moved }, 'session.takeover.transcript_moving');
    }
    return result.settled;
  }

  // One recorder per time a feature's session is held. A run with no agent
  // to record it against records nothing (the row needs one).
  private recorderFor(input: OpenHostedSessionInput): FeatureRunRecorder | undefined {
    if (input.owner.kind !== 'feature' || input.agentId === null) return undefined;
    const recorder = new FeatureRunRecorder(
      {
        owner: input.owner,
        agentId: input.agentId,
        model: input.params.model,
        authMode: input.params.authMode,
        subscriptionId: sessionSubscriptionOf({
          authMode: input.params.authMode,
          harness: input.harness,
        }),
        cwd: input.params.cwd,
        readOnlyDirs: input.params.additionalDirectories ?? [],
        correlationId: input.params.correlationId ?? null,
      },
      this.logger,
    );
    recorder.start();
    return recorder;
  }

  // The configured cap, raised on a resume after the session spent it. The
  // provider's counter is cumulative across a resumed transcript (spike-
  // verified), so without the raise the session dies again after one turn.
  private budgetFor(
    input: OpenHostedSessionInput,
    row: HostedSessionRow | null,
    resume: string | undefined,
  ): number | undefined {
    const cap = input.maxBudgetUsd ?? undefined;
    if (cap === undefined || resume === undefined) return cap;
    if (row?.lastResultSubtype !== BUDGET_CAP_SUBTYPE) return cap;
    if (row.costUsd !== null) return cap + row.costUsd;
    // The last run spent the cap and the harness could not say how much
    // (billed, unpriced). The cap is LEFT ALONE rather than raised by a
    // guess, so the resume may die on the same cap; that is the honest
    // outcome, and the log says why.
    // The prior run hit the cap with no reported cost: the cap is not raised.
    this.logger.warn(
      { key: input.key, ...ownerFields(input.owner) },
      'agent_session.resume.unpriced_budget',
    );
    return cap;
  }

  // ── The owner's side (SessionHost) ───────────────────────────────────────

  async send(
    key: string,
    text: string,
    opts?: { priority?: 'now' | 'next'; queue?: boolean; by?: string },
  ): Promise<'sent' | 'parked'> {
    const entry = this.sessions.get(key);
    if (entry === undefined) return 'parked';
    const priority = opts?.priority ?? (opts?.queue === true ? 'next' : undefined);
    await (opts?.by === undefined
      ? entry.session.sendUserMessage(text, priority)
      : entry.session.sendUserMessage(text, priority, { by: opts.by }));
    this.touch(key);
    return 'sent';
  }

  async answer(
    key: string,
    callId: string,
    answers: OwnerAnswerItem[],
  ): Promise<'delivered' | 'parked'> {
    const entry = this.sessions.get(key);
    if (entry === undefined) return 'parked';
    await entry.session.answerOwnerQuestion(callId, answers);
    this.touch(key);
    return 'delivered';
  }

  // Through the relay, so the event is logged and reaches the room in the one append-then-emit
  // order every event takes. No relay, or an append that failed, throws: the event did not land,
  // and a caller echoing a person's message must not send it on (02, A3).
  async emit(key: string, event: SessionEventBody, opts?: EmitOptions): Promise<void> {
    if (this.relay === undefined) {
      this.logger.warn({ key, kind: event.kind }, 'agent_session.emit.no_relay');
      throw new Error(`no relay is attached: ${event.kind} for ${key} was not recorded`);
    }
    await this.relay.recordOwnerEvent(key, event, opts);
  }

  isOpen(key: string): boolean {
    return this.sessions.has(key);
  }

  // Ends the session and keeps its transcript and anchor. `ended` is written while the lease is
  // still held, then the lease goes.
  async close(key: string): Promise<void> {
    this.parked.delete(key);
    findConversationCallers()?.forget(key);
    const entry = await this.teardown(key);
    if (entry === undefined) return;
    await this.writeQuietly(key, entry.lease, 'status_ended', { status: 'ended' });
    await entry.lease.release();
  }

  // Cancel means start over: the next open begins a new transcript. Written under a lease of
  // its own (Decision 1, "writes outside a drive"): the close released the session's, so this
  // takes the free key, clears the anchor fenced, and lets go. A key another process drives is
  // refused (`SessionBusyError`).
  async forget(key: string): Promise<void> {
    this.parked.delete(key);
    const timings = this.timings();
    const lease = await acquireSessionLease(key, {
      store: this.leases(),
      holder: leaseHolderFor('api', this.identity()),
      logger: this.logger,
      timings,
      waitMs: timings.hostedOpenWaitMs,
    });
    try {
      await this.writeAnchor(key, lease, { providerSessionId: null, endReason: 'cancelled' });
    } finally {
      await lease.release();
    }
  }

  // The api is going down (Decision 7, intended change 3): every session it holds is parked —
  // `shutdown`, its harness closed, its row parked with end reason `interrupted`, its lease
  // released — inside the api's own shutdown watchdog. The next boot tells each feature
  // (`recover`), and the next open resumes.
  async shutdown(): Promise<void> {
    const keys = [...this.sessions.keys()];
    await Promise.allSettled(keys.map((key) => this.park(key, 'shutdown')));
    this.logger.info({ parked: keys.length }, 'agent_session.shutdown.parked');
  }

  // The relay subscribes with a listener; a feature registers its handler by
  // name. One method, as the port names it.
  onParked(listener: ParkedListener): () => void;
  onParked(feature: string, handler: FeatureParkHandler): () => void;
  onParked(first: ParkedListener | string, handler?: FeatureParkHandler): () => void {
    if (typeof first === 'string') {
      if (handler === undefined) throw new Error('onParked(feature) needs a handler');
      this.featureHandlers.set(first, handler);
      return () => {
        if (this.featureHandlers.get(first) === handler) this.featureHandlers.delete(first);
      };
    }
    this.parkedListeners.add(first);
    return () => {
      this.parkedListeners.delete(first);
    };
  }

  // After a restart (Decision 7): every row still `live` that THIS driver held and no live
  // holder holds now — no lease, released, expired, or held by an older boot of this api on this
  // host — is parked, and so are the rows the last boot parked as it shut down; each feature
  // decides what to open again (its reopen is a background open, which waits out an older boot's
  // lease). A row another live process holds is left alone. A CR's tickets register no handler:
  // the person opens them again, as before. The leases themselves are left as they are: the next
  // open of each key takes it over, running the settle check where it expired.
  async recover(): Promise<HostedSessionRow[]> {
    let rows: HostedSessionRow[];
    try {
      const store = this.store();
      const abandoned = await store.parkAbandoned({ driver: 'api', ...this.identity() });
      const shutDown = await store.takeShutdownParked('api');
      rows = [...abandoned, ...shutDown];
    } catch (error) {
      this.logger.warn({ error }, 'agent_session.recover.failed');
      return [];
    }
    for (const row of rows) {
      // The transcript says so first (02 S1), so a feature's re-open lands after the `paused`,
      // not under it; a CR ticket's says so too, though nothing re-opens it.
      await this.saidPaused(row.key, 'api restarted');
      if (row.ownerFeature === null) continue;
      await this.tellFeature(row.ownerFeature, row.key, 'restart');
    }
    this.logger.info({ parked: rows.length }, 'agent_session.recovered');
    return rows;
  }

  // A `paused` status on the key's transcript, through the relay. Best-effort: a status that did
  // not land is logged, and the park stands.
  private async saidPaused(key: string, reason: string): Promise<void> {
    try {
      await this.emit(key, { kind: 'session.status', actor: 'system', status: 'paused', reason });
    } catch (error) {
      this.logger.warn({ key, error }, 'agent_session.recover.paused_failed');
    }
  }

  // ── What the relay and a CR's ticket binding drive ───────────────────────

  has(key: string): boolean {
    return this.sessions.has(key);
  }

  sessionFor(key: string): AgentSession {
    return this.require(key).session;
  }

  sessionIdFor(key: string): string | undefined {
    return this.sessions.get(key)?.session.id;
  }

  // A feature's session is watched on its way to the relay, so its turns can
  // be recorded; a CR ticket's stream is handed over as it always was.
  events(key: string): AsyncIterable<SessionEventBody> {
    const { session, recorder, tap } = this.require(key);
    const stream = recorder === undefined ? session.events() : observed(session.events(), recorder);
    return tap === undefined ? stream : tapped(stream, tap);
  }

  async sendMessage(key: string, text: string, priority?: 'now' | 'next'): Promise<void> {
    await this.require(key).session.sendUserMessage(text, priority);
  }

  async answerPermission(
    key: string,
    toolUseId: string,
    decision: 'allow' | 'deny',
    message?: string,
  ): Promise<void> {
    await this.require(key).session.answerPermission(toolUseId, decision, message);
  }

  async answerOwnerQuestion(
    key: string,
    callId: string,
    answers: OwnerAnswerItem[],
  ): Promise<void> {
    await this.require(key).session.answerOwnerQuestion(callId, answers);
  }

  async interrupt(key: string): Promise<void> {
    await this.require(key).session.interrupt();
  }

  enumerate(): { key: string }[] {
    return [...this.sessions.keys()].map((key) => ({ key }));
  }

  // ── Park / idle ─────────────────────────────────────────────────────────

  // Tear the process down but keep the resume anchor: an idle reclaim or a
  // failed relay is not the owner saying "start over", so the next open picks
  // the transcript back up. Listeners (the relay) are told BEFORE the close so
  // they can tell the room why while it is still open.
  async park(key: string, reason: ParkReason): Promise<void> {
    this.clearIdleTimer(key);
    const entry = this.sessions.get(key);
    if (!entry) {
      this.logger.info({ key, reason }, 'agent_session.park.no_session');
      return;
    }
    this.parked.set(key, { parkedAt: new Date(), reason });
    this.logger.info({ key, sessionId: entry.session.id, reason }, 'agent_session.parked');
    for (const listener of this.parkedListeners) {
      try {
        await listener(key, reason);
      } catch (error) {
        this.logger.warn({ key, reason, error }, 'agent_session.parked_listener_failed');
      }
    }
    await this.teardown(key);
    // Written while the lease is held: the next open resumes after an idle park and after a
    // shutdown alike (Decision 3: `idle`, `interrupted`).
    await this.writeQuietly(key, entry.lease, 'status_parked', {
      status: 'parked',
      endReason: reason === 'shutdown' ? 'interrupted' : 'idle',
    });
    await entry.lease.release();
    if (reason === 'shutdown') await this.saidInterrupted(key, entry);
    // A shutdown is told at the next boot, as a restart (`recover`).
    if (entry.owner.kind === 'feature' && reason !== 'shutdown') {
      await this.tellFeature(entry.owner.feature, key, reason);
    }
  }

  // The api shut down under the session: on the record, with the provider id its anchor keeps.
  private async saidInterrupted(key: string, entry: SessionEntry): Promise<void> {
    let providerSessionId: string | null = null;
    try {
      const row = await this.store().get(key);
      providerSessionId = row?.providerSessionId ?? null;
    } catch (error) {
      // The fact still says the session was interrupted; only its id is unknown (and why is a
      // line, failure-logging 4.6).
      this.logger.warn({ key, err: error }, 'agent_session.interrupted.row_unreadable');
    }
    emitSessionInterrupted(ownerSubject(entry.owner), {
      key,
      cause: 'shutdown',
      providerSessionId,
    });
  }

  isParked(key: string): boolean {
    return this.parked.has(key);
  }

  parkedFor(key: string): ParkedSession | undefined {
    return this.parked.get(key);
  }

  touch(key: string): void {
    this.armIdleTimer(key);
  }

  idleTimerActive(key: string): boolean {
    return this.idleTimers.has(key);
  }

  // (Re)start the key's idle clock. Only while a session is registered — a
  // late touch after teardown must not resurrect a timer for a session that
  // is gone.
  private armIdleTimer(key: string): void {
    this.clearIdleTimer(key);
    if (this.idleTimeoutMs <= 0) return;
    if (!this.sessions.has(key)) return;
    this.idleTimers.set(
      key,
      setTimeout(() => {
        this.onIdleTimeout(key);
      }, this.idleTimeoutMs),
    );
  }

  private clearIdleTimer(key: string): void {
    const timer = this.idleTimers.get(key);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.idleTimers.delete(key);
  }

  // Neither side was active for idleTimeoutMs: park. Runs off the timer
  // callback, so a failed park is logged, never thrown.
  private onIdleTimeout(key: string): void {
    this.idleTimers.delete(key);
    const entry = this.sessions.get(key);
    if (entry === undefined) return;
    entry.inFrame(() => {
      this.logger.info({ key, idleTimeoutMs: this.idleTimeoutMs }, 'agent_session.idle');
      void this.park(key, 'idle').catch((error: unknown) => {
        this.logger.error({ key, err: error }, 'agent_session.idle_park_failed');
      });
    });
  }

  // ── Watchers ────────────────────────────────────────────────────────────

  // A log line only: the anchor is written before the first prompt (`onSessionStarted`). A
  // runner that never calls it (a scripted fake) still has its id written here, fenced.
  private watchForInit(key: string, session: AgentSession): void {
    void session
      .initialized()
      .then(async (providerSessionId) => {
        if (providerSessionId === null) return;
        const entry = this.sessions.get(key);
        if (entry?.session !== session) return;
        const row = await this.store().get(key);
        if (row?.providerSessionId === providerSessionId) return;
        await this.writeQuietly(key, entry.lease, 'provider_session_id', { providerSessionId });
        this.logger.info({ key, providerSessionId }, 'agent_session.provider_session_id.persisted');
      })
      .catch((error: unknown) => {
        this.logger.warn({ key, error }, 'agent_session.init_watch_failed');
      });
  }

  // onClosed() is the ONLY channel that carries a terminal result here
  // (events() belongs to the relay). A genuine terminal goes to the owner
  // first — a CR's ticket records it and signals a spent cap — and then into
  // the row, where the budget raise on resume reads it. A 'cancelled' close
  // (close, park, shutdown) carries no result and records nothing.
  private watchForTerminal(key: string, session: AgentSession, hooks?: HostedSessionHooks): void {
    void session
      .onClosed()
      .then(async (cause) => {
        const result = cause.cause === 'terminal' ? cause.result : undefined;
        if (result !== undefined) await hooks?.onTerminal?.(result);
        const entry = this.sessions.get(key);
        if (entry?.session !== session || !this.dropIfSame(key, session)) return;
        void entry.recorder?.finish(session, result);
        // The anchor keeps the CUMULATIVE cost a budget-cap end reports — what `budgetFor`
        // raises the next cap by — not the drive's own slice (Decision 4).
        const costUsd = result?.sessionCostUsd ?? result?.totalCostUsd;
        await this.writeQuietly(key, entry.lease, 'result', {
          ...(result !== undefined && {
            costUsd: typeof costUsd === 'number' ? costUsd : null,
            lastResultSubtype: result.resultSubtype ?? null,
          }),
          status: 'ended',
        });
        await entry.lease.release();
      })
      .catch((error: unknown) => {
        this.logger.warn({ key, error }, 'agent_session.terminal_watch_failed');
        this.dropIfSame(key, session);
      });
  }

  // Remove the entry only if it still points at THIS session, so a close and
  // re-open for the same key is not clobbered by a late terminal event from
  // the previous session.
  private dropIfSame(key: string, session: AgentSession): boolean {
    const entry = this.sessions.get(key);
    if (entry?.session !== session) return false;
    this.sessions.delete(key);
    this.logger.info({ key, sessionId: session.id }, 'agent_session.terminated');
    return true;
  }

  // ── internals ───────────────────────────────────────────────────────────

  private require(key: string): SessionEntry {
    const entry = this.sessions.get(key);
    if (!entry) throw new NoSessionForTicketError(key);
    return entry;
  }

  // Close + unregister. Every path that ends a session (close, park) funnels
  // through here, so the idle clock is cleared exactly where the session goes.
  private async teardown(key: string): Promise<SessionEntry | undefined> {
    this.clearIdleTimer(key);
    const entry = this.sessions.get(key);
    if (!entry) return undefined;
    this.sessions.delete(key);
    await entry.session.close();
    // After the close, so the harness has flushed its record of the requests.
    void entry.recorder?.finish(entry.session);
    return entry;
  }

  // The lease was lost under a live session (another process took the key after a stall, or the
  // database went away past the grant): its leash has already killed the harness. The session is
  // dropped without a write — none would land — and the next open resumes from the anchor.
  private async onLeaseLost(key: string, session: AgentSession): Promise<void> {
    const entry = this.sessions.get(key);
    if (entry?.session !== session) return;
    this.logger.warn({ key, sessionId: session.id }, 'agent_session.lease_lost');
    await this.teardown(key);
    await entry.lease.release();
  }

  private async tellFeature(feature: string, key: string, why: SessionParkReason): Promise<void> {
    // A key's prefix names its feature; a handler registered under another
    // name is not this session's owner.
    if (featureOfSessionKey(key) !== feature) return;
    const handler = this.featureHandlers.get(feature);
    if (handler === undefined) return;
    try {
      await handler(key, why);
    } catch (error) {
      this.logger.warn({ key, why, error }, 'agent_session.feature_park_handler_failed');
    }
  }

  private store(): IHostedSessionStore {
    return this.injectedStore ?? findHostedSessionStore() ?? this.memory;
  }

  private leases(): ISessionLeaseStore {
    return this.leasing.leases?.() ?? getSessionLeaseStore();
  }

  private identity(): ProcessLeaseIdentity {
    return this.leasing.identity ?? processLeaseIdentity();
  }

  private timings(): SessionLeaseTimings {
    return this.leasing.timings ?? SESSION_LEASE_TIMINGS;
  }

  // A fenced anchor write that must land: a fenced one (the lease lost) or a failed one throws.
  private async writeAnchor(
    key: string,
    lease: SessionLeaseHolder,
    write: AnchorWrite,
  ): Promise<void> {
    const landed = await this.store().writeAnchor(key, lease.epoch, write);
    if (landed) return;
    this.logger.warn(
      { key, epoch: lease.epoch, fields: Object.keys(write) },
      'session.write_fenced',
    );
    throw new SessionLeaseLostError(key, lease.epoch, 'anchor write fenced');
  }

  // A fenced write on a session's way out: losing one costs resume fidelity or a recovery hint,
  // never the teardown, so it is logged, never thrown.
  private async writeQuietly(
    key: string,
    lease: SessionLeaseHolder,
    what: string,
    write: AnchorWrite,
  ): Promise<void> {
    try {
      const landed = await this.store().writeAnchor(key, lease.epoch, write);
      if (!landed) this.logger.warn({ key, what, epoch: lease.epoch }, 'session.write_fenced');
    } catch (error) {
      this.logger.warn({ key, what, error }, 'agent_session.row.write_failed');
    }
  }
}

// The tuple an open asks for: the agent, the harness, the model it asks for, the cwd.
function tupleOf(input: OpenHostedSessionInput): SessionTuple {
  return {
    agentId: input.agentId,
    harness: input.harness,
    model: input.params.model,
    cwd: input.params.cwd,
    lookOnly: false,
  };
}

// The relay's stream, each event shown to the recorder on its way through.
async function* observed(
  stream: AsyncIterable<SessionEventBody>,
  recorder: FeatureRunRecorder,
): AsyncIterable<SessionEventBody> {
  for await (const body of stream) {
    recorder.observe(body);
    yield body;
  }
}

// An owner's ids as a frame: a step's change request and record; a feature's session has none.
function ownerFrame(owner: RunOwner): { changeRequestId?: string; activityRecordId?: string } {
  return owner.kind === 'activity'
    ? { activityRecordId: owner.activityRecordId, changeRequestId: owner.changeRequestId }
    : {};
}

// A feature owner's names; a step's ids are the frame's (`ownerFrame`).
function ownerFields(owner: RunOwner): Record<string, string> {
  return owner.kind === 'activity' ? {} : { ownerFeature: owner.feature, ownerId: owner.id };
}

// ── The process's one host (consistent with the bridge's registry) ──────────
// Registered in `wireApiPorts()`; `setupRealtime` reads it to relay every
// owner's sessions, and the api's boot asks it to recover. Unset in a process
// that holds no sessions (the worker, most tests).

let _host: HostedSessions | undefined;

export function registerHostedSessions(host: HostedSessions): void {
  _host = host;
}

export function findHostedSessions(): HostedSessions | undefined {
  return _host;
}

export function resetHostedSessions(): void {
  _host = undefined;
}
