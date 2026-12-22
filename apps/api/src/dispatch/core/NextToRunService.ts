// `next_to_run`'s service (_plans/dispatcher-keeps-work-moving.md, Phase 2): the reads, the lock,
// the history and the acts around the pure decision (`next-to-run.ts`).
//
// One code path for both modes (2.6): read answers what it would do; act re-runs the read and
// sends the chosen act. One lock owner: `run` (the public entry point — a tool, a route) takes the
// customer's acting lock for an act; `runLocked` is for a Dispatcher pass that holds it already (a
// second take of the same advisory key would answer null, `acting-lock.ts`).
//
// Before deciding it reads the change request's history (2.7): a redo already made for this landed
// head is never made again (its claim key is the once-per-head key, `redoKeyOf`); at most
// `dispatcher.maxRedosPerChangeRequest` redos, then a person; an act that did not move it (the same
// hold came back) is not repeated — it escalates; a refused act is asked again on the next pass;
// each act's allowance per spell is `dispatcher.nextToRun.triesPerSpell`. Every act is claimed in the history before
// it is sent (2.1) and settled after; the Dispatcher's own act row (`dispatch.actions`, the kind
// its counters read) is written as for the acts it already had.

import { errorMessage } from '@rogo/api-schemas/primitives';
import {
  NEXT_TO_RUN_HISTORY_READ,
  NEXT_TO_RUN_READ_DEDUPE_MS,
  NEXT_TO_RUN_TRIES_PER_SPELL,
} from '../../platform/core/domain/settings/dispatcher.js';
import { withRunContext } from '../../run-context.js';
import type { Viewer } from '../../shared/core/domain/access-scope.js';
import { actorFromId } from '../../shared/core/domain/actor.js';
import { AlreadyStartedError } from '../../shared/core/domain/errors.js';
import {
  StartRefusedError,
  type WorkItemChangeRequests,
} from '../../work-tracking/core/ports/WorkItemChangeRequests.port.js';
import type { ActLog, PerCrBound } from './act.js';
import {
  type DispatchChangeRequest,
  type DispatchFacts,
  repositorySettingsOf,
} from './facts/facts.js';
import { type NextDecision, nextToRunDecisions, rootOf, sendable } from './next-to-run.js';
import {
  ActionClaimedError,
  type HistoryEntry,
  type IActionHistory,
} from './ports/ActionHistory.port.js';
import type {
  ControlSent,
  IDispatcherControl,
  RefusalDetail,
} from './ports/DispatcherControl.port.js';
import type { IDispatchStore } from './ports/DispatchStore.port.js';
import type {
  INextToRun,
  NextAction,
  NextCandidate,
  NextToRunOptions,
  NextToRunResult,
} from './ports/NextToRun.port.js';
import type { Held } from './rules/next.js';

const SERVICE = 'next_to_run' as const;
// How many times one act is tried for one change request in one spell (a pause, a stop, a ready
// draft) before a person decides.
export const SLOTS_PER_SPELL = NEXT_TO_RUN_TRIES_PER_SPELL.default;
// A read-mode answer the same as the last one recorded within this window is not recorded again.
// The settings it reads at each run (`dispatcher.nextToRun.*`).
export interface NextToRunLimits {
  readonly triesPerSpell: number;
  readonly readDedupeMs: number;
  readonly historyRead: number;
}

const DEFAULT_LIMITS: NextToRunLimits = {
  triesPerSpell: NEXT_TO_RUN_TRIES_PER_SPELL.default,
  readDedupeMs: NEXT_TO_RUN_READ_DEDUPE_MS.default,
  historyRead: NEXT_TO_RUN_HISTORY_READ.default,
};

export interface NextToRunDeps {
  // `dispatcher.nextToRun.*`, read at each run; absent: their defaults.
  limits?: () => Promise<NextToRunLimits>;
  // The customer's facts as a pass reads them, and what holds acting (`heldOf`).
  facts: (
    customerId: string,
    viewer: Viewer,
  ) => Promise<{ facts: DispatchFacts; held: Held | null }>;
  store: Pick<
    IDispatchStore,
    'dispatcherPauses' | 'recordAction' | 'actionsSince' | 'recordDispatcherResume'
  >;
  history: IActionHistory;
  control: Pick<IDispatcherControl, 'release' | 'redoDesign' | 'resume'>;
  starter: Pick<WorkItemChangeRequests, 'startLinked'>;
  withActingLock: <T>(customerId: string, act: () => Promise<T>) => Promise<T | null>;
  customerOf: (changeRequestId: string, viewer: Viewer) => Promise<string>;
  // `dispatcher.maxRedosPerChangeRequest`, frozen per change request.
  maxRedos: PerCrBound;
  now: () => Date;
  log?: ActLog;
}

