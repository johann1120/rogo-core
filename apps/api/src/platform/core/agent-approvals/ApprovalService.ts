// The approval service (_plans/change-request-agent-interface.md, 2.2–2.4, 2.6): an agent's gated
// call becomes a request; a person approves or rejects it; an approve runs the stored call once,
// through the tool's registered executor, on the state the request was made on.
//
// - `request`: stores the call and answers `needs_approval` with the link a person opens. A second
//   identical call (requester, tool, subject, args and facts) while the first is pending returns
//   the same request; anything different is a new request — nothing is merged.
// - `approve` (a person; the route checks that): claims the request atomically (`pending ->
//   claimed`, one winner, recording the person, `claimedAt` and a new execution id), runs the
//   executor and records the outcome:
//     `approved` + `{ code: 'done', output }`;
//     `failed` + `{ code: 'stale', expected, actual }` when the subject moved — nothing was done;
//     `failed` + `{ code: 'failed', message, effect?, refusal? }` when the call did not complete —
//       `effect` says what did, absent when nothing did; `refusal` the service's code, when the
//       executor named one.
//   A call that throws something the executor did not classify is asked `effectOf` before it is
//   recorded; when that cannot be answered either the request stays `claimed`, for recovery.
// - `reject` (a person), `withdraw` (the requester only): only while pending.
// - Approving, rejecting or withdrawing a request that is no longer pending changes nothing and
//   returns it as it stands (`changed: false`). A pending request past `expiresAt` is expired by
//   whichever decision first meets it.
// - `sweep` (a timer, and once at boot), one process at a time under the store's lease: expires
//   pending requests past `expiresAt`, and recovers claims older than `recoverAfterMs` — the
//   executor says by execution id whether the effect happened; it is recorded, or the call runs.
// - `onSettled` (_plans/mvp-rework/11-rogo-toolsets.md, A3): told once for each request that this
//   process moves to a final status — approved, failed, rejected, withdrawn, expired — whoever
//   decided it and wherever (an act's card, the approval page, expiry, recovery). The store's
//   conditional writes give a transition one winner, so a request is told once. A conversation's
//   card hears its outcome from here.
// - `awaitDecision` (A2): waits for a request's final status, up to `maxMs` — told in process by
//   the same transitions, and read from the store every `decisionPollMs` for a decision made in
//   another process. Past `maxMs` it answers the request as it then stands.

import { randomUUID } from 'node:crypto';

import {
  type ApprovalRequestWire,
  type NeedsApprovalResult,
  parseViaActorId,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ActionVia } from '../../../shared/core/domain/action-audit.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import type {
  ApprovalReference,
  ApprovalRequest,
  ApprovalRequestFilter,
  ApprovalRequests,
  ApprovalResult,
  ApprovalStatus,
  ApprovalSubject,
} from './ApprovalRequests.port.js';
import {
  type ApprovalEffect,
  ApprovalExecutionError,
  type ApprovalExecutor,
  type ApprovalExecutorRegistry,
  ApprovalStaleError,
  approvalExecutors,
  canonicalJson,
} from './executors.js';

const RECOVERY = Viewer.rogo('an approved act a restart interrupted is carried out');

const DEFAULT_TTL_MS = 24 * 60 * 60_000;
const DEFAULT_RECOVER_AFTER_MS = 5 * 60_000;
const DEFAULT_LEASE_MS = 5 * 60_000;
const RECOVER_BATCH = 50;
const DEFAULT_DECISION_POLL_MS = 5000;

// The statuses no decision changes any more.
const FINAL: ReadonlySet<ApprovalStatus> = new Set([
  'approved',
  'failed',
  'rejected',
  'withdrawn',
  'expired',
]);

export function isSettled(request: Pick<ApprovalRequest, 'status'>): boolean {
  return FINAL.has(request.status);
}

// Told once for each request that reached its final status in this process.
export type SettledListener = (request: ApprovalRequest) => void | Promise<void>;