type Acted = NonNullable<NextToRunResult['acted']>;

// The hold a decision answers, as a key: the same key after an act means the act did not move it.
function holdKeyOf(decision: NextDecision): string {
  const blockers = decision.blockers
    .map((b) => ('changeRequestId' in b ? `${b.kind}:${b.changeRequestId}` : b.kind))
    .toSorted((a, b) => a.localeCompare(b))
    .join(',');
  return `${decision.state}|${decision.action.kind}|${blockers}`;
}

function reasonOf(error: unknown): string {
  return errorMessage(error).slice(0, 600);
}

async function boundFor(bound: PerCrBound, changeRequestId: string): Promise<number> {
  return typeof bound === 'number' ? bound : bound(changeRequestId);
}

export class NextToRunService implements INextToRun {
  private limits: NextToRunLimits = DEFAULT_LIMITS;

  constructor(private readonly deps: NextToRunDeps) {}

  customerOf(changeRequestId: string, viewer: Viewer): Promise<string> {
    return this.deps.customerOf(changeRequestId, viewer);
  }

  async run(
    customerId: string,
    options: NextToRunOptions,
    viewer: Viewer,
  ): Promise<NextToRunResult> {
    if (options.mode === 'read') return this.runLocked(customerId, options, viewer);
    const locked = await this.deps.withActingLock(customerId, () =>
      this.runLocked(customerId, options, viewer),
    );
    if (locked !== null) return locked;
    const read = await this.runLocked(customerId, { ...options, mode: 'read' }, viewer);
    return {
      ...read,
      mode: 'act',
      heldBy: 'lock_busy',
      summary: `${read.summary} (nothing sent: another evaluation holds the customer's acting lock)`,
    };
  }

  // The internal entry point: the caller holds the customer's acting lock already (an act), or
  // needs none (a read). `given`: the facts and hold a pass read already.
  async runLocked(
    customerId: string,
    options: NextToRunOptions,
    viewer: Viewer,
    given?: { facts: DispatchFacts; held: Held | null },
  ): Promise<NextToRunResult> {
    this.limits = (await this.deps.limits?.()) ?? DEFAULT_LIMITS;
    const { facts, held } = given ?? (await this.deps.facts(customerId, viewer));
    const live = await this.deps.store.dispatcherPauses(customerId);
    const decisions = nextToRunDecisions(facts, live);
    if (options.mode === 'act') await this.noteWhatCameNext(customerId, decisions);
    const histories = new Map(
      await Promise.all(
        decisions.map(
          async (d) =>
            [
              d.changeRequestId,
              await this.deps.history.of(d.changeRequestId, { limit: this.limits.historyRead }),
            ] as const,
        ),
      ),
    );
    const everything = await this.deps.store.actionsSince(customerId, new Date(0));
    const candidates: NextCandidate[] = [];
    for (const decision of decisions) {
      const history = histories.get(decision.changeRequestId) ?? [];
      candidates.push(
        await this.withHistory(decision, history, live, facts, { redos: everything }),
      );
    }
    const chosen = this.choose(candidates, options.approvedBy ?? null);
    const awaitingApproval = this.awaitingApproval(candidates);
    const heldBy = options.mode === 'act' ? actingHeld(held, chosen) : null;
    let acted: Acted | null = null;
    if (options.mode === 'act' && chosen !== null && heldBy === null) {
      const cr = facts.changeRequests.find((c) => c.ref.id === chosen.changeRequestId);
      if (cr !== undefined) acted = await this.act(facts, cr, chosen, live, options, viewer);
    }
    await this.recordAnswers(customerId, candidates, chosen, options);
    return {
      customerId,
      mode: options.mode,
      candidates,
      chosen: chosen?.changeRequestId ?? null,
      awaitingApproval: awaitingApproval?.changeRequestId ?? null,
      summary: summaryOf(candidates, chosen, acted, heldBy, options.mode),
      acted,
      heldBy,
    };
  }

  // What came of its earlier acts (2.7): an entry whose change request is no longer held moved it;
  // one whose hold is the same as before did not.
  private async noteWhatCameNext(
    customerId: string,
    decisions: readonly NextDecision[],
  ): Promise<void> {
    const byId = new Map(decisions.map((d) => [d.changeRequestId, d]));
    for (const entry of await this.deps.history.unnoted(customerId, SERVICE)) {
      const now = byId.get(entry.changeRequestId);
      const same = now !== undefined && entry.detail['holdKey'] === holdKeyOf(now);
      await this.deps.history.noteNext(entry.changeRequestId, SERVICE, same ? 'same' : 'moved');
    }
  }

  // The decision with what its history says: an act that did not move it, or past its allowance,
  // is not sent again — it escalates instead. A refused act is asked again on the next pass.
  private async withHistory(
    decision: NextDecision,
    history: readonly HistoryEntry[],
    live: Awaited<ReturnType<IDispatchStore['dispatcherPauses']>>,
    facts: DispatchFacts,
    log: {
      redos: Awaited<ReturnType<IDispatchStore['actionsSince']>>;
    },
  ): Promise<NextCandidate> {
    const base: NextCandidate = { ...decision, history };
    const { action } = decision;
    if (!sendable(decision)) return base;
    const id = decision.changeRequestId;
    const lastAct = history.find((e) => e.mode === 'act' && e.outcome === 'done');
    if (lastAct?.action === action.kind && lastAct.next === 'same') {
      return this.escalated(
        base,
        `its ${action.kind} was sent and the same hold came back`,
        'read its history and decide by hand',
      );
    }
    if (action.kind === 'redo') {
      const claimed = history.some((e) => e.claimKey === claimKeyBase(decision, live, facts));
      const made =
        log.redos.filter(
          (a) => a.kind === 'redo' && a.changeRequestId === id && a.outcome === 'done',
        ).length + history.filter((e) => e.action === 'redo' && e.outcome === 'done').length;
      if (claimed) {
        return this.escalated(
          base,
          'its redo for this landed head was made already',
          'decide whether to redo it again',
        );
      }
      if (made >= (await boundFor(this.deps.maxRedos, id))) {
        return this.escalated(
          base,
          'its redos reached `dispatcher.maxRedosPerChangeRequest`',
          'redo it by hand or let it run on',
        );
      }
      return base;
    }
    const prefix = claimKeyBase(decision, live, facts);
    const used = history.filter((e) => e.claimKey?.startsWith(prefix) === true).length;
    if (used >= this.limits.triesPerSpell) {
      return this.escalated(
        base,
        `its ${action.kind} was tried ${String(used)} times`,
        'read its history and decide by hand',
      );
    }
    return base;
  }

  private escalated(base: NextCandidate, why: string, personAction: string): NextCandidate {
    return {
      ...base,
      action: { kind: 'escalate', why, personAction },
      approvalNeeded: false,
      why: `${why} — ${personAction}`,
    };
  }

  // The first root whose act may be sent alone: a `follow` leads to its root. With a person's
  // approval, when none may, the first root whose act waits on one.
  private choose(
    candidates: readonly NextCandidate[],
    approvedBy: string | null,
  ): NextCandidate | null {
    for (const candidate of candidates) {
      const root = rootOf(candidates, candidate.changeRequestId);
      if (root === null) continue;
      const full = candidates.find((c) => c.changeRequestId === root.changeRequestId);
      if (full !== undefined && sendable(full)) return full;
    }
    return approvedBy === null ? null : this.awaitingApproval(candidates);
  }

  private awaitingApproval(candidates: readonly NextCandidate[]): NextCandidate | null {
    return candidates.find((c) => c.approvalNeeded && c.action.kind === 'redo') ?? null;
  }