export class ApprovalNotFoundError extends Error {
  constructor(readonly requestId: string) {
    super(`No approval request ${requestId}.`);
    this.name = 'ApprovalNotFoundError';
  }
}

// Only the requester withdraws its request.
export class ApprovalForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApprovalForbiddenError';
  }
}

// No executor is registered for the tool: nothing could run it, so nothing is stored or claimed.
export class ApprovalUnknownToolError extends Error {
  constructor(readonly tool: string) {
    super(`No approval executor is registered for '${tool}'.`);
    this.name = 'ApprovalUnknownToolError';
  }
}

// A gated call, as the agent interface hands it over.
export interface ApprovalCall {
  readonly subject: ApprovalSubject;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly facts: Record<string, unknown>;
  readonly reason: string;
  readonly requestedBy: string;
  // How a person through a model filed it (11-rogo-toolsets, A2); outside the dedupe key.
  readonly via?: ActionVia | null;
  // Overrides the service's time to live for this request.
  readonly ttlMs?: number;
}

export interface ApprovalRequested {
  // What the tool answers the agent.
  readonly result: NeedsApprovalResult;
  readonly request: ApprovalRequest;
  // False when an identical pending request was returned.
  readonly created: boolean;
}

export interface ApprovalDecision {
  readonly request: ApprovalRequest;
  // False when the request was already decided (or another caller won the race).
  readonly changed: boolean;
}

export interface ApprovalSweepResult {
  readonly expired: number;
  readonly recovered: number;
}

export interface ApprovalServiceOptions {
  readonly store: ApprovalRequests;
  // Where a person opens a request: `<WEB_ORIGIN>/approvals/<id>`.
  readonly linkOf: (id: string) => string;
  // This process, for the sweep's lease.
  readonly holder: string;
  // Default: the process's registry (`registerApprovalExecutor`).
  readonly executors?: ApprovalExecutorRegistry;
  // How long a request waits for a person; default 24 h.
  readonly ttlMs?: number;
  // How old a claim must be before the sweep treats it as interrupted; default 5 min (an execution takes seconds).
  readonly recoverAfterMs?: number;
  readonly leaseMs?: number;
  // How often `awaitDecision` reads the store for a decision made in another process; default 5 s.
  readonly decisionPollMs?: number;
  readonly now?: () => Date;
  readonly newId?: () => string;
  readonly logger?: Pick<Logger, 'info' | 'warn'>;
}

// The dedupe key of a call: sha256 over its requester, tool, subject, args and facts, canonical.
export function approvalDedupeKey(
  call: Pick<ApprovalCall, 'requestedBy' | 'tool' | 'subject' | 'args' | 'facts'>,
): string {
  const text = canonicalJson({
    requestedBy: call.requestedBy,
    tool: call.tool,
    subject: { kind: call.subject.kind, id: call.subject.id },
    args: call.args,
    facts: call.facts,
  });
  return sha256(text);
}

// Keep the whole subject, including colons and pipes. Reserved but malformed via ids are never
// treated as a raw person's subject, and a System has no person behind its request.
export function approvalRequesterSub(id: string): string | null {
  if (id === '' || id.startsWith('system:')) return null;
  const via = parseViaActorId(id);
  if (via !== null) return via.sub;
  return id.startsWith('via:') ? null : id;
}

export class ApprovalService {
  private readonly store: ApprovalRequests;
  private readonly executors: ApprovalExecutorRegistry;
  private readonly linkOf: (id: string) => string;
  private readonly holder: string;
  private readonly ttlMs: number;
  private readonly recoverAfterMs: number;
  private readonly leaseMs: number;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly logger: Pick<Logger, 'info' | 'warn'> | undefined;
  private readonly decisionPollMs: number;
  private readonly listeners = new Set<SettledListener>();
  // The waits on a request's final status, by request id.
  private readonly waiters = new Map<string, Set<(request: ApprovalRequest) => void>>();