  // Claim, send, settle — and the Dispatcher's own act row, as for its other acts.
  private async act(
    facts: DispatchFacts,
    cr: DispatchChangeRequest,
    chosen: NextCandidate,
    live: Awaited<ReturnType<IDispatchStore['dispatcherPauses']>>,
    options: NextToRunOptions,
    viewer: Viewer,
  ): Promise<Acted | null> {
    const { action } = chosen;
    const base = claimKeyBase(chosen, live, facts);
    const slot =
      action.kind === 'redo'
        ? ''
        : `:${String(chosen.history.filter((e) => e.claimKey?.startsWith(base) === true).length)}`;
    let claim: HistoryEntry;
    try {
      claim = await this.deps.history.claim({
        customerId: facts.customerId,
        changeRequestId: cr.ref.id,
        service: SERVICE,
        mode: 'act',
        action: action.kind,
        reason:
          options.approvedBy == null
            ? chosen.why
            : `${chosen.why} (approved by ${options.approvedBy})`,
        by: options.by,
        claimKey: `${base}${slot}`,
        detail: detailOf(chosen),
      });
    } catch (error) {
      // Another caller claimed the same act: it sends it, not this one.
      if (error instanceof ActionClaimedError) return null;
      this.deps.log?.error('dispatch.act.failed', { kind: action.kind, err: error });
      return {
        changeRequestId: cr.ref.id,
        action: action.kind,
        outcome: 'failed',
        reason: `not claimed: ${reasonOf(error)}`,
      };
    }
    let outcome: Acted;
    let detail: RefusalDetail | undefined;
    try {
      const sent = await this.send(facts, cr, action, options, viewer);
      if (!sent.sent) detail = sent.detail;
      outcome = sent.sent
        ? {
            changeRequestId: cr.ref.id,
            action: action.kind,
            outcome: 'done',
            reason: doneReason(action, options.approvedBy ?? null),
          }
        : {
            changeRequestId: cr.ref.id,
            action: action.kind,
            outcome: 'refused',
            reason: sent.refused,
          };
      if (sent.sent && action.kind === 'resume')
        await this.deps.store.recordDispatcherResume(cr.ref.id);
      if (!sent.sent && sent.notPaused === true)
        await this.deps.store.recordDispatcherResume(cr.ref.id);
    } catch (error) {
      this.deps.log?.error('dispatch.act.failed', { kind: action.kind, err: error });
      outcome = {
        changeRequestId: cr.ref.id,
        action: action.kind,
        outcome: 'failed',
        reason: reasonOf(error),
      };
    }
    try {
      await this.deps.history.settle(claim.id, outcome.outcome, outcome.reason);
    } catch (error) {
      // The claim stays `pending`: never sent again, and the outcome is still reported.
      this.deps.log?.error('dispatch.action.settle_failed', {
        actionId: claim.id,
        outcome: outcome.outcome,
        err: error,
      });
    }
    await this.recorded(facts, cr, action, outcome, detail, options);
    return outcome;
  }

  // The Dispatcher's act row and its log line, the refusal's detail whole on both; a release
  // waiting for a score nothing will produce is an error, said as one.
  private async recorded(
    facts: DispatchFacts,
    cr: DispatchChangeRequest,
    action: NextAction,
    outcome: Acted,
    detail: RefusalDetail | undefined,
    options: NextToRunOptions,
  ): Promise<void> {
    if (action.kind !== 'follow' && action.kind !== 'wait' && action.kind !== 'escalate') {
      await this.deps.store.recordAction({
        customerId: facts.customerId,
        kind: action.kind,
        changeRequestId: cr.ref.id,
        workItemId: cr.ref.workItemId,
        outcome: outcome.outcome,
        reason: outcome.reason,
        by: options.by,
        ...(detail === undefined ? {} : { detail }),
      });
    }
    this.deps.log?.info('dispatch.act', {
      kind: action.kind,
      outcome: outcome.outcome,
      reason: outcome.reason,
      ...(detail === undefined ? {} : { detail }),
      via: SERVICE,
    });
  }

  private async send(
    facts: DispatchFacts,
    cr: DispatchChangeRequest,
    action: NextAction,
    options: NextToRunOptions,
    viewer: Viewer,
  ): Promise<ControlSent> {
    switch (action.kind) {
      case 'start': {
        try {
          await this.deps.starter.startLinked(cr.ref.id, { by: actorFromId(options.by) }, viewer);
          return { sent: true };
        } catch (error) {
          if (error instanceof AlreadyStartedError || error instanceof StartRefusedError) {
            return { sent: false, refused: reasonOf(error) };
          }
          throw error;
        }
      }
      case 'release': {
        const { maxImplementing } = repositorySettingsOf(facts, cr.ref.repositoryId);
        return this.deps.control.release(cr.ref.id, options.by, { maxImplementing });
      }
      case 'resume': {
        return this.deps.control.resume(cr.ref.id, options.by, options.audit);
      }
      case 'redo': {
        return this.deps.control.redoDesign(cr.ref.id, action.step, options.by, action.note);
      }
      default: {
        return { sent: false, refused: `nothing to send for ${action.kind}` };
      }
    }
  }