  constructor(options: ApprovalServiceOptions) {
    this.store = options.store;
    this.executors = options.executors ?? approvalExecutors();
    this.linkOf = options.linkOf;
    this.holder = options.holder;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.recoverAfterMs = options.recoverAfterMs ?? DEFAULT_RECOVER_AFTER_MS;
    this.leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? (() => randomUUID());
    this.logger = options.logger;
    this.decisionPollMs = options.decisionPollMs ?? DEFAULT_DECISION_POLL_MS;
  }

  // Told once per request this process moves to a final status. Returns the unsubscribe.
  onSettled(listener: SettledListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // The request once it reaches a final status, or as it stands after `maxMs` (still pending, or
  // claimed while its call runs). Null when there is no such request.
  async awaitDecision(id: string, opts: { maxMs: number }): Promise<ApprovalRequest | null> {
    const first = await this.store.byId(id);
    if (first === null || isSettled(first) || opts.maxMs <= 0) return first;
    return new Promise<ApprovalRequest | null>((resolve) => {
      let done = false;
      const waiters = this.waiters.get(id) ?? new Set<(request: ApprovalRequest) => void>();
      this.waiters.set(id, waiters);
      const finish = (request: ApprovalRequest | null): void => {
        if (done) return;
        done = true;
        clearTimeout(cap);
        clearInterval(poll);
        waiters.delete(told);
        if (waiters.size === 0) this.waiters.delete(id);
        resolve(request);
      };
      const told = (request: ApprovalRequest): void => {
        finish(request);
      };
      waiters.add(told);
      const cap = setTimeout(() => {
        void this.store.byId(id).then(finish, (error: unknown) => {
          this.logger?.warn({ err: error, requestId: id }, 'agent_approvals.wait.read_failed');
          finish(first);
        });
      }, opts.maxMs);
      // Another process's decision: read the store now and then. An unreadable read is logged on
      // the change, with the count (run-logging 14.3, "Repeats"): the first failure, then the
      // recovery.
      let failedReads = 0;
      const poll = setInterval(() => {
        void this.store.byId(id).then(
          (now) => {
            if (failedReads > 0) {
              this.logger?.info({ requestId: id, failedReads }, 'agent_approvals.poll.recovered');
              failedReads = 0;
            }
            if (now !== null && isSettled(now)) finish(now);
          },
          (error: unknown) => {
            // Unreadable this time: the next read, or the cap.
            failedReads += 1;
            if (failedReads === 1) {
              this.logger?.warn({ err: error, requestId: id }, 'agent_approvals.poll.failed');
            }
          },
        );
      }, this.decisionPollMs);
      cap.unref();
      poll.unref();
    });
  }

  // A request this process just moved to its final status: its waits are answered and every
  // listener told, once. A listener's failure is logged and never undoes the decision.
  private settled(request: ApprovalRequest): void {
    if (!isSettled(request)) return;
    // A Set iterated while each waiter removes itself visits every one once.
    for (const resolve of this.waiters.get(request.id) ?? []) resolve(request);
    for (const listener of this.listeners) {
      void Promise.resolve()
        .then(() => listener(request))
        .catch((error: unknown) => {
          this.logger?.warn(
            { err: error, requestId: request.id },
            'agent_approvals.settled.failed',
          );
        });
    }
  }

  async request(call: ApprovalCall): Promise<ApprovalRequested> {
    const executor = this.executorOf(call.tool);
    const at = this.now();
    const { request, created } = await this.store.createOrFindPending({
      id: this.newId(),
      subject: { kind: call.subject.kind, id: call.subject.id },
      tool: call.tool,
      args: call.args,
      facts: call.facts,
      reason: call.reason,
      requestedBy: call.requestedBy,
      requestedBySub: approvalRequesterSub(call.requestedBy),
      ...(call.via !== undefined && call.via !== null && { via: call.via }),
      dedupeKey: approvalDedupeKey(call),
      expiresAt: new Date(at.getTime() + (call.ttlMs ?? this.ttlMs)),
      at,
    });
    if (created) {
      this.logger?.info(
        { requestId: request.id, tool: request.tool, subject: request.subject },
        'agent_approvals.requested',
      );
    }
    return {
      result: {
        status: 'needs_approval',
        requestId: request.id,
        summary: executor.describe(request),
        approveUrl: this.linkOf(request.id),
      },
      request,
      created,
    };
  }

  get(id: string): Promise<ApprovalRequest | null> {
    return this.store.byId(id);
  }

  references(filter: ApprovalRequestFilter): Promise<ApprovalReference[]> {
    return this.store.references(filter);
  }

  list(filter: ApprovalRequestFilter): Promise<ApprovalRequest[]> {
    return this.store.list(filter);
  }

  // The request as `GET /api/agent-approvals/:id` returns it.
  view(request: ApprovalRequest): ApprovalRequestWire {
    const executor = this.executors.get(request.tool);
    return {
      id: request.id,
      subject: request.subject,
      tool: request.tool,
      toolSays: executor === undefined ? request.tool : executor.describe(request),
      approveUrl: this.linkOf(request.id),
      args: request.args,
      facts: request.facts,
      reason: request.reason,
      requestedBy: request.requestedBy,
      status: request.status,
      decidedBy: request.decidedBy,
      decidedAt: request.decidedAt?.toISOString() ?? null,
      claimedAt: request.claimedAt?.toISOString() ?? null,
      executionId: request.executionId,
      result: request.result,
      expiresAt: request.expiresAt.toISOString(),
      createdAt: request.createdAt.toISOString(),
    };
  }

  // A person approves: claim, run once, record. See the header for the outcomes.
  async approve(id: string, personId: string, viewer: Viewer): Promise<ApprovalDecision> {
    const current = await this.pendingOrOutcome(id);
    if ('decided' in current) return current.decided;
    const executor = this.executorOf(current.request.tool);
    const executionId = this.newId();
    const claimed = await this.store.claim(id, {
      decidedBy: personId,
      executionId,
      at: this.now(),
    });
    if (claimed === null) return { request: await this.reread(id), changed: false };
    this.logger?.info(
      { requestId: id, tool: claimed.tool, executionId, approvedBy: personId },
      'agent_approvals.claimed',
    );
    return { request: await this.execute(claimed, executor, false, viewer), changed: true };
  }

  async reject(id: string, personId: string): Promise<ApprovalDecision> {
    return this.decide(id, 'rejected', personId);
  }

  // The requester takes its own pending request back (the facts changed). Another caller is
  // refused; a request no longer pending is returned unchanged.
  async withdraw(id: string, requesterId: string): Promise<ApprovalDecision> {
    const request = await this.store.byId(id);
    if (request === null) throw new ApprovalNotFoundError(id);
    const sub = approvalRequesterSub(requesterId);
    const owns = requesterId.startsWith('system:')
      ? request.requestedBy === requesterId
      : sub !== null &&
        request.requestedBySub === sub &&
        approvalRequesterSub(request.requestedBy) === sub;
    if (!owns) {
      throw new ApprovalForbiddenError('Only the requester withdraws a request.');
    }
    return this.decide(id, 'withdrawn', sub ?? requesterId, [
      ...new Set([requesterId, request.requestedBy]),
    ]);
  }

  // Pending requests past `expiresAt` become `expired`; how many did.
  async expireDue(): Promise<number> {
    const expired = await this.store.expireDue(this.now());
    for (const request of expired) {
      this.logger?.info({ requestId: request.id, tool: request.tool }, 'agent_approvals.expired');
      this.settled(request);
    }
    return expired.length;
  }

  // Claims older than `olderThanMs` (default `recoverAfterMs`) are interrupted executions: each is
  // re-claimed by its `claimedAt` (one recoverer), the executor says whether its effect happened,
  // and it is recorded, or the call runs with the same execution id. A tool with no executor in
  // this process is left claimed. How many were recorded.
  async recover(olderThanMs = this.recoverAfterMs): Promise<number> {
    const at = this.now();
    const claims = await this.store.claimedBefore(
      new Date(at.getTime() - olderThanMs),
      RECOVER_BATCH,
    );
    let recovered = 0;
    for (const claim of claims) {
      try {
        if (await this.recoverOne(claim, at)) recovered += 1;
      } catch (error: unknown) {
        this.logger?.warn(
          { err: error, requestId: claim.id, executionId: claim.executionId },
          'agent_approvals.recover.failed',
        );
      }
    }
    return recovered;
  }

  // One pass of expiry and recovery, under the lease; null when another process holds it.
  async sweep(): Promise<ApprovalSweepResult | null> {
    if (!(await this.store.takeLease(this.holder, this.leaseMs))) return null;
    try {
      const expired = await this.expireDue();
      const recovered = await this.recover();
      return { expired, recovered };
    } finally {
      await this.store.releaseLease(this.holder);
    }
  }

  private async recoverOne(claim: ApprovalRequest, at: Date): Promise<boolean> {
    const executor = this.executors.get(claim.tool);
    if (executor === undefined) {
      this.logger?.warn(
        { requestId: claim.id, tool: claim.tool },
        'agent_approvals.recover.no_executor',
      );
      return false;
    }
    if (claim.claimedAt === null || claim.executionId === null || claim.decidedBy === null) {
      return false;
    }
    const mine = await this.store.reclaim(claim.id, claim.claimedAt, at);
    if (mine === null) return false;
    const execution = this.executionOf(mine);
    const effect = await executor.effectOf(execution);
    this.logger?.info(
      { requestId: mine.id, executionId: execution.executionId, effect: effect.status },
      'agent_approvals.recovering',
    );
    switch (effect.status) {
      case 'done': {
        await this.finish(mine, 'approved', {
          code: 'done',
          message: `Done: ${executor.describe(mine)}`,
          output: effect.output,
          recovered: true,
        });
        return true;
      }
      case 'partial': {
        await this.finish(mine, 'failed', {
          code: 'failed',
          message: effect.message,
          effect: effect.effect,
          recovered: true,
        });
        return true;
      }
      case 'not_done': {
        const after = await this.execute(mine, executor, true, RECOVERY);
        return after.status !== 'claimed';
      }
    }
  }

  // Runs a claimed request's call and records the outcome; returns the request as it then stands.
  private async execute(
    claimed: ApprovalRequest,
    executor: ApprovalExecutor,
    recovered: boolean,
    viewer: Viewer,
  ): Promise<ApprovalRequest> {
    const execution = this.executionOf(claimed);
    const flag = recovered ? { recovered: true } : {};
    let output: unknown;
    try {
      output = await executor.run(execution, viewer);
    } catch (error: unknown) {
      this.noteRefused(claimed, error);
      if (error instanceof ApprovalStaleError) {
        return this.finish(claimed, 'failed', {
          code: 'stale',
          message: error.message,
          expected: error.expected,
          actual: error.actual,
          ...flag,
        });
      }
      if (error instanceof ApprovalExecutionError) {
        return this.finish(claimed, 'failed', {
          code: 'failed',
          message: error.message,
          ...(error.effect === undefined ? {} : { effect: error.effect }),
          ...(error.code === undefined ? {} : { refusal: error.code }),
          ...flag,
        });
      }
      return this.unclassified(claimed, executor, error, flag);
    }
    return this.finish(claimed, 'approved', {
      code: 'done',
      message: `Done: ${executor.describe(claimed)}`,
      output,
      ...flag,
    });
  }

  // Refused at act time: nothing was done, the request fails saying why (run-logging 14.3).
  private noteRefused(claimed: ApprovalRequest, error: unknown): void {
    if (!(error instanceof ApprovalStaleError || error instanceof ApprovalExecutionError)) return;
    this.logger?.warn(
      {
        err: error,
        requestId: claimed.id,
        executionId: claimed.executionId,
        tool: claimed.tool,
        code: error instanceof ApprovalStaleError ? 'stale' : 'failed',
      },
      'agent_approvals.run.refused',
    );
  }

  // The call threw something the executor did not classify: ask whether its effect happened. If
  // that cannot be answered either, the request stays claimed for recovery.
  private async unclassified(
    claimed: ApprovalRequest,
    executor: ApprovalExecutor,
    error: unknown,
    flag: { recovered?: boolean },
  ): Promise<ApprovalRequest> {
    this.logger?.warn(
      { err: error, requestId: claimed.id, executionId: claimed.executionId },
      'agent_approvals.run.threw',
    );
    let effect: ApprovalEffect;
    try {
      effect = await executor.effectOf(this.executionOf(claimed));
    } catch (checkError: unknown) {
      this.logger?.warn(
        { err: checkError, requestId: claimed.id },
        'agent_approvals.effect_check.failed',
      );
      return this.reread(claimed.id);
    }
    switch (effect.status) {
      case 'done': {
        return this.finish(claimed, 'approved', {
          code: 'done',
          message: `Done: ${executor.describe(claimed)}`,
          output: effect.output,
          ...flag,
        });
      }
      case 'partial': {
        return this.finish(claimed, 'failed', {
          code: 'failed',
          message: `${errorMessage(error)} — ${effect.message}`,
          effect: effect.effect,
          ...flag,
        });
      }
      case 'not_done': {
        return this.finish(claimed, 'failed', {
          code: 'failed',
          message: errorMessage(error),
          ...flag,
        });
      }
    }
  }

  private async finish(
    claimed: ApprovalRequest,
    status: 'approved' | 'failed',
    result: ApprovalResult,
  ): Promise<ApprovalRequest> {
    const executionId = claimed.executionId ?? '';
    const finished = await this.store.finish(claimed.id, executionId, {
      status,
      result,
      at: this.now(),
    });
    this.logger?.info(
      { requestId: claimed.id, executionId, status, code: result.code },
      'agent_approvals.finished',
    );
    if (finished === null) return this.reread(claimed.id);
    this.settled(finished);
    return finished;
  }

  private async decide(
    id: string,
    to: 'rejected' | 'withdrawn',
    by: string,
    requesterIds?: readonly string[],
  ): Promise<ApprovalDecision> {
    const current = await this.pendingOrOutcome(id);
    if ('decided' in current) return current.decided;
    const decided = await this.store.decidePending(id, to, by, this.now(), requesterIds);
    if (decided === null) return { request: await this.reread(id), changed: false };
    this.logger?.info({ requestId: id, status: to, by }, 'agent_approvals.decided');
    this.settled(decided);
    return { request: decided, changed: true };
  }

  // The request when it is pending and live; otherwise its outcome as it stands (expiring it
  // first when its time is up).
  private async pendingOrOutcome(
    id: string,
  ): Promise<{ request: ApprovalRequest } | { decided: ApprovalDecision }> {
    const request = await this.store.byId(id);
    if (request === null) throw new ApprovalNotFoundError(id);
    if (request.status !== 'pending') return { decided: { request, changed: false } };
    if (request.expiresAt.getTime() <= this.now().getTime()) {
      for (const expired of await this.store.expireDue(this.now(), id)) this.settled(expired);
      return { decided: { request: await this.reread(id), changed: false } };
    }
    return { request };
  }

  private executorOf(tool: string): ApprovalExecutor {
    const executor = this.executors.get(tool);
    if (executor === undefined) throw new ApprovalUnknownToolError(tool);
    return executor;
  }

  private executionOf(request: ApprovalRequest): {
    request: ApprovalRequest;
    executionId: string;
    approvedBy: string;
  } {
    return {
      request,
      executionId: request.executionId ?? '',
      approvedBy: request.decidedBy ?? '',
    };
  }

  private async reread(id: string): Promise<ApprovalRequest> {
    const request = await this.store.byId(id);
    if (request === null) throw new ApprovalNotFoundError(id);
    return request;
  }
}

let _service: ApprovalService | undefined;

export function registerApprovalService(service: ApprovalService): void {
  _service = service;
}

export function getApprovalService(): ApprovalService {
  if (!_service) throw new Error('ApprovalService not wired. Call wireApiPorts() first.');
  return _service;
}

export function resetApprovalService(): void {
  _service = undefined;
}