  // Every candidate's answer in its history, with its reason (2.6) — the chosen one's act is its
  // claim; the rest are recorded unclaimed, and only when the answer changed (a read answering the
  // same within `dispatcher.nextToRun.readDedupeMs` is not recorded again).
  private async recordAnswers(
    customerId: string,
    candidates: readonly NextCandidate[],
    chosen: NextCandidate | null,
    options: NextToRunOptions,
  ): Promise<void> {
    const now = this.deps.now().getTime();
    for (const candidate of candidates) {
      if (options.mode === 'act' && candidate === chosen) continue;
      const last = candidate.history.find((e) => e.claimKey === null);
      const holdKey = holdKeyOf(candidate);
      // 6.4: what a pass did not do for a held change request, and why — logged once per change
      // of reason, never on every pass.
      if (options.mode === 'act' && last?.detail['holdKey'] !== holdKey) {
        await withRunContext({ changeRequestId: candidate.changeRequestId }, () => {
          this.deps.log?.info('dispatch.not_acted', {
            state: candidate.state,
            action: candidate.action.kind,
            reason: candidate.why,
            approvalNeeded: candidate.approvalNeeded,
          });
          return Promise.resolve();
        });
      }
      if (
        last?.detail['holdKey'] === holdKey &&
        now - last.at.getTime() < this.limits.readDedupeMs
      ) {
        continue;
      }
      await this.deps.history.record({
        customerId,
        changeRequestId: candidate.changeRequestId,
        service: SERVICE,
        mode: options.mode,
        action: candidate.action.kind,
        reason: candidate.why,
        by: options.by,
        detail: detailOf(candidate),
        outcome: candidate.approvalNeeded ? 'suggested' : 'none',
      });
    }
  }
}

// A done act's reason: a redo's once-per-head key and why, and whose approval it carried.
function doneReason(action: NextAction, approvedBy: string | null): string | null {
  const approval = approvedBy === null ? '' : ` (approved by ${approvedBy})`;
  if (action.kind === 'redo') return `${action.key}: ${action.why}${approval}`.slice(0, 500);
  return approval === '' ? null : approval.trim();
}

// Acting is held by the switch or by new work not starting; the hour's starts hold a start only.
function actingHeld(held: Held | null, chosen: NextCandidate | null): NextToRunResult['heldBy'] {
  if (held === 'switched_off' || held === 'no_new_work') return held;
  if (held === 'hourly_cap' && chosen?.action.kind === 'start') return 'no_new_work';
  return null;
}

// What one act is claimed under, before its slot: the act, the change request and the spell it
// answers — the pause, the stop arrival, the landed head (a redo: once per head, no slot).
function claimKeyBase(
  decision: NextDecision,
  live: Awaited<ReturnType<IDispatchStore['dispatcherPauses']>>,
  facts: DispatchFacts,
): string {
  const id = decision.changeRequestId;
  const { action } = decision;
  switch (action.kind) {
    case 'redo': {
      return `${SERVICE}:redo:${id}:${action.key}`;
    }
    case 'resume': {
      const pause = live.find((p) => p.changeRequestId === id && p.resumedAt === null);
      return `${SERVICE}:resume:${id}:${pause?.pausedAt.toISOString() ?? 'unknown'}`;
    }
    case 'release': {
      const cr = facts.changeRequests.find((c) => c.ref.id === id);
      return `${SERVICE}:release:${id}:${cr?.stop?.stoppedAt ?? 'unknown'}`;
    }
    default: {
      return `${SERVICE}:${action.kind}:${id}`;
    }
  }
}

function detailOf(candidate: NextDecision): Record<string, unknown> {
  return {
    holdKey: holdKeyOf(candidate),
    state: candidate.state,
    blockers: candidate.blockers,
    action: candidate.action,
    approvalNeeded: candidate.approvalNeeded,
  };
}

function summaryOf(
  candidates: readonly NextCandidate[],
  chosen: NextCandidate | null,
  acted: Acted | null,
  heldBy: NextToRunResult['heldBy'],
  mode: NextToRunOptions['mode'],
): string {
  if (candidates.length === 0) return 'nothing is held';
  if (chosen === null) {
    const needs = candidates.find((c) => c.action.kind === 'escalate' || c.approvalNeeded);
    return needs === undefined
      ? 'nothing can be moved now: every held change request waits for running work or its judgement'
      : `nothing moves alone — ${needs.display}: ${needs.why}`;
  }
  if (heldBy !== null && heldBy !== 'lock_busy')
    return `${chosen.display}: ${chosen.why} (held: ${heldBy})`;
  if (mode === 'read' || acted === null) return `${chosen.display}: ${chosen.why}`;
  const reason = acted.reason === null ? '' : ` — ${acted.reason}`;
  return `${chosen.display}: ${acted.action} ${acted.outcome}${reason}`;
}
