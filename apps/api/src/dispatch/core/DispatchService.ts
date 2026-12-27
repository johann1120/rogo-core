import { oneLine } from '@rogo/api-schemas/primitives';
import { observeRuntimeOperation } from '../../platform/core/ports/RuntimeOperations.port.js';
import { conflictOf } from './decide/decide.js';
import { shadowOf } from './decide/shadow.js';
import { DispatchFactsReader } from './facts/DispatchFactsReader.js';
import type { ImpactJobService } from './impact-jobs/ImpactJobService.js';
import { codeWindowOf } from './place/window.js';
import type { IImpactJobReader } from './ports/ImpactJobs.port.js';
// The Dispatcher (_plans/initiatives-and-epics/detailed-design-stage4.md, 7c and 8; decision 1):
// a feature by itself that watches all open work of a customer and says what runs next, what
// overlaps and what has gone out of date, and why. It reads everything through published ports
// (`WorkInFlight`, `BaseMoves`, the CR workflow's briefs and documents) and changes work only
// through `WorkItemChangeRequests.startLinked` and the pause and resume of `DispatcherControl`
// (`act.ts`, the one list of what it does alone).
//
// Findings are derived on every read and kept nowhere (decision 5). What it keeps is its own:
// the switch, the judgements (they cost money), the dismissals (a person said so), its log, the
// permissions to run together, the merges it has seen and the pauses it made
// (_plans/functional-areas/functional-area-hierarchy.md, Phase 5).
//
// Merges seen: a completed change request is started work until its merge is seen. Its closer's
// `merged` counts at once (the view never holds it); a merge made on the host is seen when a
// landed commit names it (`BaseMoves`), and an evaluation records it (`recordMergeSeen`) — the
// report only reads it. The CR ids seen are handed to `WorkInFlight`, which keeps every other
// completed, integrated, unmerged one in the view.

import type {
  Acted,
  DispatchReport,
  GrantPermissionBody,
  InputsCheck,
  OutOfDate,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { IParkFacts } from '../../change-requests/core/decide/ports/ParkFacts.port.js';
import type { BaseMoves } from '../../change-requests/core/ports/BaseMoves.port.js';
import type { ChangeRequestGateway } from '../../change-requests/core/ports/ChangeRequestGateway.port.js';
import type { IUnblock, UnblockResult } from '../../change-requests/core/ports/Unblock.port.js';
import type { IOrgDirectory } from '../../organization/core/ports/OrgDirectory.port.js';
import type { SettingChange } from '../../platform/core/domain/settings/setting.js';
import { newWorkMayStart } from '../../platform/core/health/outage.js';
import { withRunContext } from '../../run-context.js';
import { Viewer } from '../../shared/core/domain/access-scope.js';
import type { ActionAuditContext } from '../../shared/core/domain/action-audit.js';
import { actorId, DISPATCHER, type RecordedActor } from '../../shared/core/domain/actor.js';
import { AlreadyStartedError } from '../../shared/core/domain/errors.js';
import { withoutTriageCode } from '../../shared/core/domain/triage-sections.js';
import {
  StartRefusedError,
  type WorkItemChangeRequests,
} from '../../work-tracking/core/ports/WorkItemChangeRequests.port.js';
import {
  type ActLog,
  type ActOutcome,
  actOn,
  pauseOn,
  releaseOn,
  startRefusal,
  waitsForOf,
} from './act.js';
import { currencyOf } from './design-currency/currency.js';
import {
  type DispatchChangeRequest,
  type DispatchFacts,
  isWaiting,
  type RepositoryDispatchSettings,
} from './facts/facts.js';
import type { NextToRunService } from './NextToRunService.js';
import { permitted } from './overlap/hold.js';
import { implementingWork, startedWorkOf } from './overlap/work.js';
import { permissionWriteOf, sameGrant } from './permissions.js';
import type { CapabilityMap } from './ports/CapabilityMap.port.js';
import type { IDispatcherControl } from './ports/DispatcherControl.port.js';
import type {
  IDispatchStore,
  StoredAction,
  StoredDispatcherPause,
  StoredPermission,
} from './ports/DispatchStore.port.js';
import type { NextToRunResult } from './ports/NextToRun.port.js';
import type { CustomerWork, WorkInFlight } from './ports/WorkInFlight.port.js';
import type { WorkSignal } from './ports/WorkSignal.port.js';
import { reportOf } from './report.js';
import type { Held } from './rules/next.js';
import { type Stall, stallOf } from './stall.js';

const ROGO = Viewer.rogo('the dispatcher judges every customer queue');

const HOUR_MS = 60 * 60 * 1000;
// A burst of signals costs one read.
const REPORT_CACHE_MS = 1000;

type ActOutcomeKind = 'done' | 'refused' | 'failed';
export interface DispatchSettings {
  scoreMaxPerDay?: number;
  churnFreshnessMs?: number;
  // DISPATCH_JUDGE_MAX_PER_DAY
  judgeMaxPerDay: number;
  // DISPATCH_JUDGE_RETRY_MS
  judgeRetryMs: number;
  // DISPATCH_MAX_STARTS_PER_HOUR
  maxStartsPerHour: number;
  // DISPATCH_ACTED_WINDOW_MS
  actedWindowMs: number;
  // DISPATCH_CHECK_FETCH_MS
  checkFetchMs: number;
  // DISPATCH_FETCH_MS
  fetchMs: number;
}

export interface DispatchDeps {
  impactScoring?: Pick<ImpactJobService, 'enqueueNeeded'>;
  impactJobs?: IImpactJobReader;
  // What each change request's changes touch, read in process for the in-sync conflict score.
  resources?: import('./ports/ConflictResources.port.js').IConflictResources;
  resourcesFailed?(changeRequestId: string, error: unknown): void;
  recordMergeOrder?: (facts: DispatchFacts) => Promise<number>;

  work: WorkInFlight;
  baseMoves: BaseMoves;
  capabilities: CapabilityMap;
  store: IDispatchStore;
  gateway: Pick<ChangeRequestGateway, 'summaries' | 'briefs'>;
  org: Pick<IOrgDirectory, 'clients' | 'customers' | 'customerOfRepository'>;
  signal: WorkSignal;
  starter: Pick<WorkItemChangeRequests, 'startLinked'>;
  // The pause and resume of work that came to overlap (`act.ts`, rule 2). Absent: the Dispatcher
  // pauses nothing and the report suggests the pause to a person. `resumable` (the resume's own
  // checks, read only) is what `resumeCheck` asks the live run; without it no resume is clear.
  control?: Pick<IDispatcherControl, 'pause' | 'resume'> &
    Partial<Pick<IDispatcherControl, 'resumable' | 'release'>>;
  // Which change requests are parked (`blocked`), read through park triage's published port: the
  // pass asks `unblock_cr` for each of them as well as for every stuck one. Absent: only the stuck
  // ones are asked.
  parks?: Pick<IParkFacts, 'blocked'>;
  // Each repository's `dispatcher.stopAfter` and `dispatcher.maxImplementing`, resolved at its scope
  // (_plans/mvp-rework/10-cr-orchestration.md). Absent: the defaults (no stop, a cap of 1).
  repositorySettings?: (repositoryId: string) => Promise<RepositoryDispatchSettings>;
  // `unblock_cr` for every stuck or parked change request, each pass, under the pass's lock
  // (_plans/dispatcher-keeps-work-moving.md 5.1). An interrupted park is its `interrupted` row, the
  // one implementation of the Dispatcher's former rule 3 (3.6, 6.7). Absent: nothing is unblocked
  // and a park waits for a person.
  unblock?: Pick<IUnblock, 'unblock'>;
  // A stall (5.4) recorded each pass for the `dispatch.progress` check; true when it is new.
  // Absent: not recorded.
  recordStall?: (customerId: string, stall: Stall | null, at: Date) => boolean;
  // A new stall told to whoever watches the change request (a `cr.signal.stuck` on its root).
  notifyStall?: (stall: Stall) => Promise<void>;
  // `next_to_run` through its already-locked entry point, each pass (5.1). Absent: not called.
  nextToRun?: Pick<NextToRunService, 'runLocked'>;
  // Each evaluation's `held` (`switched_off` when it does not act), for the `dispatch.held` check
  // (_plans/dispatcher-keeps-work-moving.md 6.5). Absent: not recorded.
  recordHeld?: (customerId: string, held: Held | null, at: Date) => void;
  // The per-customer lock around acting (8); runs `act` only when it holds it, null otherwise.
  withActingLock: <T>(customerId: string, act: () => Promise<T>) => Promise<T | null>;
  now: () => Date;
  settings: DispatchSettings;
  warn: (message: string, fields: Record<string, unknown>) => void;
  // The narrative (run-logging 11.2): `dispatch.evaluated` per evaluation, `dispatch.act` per
  // outcome. Absent: nothing is logged.
  info?: (message: string, fields: Record<string, unknown>) => void;
  // Ours failed: `dispatch.act.failed` with `err` before a failed act's row, a failed evaluation,
  // a failed settle. Absent: logged through `warn`.
  error?: (message: string, fields: Record<string, unknown>) => void;
  // An info line: what an agent's grant, revoke or dismiss did, with its audit context (the
  // permission and dismissal rows keep only who). Absent: nothing is logged.
  note?: (message: string, fields: Record<string, unknown>) => void;
}

// The sha a person's release is recorded with in place of a merge's (`releaseUnmerged`).
export const RELEASED_SHA = 'released';

// A person's word the Dispatcher refuses: the change request is not in the state it is for.
export class DispatchRefusedError extends Error {
  constructor(
    readonly code: 'NOT_UNMERGED',
    message: string,
  ) {
    super(message);
    this.name = 'DispatchRefusedError';
  }
}

// A grant the Dispatcher refuses (`core/permissions.ts`); the route answers it 404 / 409.
export { type PermissionRefusal, PermissionRefusedError } from './permissions.js';

// The customer a change request's report belongs to could not be found.
export class DispatchNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DispatchNotFoundError';
  }
}

// ── targeted operations (_plans/change-request-agent-interface.md, 3.3) ─────────────────────
//
// One change request at a time, for a caller other than the Dispatcher's own pass: the
// operations System's `resume_cr` and `start_ready_draft`. Each has a read-only "may I?" — the
// policy's facts for `alone` or `approval` — and the act, which runs the same check again, fresh,
// under the customer's acting lock, and is attributed to its caller (`by`), never the Dispatcher.

// Whether the Dispatcher's pause of one change request may be resumed now.
export interface ResumeCheck {
  changeRequestId: string;
  customerId: string;
  // The Dispatcher paused it itself and has not resumed it: a live `StoredDispatcherPause`. A
  // person's pause, whatever its status reason says, is never owned.
  owned: boolean;
  // Owned, and nothing keeps it paused: the switch on, new work may start, nothing it waits for
  // (`waitsFor` empty), no redo waited for, and the live run waits at its pause gate and nowhere
  // else. `reasons` names every condition that fails. `resumeOne` asks all of it but the switch
  // (with the switch off the tool needs approval, and the approved resume comes there as well).
  clear: boolean;
  actsOn: boolean;
  // The started work it still waits for: what it was paused for with no permission now, and what
  // it meets now.
  waitsFor: string[];
  // What landed since its basis waits for a redo (`needsRedo`).
  needsRedo: boolean;
  // The live run's refusal (`IDispatcherControl.resumable`); null when a resume would go out, or
  // when the run was not asked (not owned, not open).
  live: string | null;
  reasons: string[];
}

// Whether one draft may be started now by the Dispatcher's rules.
export interface StartCheck {
  changeRequestId: string;
  customerId: string;
  // The Dispatcher's own rules admit it now — its turn has come, its functional areas are in the
  // code map, it is not held, new work may start, and the hourly cap is not reached — the switch
  // aside: `actsOn` says that, and with it off the tool needs approval.
  admitted: boolean;
  actsOn: boolean;
  // What holds every start of the customer now, the switch aside.
  held: Exclude<Held, 'switched_off'> | null;
  // The started work its hold waits for.
  waitsFor: string[];
  // Every condition that fails, the switch included.
  reasons: string[];
}

// A grant (`DispatchService.grant`): `reused` when it came with an audit context and a live
// permission already says the same — the same pair, the same declared areas, where they meet —
// so nothing was written and the one in force is answered.
export interface GrantOutcome {
  permission: StoredPermission;
  outcome: 'done' | 'reused';
}

export interface TargetedActOptions {
  // Who acts: recorded on the Dispatcher's log row, the start's claim and the control fact.
  by: RecordedActor;
  // The act tool's audit context (2.7): written onto the Dispatcher's log row.
  audit?: ActionAuditContext;
  // The execution it runs under; defaults to `audit.executionId`. A repeat whose execution
  // already took effect is answered `reused` and nothing is done again.
  executionId?: string;
}

export interface TargetedOutcome {
  kind: 'start' | 'resume';
  changeRequestId: string;
  // `reused`: this execution already took effect; `refused`: the check, the lock, the control or
  // the start's own admission said no; `failed`: the start or the signal threw.
  outcome: 'done' | 'reused' | 'refused' | 'failed';
  reason: string | null;
  // Its row in the Dispatcher's log; null when nothing was attempted (a check refused it, or
  // another holds the acting lock).
  actionId: string | null;
}

const EXECUTION_MARK = 'execution ';

const SWITCHED_OFF = 'the Dispatcher is switched off for the customer';

// A change request of the facts by its reference (`CR-12`), or its id.
function displayIn(facts: DispatchFacts, id: string): string {
  return (
    [...facts.changeRequests, ...facts.unmerged].find((cr) => cr.ref.id === id)?.ref
      .displayNumber ?? id
  );
}

// The audit context as the Dispatcher's log row carries it, in its reason: the tool, the
// decision and who asked and approved, the request and the execution. The agent's own reason is
// not copied (the control fact carries it, scrubbed).
function auditNote(audit: ActionAuditContext | undefined, executionId: string | null): string {
  const parts: string[] = [];
  if (audit !== undefined) {
    parts.push(`${audit.tool} (${audit.decision})`, `requested by ${audit.requestedBy}`);
    if (audit.approvedBy !== null) parts.push(`approved by ${audit.approvedBy}`);
    if (audit.requestId !== null) parts.push(`request ${audit.requestId}`);
  }
  if (executionId !== null) parts.push(`${EXECUTION_MARK}${executionId}`);
  return parts.join('; ');
}

function withNote(reason: string | null, note: string): string | null {
  if (note === '') return reason;
  return (reason === null ? note : `${reason} — ${note}`).slice(0, 1000);
}

// What one `unblock_cr` act came to, as the pass logs it; null when nothing was sent.
function unblockOutcomeOf(outcome: UnblockResult['outcome']): ActOutcome['outcome'] | null {
  if (outcome === 'acted') return 'done';
  if (outcome === 'refused' || outcome === 'failed') return outcome;
  return null;
}

function errorReason(error: unknown): string {
  return errorMessage(error).slice(0, 600);
}

// As the pass reads it (`resumeReleased`): a paused one's design is current by `currencyOf` — what
// landed, a removed area, a basis that cannot be read — else `next_to_run` owns it. The reason; null
// when current.
// A deliberate resume (a person's, an agent's approved one) is not held by a basis that cannot be
// read: that one is a person's to judge, and the person is resuming it.
function designNotCurrent(cr: DispatchChangeRequest, facts: DispatchFacts): string | null {
  const currency = currencyOf(cr, facts);
  if (currency.kind === 'current' || currency.kind === 'person') return null;
  return 'what landed since its basis waits for a redo (next_to_run)';
}

export class DispatchService {
  private readonly cache = new Map<string, { at: number; report: Promise<DispatchReport> }>();
  private readonly evaluating = new Map<string, Promise<void>>();
  private readonly log: ActLog;

  constructor(private readonly deps: DispatchDeps) {
    this.log = {
      info: (message, fields) => {
        deps.info?.(message, fields);
      },
      error: (message, fields) => {
        (deps.error ?? deps.warn)(message, fields);
      },
    };
  }

  // ── reads ───────────────────────────────────────────────────────────────

  async report(customerId: string, viewer: Viewer): Promise<DispatchReport> {
    const now = Date.now();
    const hit = this.cache.get(customerId);
    if (hit !== undefined && now - hit.at < REPORT_CACHE_MS) return hit.report;
    const report = this.readReport(customerId, viewer);
    this.cache.set(customerId, { at: now, report });
    // silent-catch-ok: evicts the failed read; the caller receives the rejection through `report`
    report.catch(() => {
      if (this.cache.get(customerId)?.report === report) this.cache.delete(customerId);
    });
    return report;
  }

  // Something the customer's report shows changed: the next read reads again.
  invalidate(customerId: string): void {
    this.cache.delete(customerId);
  }

  // One change request's out-of-date finding, for the inputs check above a waiting step (8,
  // R16). `fresh` fetches its repository first, within `DISPATCH_CHECK_FETCH_MS`.
  async check(changeRequestId: string, fresh: boolean, viewer: Viewer): Promise<InputsCheck> {
    const [summary] = await this.deps.gateway.summaries([changeRequestId], viewer);
    if (summary === undefined)
      throw new DispatchNotFoundError(`Change request ${changeRequestId} not found`);
    const customerId = await this.deps.org.customerOfRepository(summary.repositoryId);
    if (customerId === null) {
      throw new DispatchNotFoundError(`Change request ${changeRequestId} belongs to no customer`);
    }
    if (fresh)
      await this.deps.baseMoves.refresh(summary.repositoryId, this.deps.settings.checkFetchMs);
    const report = await this.readReport(customerId, viewer);
    const finding = report.outOfDate.find(
      (f): f is OutOfDate =>
        f.changeRequest.id === changeRequestId &&
        (f.kind === 'landed' || f.kind === 'basis_unknown'),
    );
    return {
      changeRequestId,
      customerId,
      fetchedAt: this.deps.baseMoves.fetchedAt(summary.repositoryId),
      finding: finding ?? null,
    };
  }

  // The permissions in force (Phase 5, 5.4): the live ones that have not lapsed — the hold's
  // own rule, `permitted` — and whose pair is still work: the earlier one started and its merge
  // not seen, the later one open. A revoked, lapsed, merged or ended pair is left out.
  async permissionsInForce(customerId: string, viewer: Viewer): Promise<StoredPermission[]> {
    const { facts } = await observeRuntimeOperation('dispatch.facts', () =>
      this.factsOf(customerId, viewer),
    );
    const started = new Map(implementingWork(facts).map((w) => [w.id, w]));
    const open = new Map(facts.changeRequests.map((cr) => [cr.ref.id, startedWorkOf(cr)]));
    return facts.permissions.filter((p) => {
      const earlier = started.get(p.earlierChangeRequestId);
      const later = open.get(p.laterChangeRequestId);
      return (
        earlier !== undefined &&
        later !== undefined &&
        permitted({ ...facts, permissions: [p] }, earlier, later)
      );
    });
  }

  // ── what a person says ──────────────────────────────────────────────────

  // A completed change request whose pull request will not merge (closed unmerged) holds what
  // meets it for ever — it is started work until its merge is seen, and a completed one cannot
  // be cancelled. A person releases it: recorded as its merge seen (`sha: 'released'`), so the
  // work waiting for it is released on the next read. Only for one still counted as unmerged.
  async releaseUnmerged(
    customerId: string,
    changeRequestId: string,
    viewer: Viewer,
  ): Promise<void> {
    const { facts, work } = await observeRuntimeOperation('dispatch.facts', () =>
      this.factsOf(customerId, viewer),
    );
    if (!facts.unmerged.some((cr) => cr.ref.id === changeRequestId)) {
      const [summary] = await this.deps.gateway.summaries([changeRequestId], viewer);
      if (summary === undefined || work.view.repositories[summary.repositoryId] === undefined) {
        throw new DispatchNotFoundError(
          `Change request ${changeRequestId} is not one of customer ${customerId}'s`,
        );
      }
      throw new DispatchRefusedError(
        'NOT_UNMERGED',
        `${summary.displayNumber} is not a completed change request whose merge is waited for`,
      );
    }
    await this.deps.store.recordMergeSeen({ changeRequestId, customerId, sha: RELEASED_SHA });
    await this.changed(customerId);
  }

  // "Not now" to a finding, until its facts change. Idempotent: a second dismissal of the same
  // key keeps the first. `audit`: an agent's act (2.7), logged with it.
  async dismiss(
    customerId: string,
    findingKey: string,
    by: string,
    audit?: ActionAuditContext,
  ): Promise<void> {
    await this.deps.store.dismiss(customerId, findingKey, by);
    this.noteAct('dispatch.finding_dismissed', audit, 'done', { customerId, findingKey, by });
    await this.changed(customerId);
  }

  // "These may run together" (Phase 5, 5.4): the checks (`core/permissions.ts`, which throws
  // `PermissionRefusedError`), then the store keeps it — replacing the pair's live one — and the
  // report reads again. With an audit context (an agent's `allow_together`), a live permission
  // that already says the same is answered `reused` and nothing is written; a person's grant
  // always writes, as it always did.
  async grant(
    body: GrantPermissionBody,
    by: string,
    viewer: Viewer,
    audit?: ActionAuditContext,
  ): Promise<GrantOutcome> {
    const write = await permissionWriteOf(this.deps, body, by, viewer);
    if (audit !== undefined) {
      const live = await this.deps.store.permissionsOf(body.customerId);
      const same = live.find((p) => sameGrant(p, write));
      if (same !== undefined) {
        this.noteAct('dispatch.permission_granted', audit, 'reused', {
          customerId: body.customerId,
          permissionId: same.id,
          by,
        });
        return { permission: same, outcome: 'reused' };
      }
    }
    const permission = await this.deps.store.grantPermission(write);
    this.noteAct('dispatch.permission_granted', audit, 'done', {
      customerId: body.customerId,
      permissionId: permission.id,
      by,
    });
    await this.changed(body.customerId);
    return { permission, outcome: 'done' };
  }

  // Revokes a live permission of the customer. `absent`: no live permission has that id there —
  // never granted, or revoked already — and nothing changes (the route answers 404; a repeat of
  // an agent's revoke is a no-op).
  async revoke(
    customerId: string,
    permissionId: string,
    by: string,
    audit?: ActionAuditContext,
  ): Promise<'revoked' | 'absent'> {
    const revoked = await this.deps.store.revokePermission(customerId, permissionId, by);
    // Nothing live by that id: logged `reused`, with `live: false`.
    this.noteAct('dispatch.permission_revoked', audit, revoked ? 'done' : 'reused', {
      customerId,
      permissionId,
      by,
      live: revoked,
    });
    if (!revoked) return 'absent';
    await this.changed(customerId);
    return 'revoked';
  }

  // The switch's one writer (settings-registry 6.1): the Dashboard's PUT and the settings page
  // (its `dispatcher.acts` writer, registered by the wiring) both come here. `null`
  // resets it to the default, off, and evaluates nothing. Returns the override's change, or null
  // when the stored value did not change.
  async setActs(
    customerId: string,
    acts: boolean | null,
    by: string,
  ): Promise<SettingChange | null> {
    const change = await this.deps.store.setActs(customerId, acts, by);
    await this.changed(customerId);
    // A failed evaluation is logged, never an unhandled rejection (run-logging 11.1).
    if (acts === true) {
      void withRunContext({ customerId }, () =>
        this.evaluate(customerId).catch((error: unknown) => {
          this.log.error('dispatch.evaluate.failed', { err: error });
        }),
      );
    }
    return change;
  }

  // ── the loop ────────────────────────────────────────────────────────────

  // Judge what needs judging, then act if switched on (8). One evaluation per customer at a
  // time in this process; a second asked for meanwhile waits for the first.
  async evaluate(customerId: string): Promise<void> {
    const running = this.evaluating.get(customerId);
    if (running !== undefined) return running;
    const run = this.evaluateOnce(customerId).finally(() => {
      this.evaluating.delete(customerId);
    });
    this.evaluating.set(customerId, run);
    return run;
  }

  // The sweep (7c, "When it evaluates"): fetch the repositories with open work whose last fetch
  // is older than `DISPATCH_FETCH_MS`, then evaluate every customer. What events do not announce
  // — a push outside Rogo, the budget's reset, time — shows within one sweep.
  async sweep(): Promise<void> {
    const customers = await this.customers();
    for (const customerId of customers) {
      // Each customer in its own frame (run-logging 0.3).
      await withRunContext({ customerId }, async () => {
        try {
          // The completed work whose merge it waits for is fetched too: that is how a merge on
          // the host is seen.
          const recorded = await this.deps.store.mergesSeen(customerId);
          const work = await this.deps.work.of(customerId, ROGO, {
            unmerged: { seen: recorded.map((m) => m.changeRequestId) },
          });
          await this.fetchStale(work);
          await this.evaluate(customerId);
        } catch (error) {
          this.deps.warn('dispatch.sweep.customer_failed', { customerId, error });
        }
      });
    }
  }

  // ── targeted operations (3.3) ───────────────────────────────────────────

  // Read only: whether `resumeOne` would resume it now, and every reason it would not.
  async resumeCheck(changeRequestId: string, viewer: Viewer): Promise<ResumeCheck> {
    const customerId = await this.customerOfChangeRequest(changeRequestId, viewer);
    const { check } = await this.resumeState(customerId, changeRequestId, true, viewer);
    return check;
  }

  // Resume one change request the Dispatcher paused: its pause record, the overlaps, permissions
  // and `needsRedo` read fresh under the acting lock, then the control's resume — whose live
  // checks refuse a run that is parked or not at its pause gate — and the record closed. A
  // person's pause is refused, whoever approved it. The switch is not asked (see `ResumeCheck`).
  // Logged as a `resume` by the caller once the control is asked.
  // In the change request's frame.
  resumeOne(
    changeRequestId: string,
    options: TargetedActOptions,
    viewer: Viewer,
  ): Promise<TargetedOutcome> {
    return withRunContext({ changeRequestId }, () =>
      this.resumeOneIn(changeRequestId, options, viewer),
    );
  }

  private async resumeOneIn(
    changeRequestId: string,
    options: TargetedActOptions,
    viewer: Viewer,
  ): Promise<TargetedOutcome> {
    const customerId = await this.customerOfChangeRequest(changeRequestId, viewer);
    const executionId = options.executionId ?? options.audit?.executionId ?? null;
    const note = auditNote(options.audit, executionId);
    const reused = await this.executed(customerId, 'resume', changeRequestId, executionId);
    if (reused !== null) return reused;
    const control = this.deps.control;
    const refused = (reason: string): TargetedOutcome => ({
      kind: 'resume',
      changeRequestId,
      outcome: 'refused',
      reason,
      actionId: null,
    });
    if (control === undefined) return refused('the Dispatcher has no pause and resume wired');
    const outcome = await this.deps.withActingLock(customerId, async () => {
      // The live run is asked by the resume itself, below.
      const { check, pause, cr } = await this.resumeState(
        customerId,
        changeRequestId,
        false,
        viewer,
      );
      if (pause !== undefined && cr === undefined) {
        // It ended: its pause is over without a resume.
        await this.deps.store.recordDispatcherResume(changeRequestId);
      }
      // The switch aside, as for a start: with it off the tool needed a person's approval.
      const blocking = check.reasons.filter((r) => r !== SWITCHED_OFF);
      if (!check.owned || blocking.length > 0 || cr === undefined) {
        return refused(blocking.join('; '));
      }
      let result: { outcome: ActOutcomeKind; reason: string | null };
      let close = false;
      try {
        const sent = await control.resume(changeRequestId, actorId(options.by), options.audit);
        if (sent.sent) {
          result = { outcome: 'done', reason: null };
          close = true;
        } else {
          result = { outcome: 'refused', reason: sent.refused };
          // Not paused at all: a person resumed it, so the Dispatcher's pause is over.
          close = sent.notPaused === true;
        }
      } catch (error) {
        this.log.error('dispatch.act.failed', { kind: 'resume', err: error });
        result = { outcome: 'failed', reason: errorReason(error) };
      }
      const action = await this.deps.store.recordAction({
        customerId,
        kind: 'resume',
        changeRequestId,
        workItemId: cr.ref.workItemId,
        outcome: result.outcome,
        reason: withNote(result.reason, note),
        by: actorId(options.by),
      });
      this.noteTargeted('resume', result, action.id, options.by);
      if (close) await this.deps.store.recordDispatcherResume(changeRequestId);
      return { kind: 'resume' as const, changeRequestId, ...result, actionId: action.id };
    });
    if (outcome === null)
      return refused('another evaluation of the customer holds its acting lock');
    if (outcome.actionId !== null) await this.changed(customerId);
    return outcome;
  }

  // Read only: whether `startOne` would start it now by the Dispatcher's rules, and every
  // reason it would not.
  async startCheck(changeRequestId: string, viewer: Viewer): Promise<StartCheck> {
    const customerId = await this.customerOfChangeRequest(changeRequestId, viewer);
    const { check } = await this.startState(customerId, changeRequestId, viewer);
    return check;
  }

  // Start one draft: the admission and overlap checks read fresh under the acting lock, the
  // hourly cap counted with every start of the customer's, then `startLinked` as the caller —
  // whose own admission is the last word — and a `start` logged by the caller, which counts
  // toward the cap. The switch is not asked here: with it off the tool needs a person's approval
  // first (`startCheck.actsOn`), and the approved start comes here all the same.
  // In the change request's frame.
  startOne(
    changeRequestId: string,
    options: TargetedActOptions,
    viewer: Viewer,
  ): Promise<TargetedOutcome> {
    return withRunContext({ changeRequestId }, () =>
      this.startOneIn(changeRequestId, options, viewer),
    );
  }

  private async startOneIn(
    changeRequestId: string,
    options: TargetedActOptions,
    viewer: Viewer,
  ): Promise<TargetedOutcome> {
    const customerId = await this.customerOfChangeRequest(changeRequestId, viewer);
    const executionId = options.executionId ?? options.audit?.executionId ?? null;
    const note = auditNote(options.audit, executionId);
    const reused = await this.executed(customerId, 'start', changeRequestId, executionId);
    if (reused !== null) return reused;
    const refused = (reason: string): TargetedOutcome => ({
      kind: 'start',
      changeRequestId,
      outcome: 'refused',
      reason,
      actionId: null,
    });
    const outcome = await this.deps.withActingLock(customerId, async () => {
      const { check, cr } = await this.startState(customerId, changeRequestId, viewer);
      if (!check.admitted || cr === undefined) {
        return refused(check.reasons.filter((r) => r !== SWITCHED_OFF).join('; '));
      }
      let result: { outcome: 'done' | 'refused' | 'failed'; reason: string | null };
      try {
        await this.deps.starter.startLinked(changeRequestId, { by: options.by }, viewer);
        result = { outcome: 'done', reason: null };
      } catch (error) {
        const no = error instanceof AlreadyStartedError || error instanceof StartRefusedError;
        if (!no) this.log.error('dispatch.act.failed', { kind: 'start', err: error });
        result = { outcome: no ? 'refused' : 'failed', reason: errorReason(error) };
      }
      const action = await this.deps.store.recordAction({
        customerId,
        kind: 'start',
        changeRequestId,
        workItemId: cr.ref.workItemId,
        outcome: result.outcome,
        reason: withNote(result.reason, note),
        by: actorId(options.by),
      });
      this.noteTargeted('start', result, action.id, options.by);
      return { kind: 'start' as const, changeRequestId, ...result, actionId: action.id };
    });
    if (outcome === null)
      return refused('another evaluation of the customer holds its acting lock');
    if (outcome.actionId !== null) await this.changed(customerId);
    return outcome;
  }

  // The customer whose Dispatcher governs a change request.
  private async customerOfChangeRequest(changeRequestId: string, viewer: Viewer): Promise<string> {
    const [summary] = await this.deps.gateway.summaries([changeRequestId], viewer);
    if (summary === undefined)
      throw new DispatchNotFoundError(`Change request ${changeRequestId} not found`);
    const customerId = await this.deps.org.customerOfRepository(summary.repositoryId);
    if (customerId === null) {
      throw new DispatchNotFoundError(`Change request ${changeRequestId} belongs to no customer`);
    }
    return customerId;
  }

  // A repeat of an execution that already took effect: its logged `done` row, within the acted
  // window, answered `reused`.
  private async executed(
    customerId: string,
    kind: 'start' | 'resume',
    changeRequestId: string,
    executionId: string | null,
  ): Promise<TargetedOutcome | null> {
    if (executionId === null) return null;
    const since = new Date(this.deps.now().getTime() - this.deps.settings.actedWindowMs);
    const mark = `${EXECUTION_MARK}${executionId}`;
    const actions = await this.deps.store.actionsSince(customerId, since);
    const done = actions.find(
      (a: StoredAction) =>
        a.kind === kind &&
        a.changeRequestId === changeRequestId &&
        a.outcome === 'done' &&
        (a.reason ?? '').split('; ').some((part) => part.endsWith(mark)),
    );
    if (done === undefined) return null;
    return { kind, changeRequestId, outcome: 'reused', reason: null, actionId: done.id };
  }

  private async resumeState(
    customerId: string,
    changeRequestId: string,
    askLive: boolean,
    viewer: Viewer,
  ): Promise<{
    check: ResumeCheck;
    pause: StoredDispatcherPause | undefined;
    cr: DispatchChangeRequest | undefined;
  }> {
    const { facts, work } = await observeRuntimeOperation('dispatch.facts', () =>
      this.factsOf(customerId, viewer),
    );
    const actsOn = await this.deps.store.acts(customerId);
    const pauses = await this.deps.store.dispatcherPauses(customerId);
    const pause = pauses.find((p) => p.changeRequestId === changeRequestId);
    const cr = facts.changeRequests.find((c) => c.ref.id === changeRequestId);
    const reasons: string[] = [];
    if (!actsOn) reasons.push(SWITCHED_OFF);
    if (!newWorkMayStart(work.status)) reasons.push('new work may not start now');
    let waitsFor: string[] = [];
    let redo = false;
    let live: string | null = null;
    if (pause === undefined) {
      reasons.push("the Dispatcher did not pause it: a person's pause is a person's to resume");
    } else if (cr === undefined) {
      reasons.push('it is no longer open');
    } else {
      waitsFor = waitsForOf(facts, pause, cr);
      if (waitsFor.length > 0) {
        reasons.push(`it still waits for ${waitsFor.map((id) => displayIn(facts, id)).join(', ')}`);
      }
      const notCurrent = designNotCurrent(cr, facts);
      redo = notCurrent !== null;
      if (notCurrent !== null) reasons.push(notCurrent);
      if (askLive) live = await this.liveRefusal(changeRequestId);
      if (live !== null) reasons.push(live);
    }
    return {
      check: {
        changeRequestId,
        customerId,
        owned: pause !== undefined,
        clear: reasons.length === 0,
        actsOn,
        waitsFor,
        needsRedo: redo,
        live,
        reasons,
      },
      pause,
      cr,
    };
  }

  // The live run's word on a resume (`IDispatcherControl.resumable`): its refusal, or null.
  private async liveRefusal(changeRequestId: string): Promise<string | null> {
    const control = this.deps.control;
    if (control?.resumable === undefined) return 'the live run cannot be asked';
    const refusal = await control.resumable(changeRequestId);
    return refusal?.refused ?? null;
  }

  private async startState(
    customerId: string,
    changeRequestId: string,
    viewer: Viewer,
  ): Promise<{ check: StartCheck; cr: DispatchChangeRequest | undefined }> {
    const { facts, work } = await observeRuntimeOperation('dispatch.facts', () =>
      this.factsOf(customerId, viewer),
    );
    const actsOn = await this.deps.store.acts(customerId);
    // `heldOf` with the switch taken as on: what holds every start, the switch aside.
    const held = (await this.heldOf(customerId, true, work)) as StartCheck['held'];
    const cr = facts.changeRequests.find((c) => c.ref.id === changeRequestId);
    const reasons: string[] = [];
    let waitsFor: string[] = [];
    if (held === 'no_new_work') reasons.push('new work may not start now');
    if (held === 'hourly_cap') {
      reasons.push(
        `${String(this.deps.settings.maxStartsPerHour)} starts were made for the customer in the last hour`,
      );
    }
    if (cr === undefined) {
      reasons.push('it is not an open change request of the customer');
    } else {
      const refusal = startRefusal(cr, facts);
      if (refusal !== null) {
        waitsFor = refusal.waitsFor;
        reasons.push(
          waitsFor.length > 0
            ? `${refusal.reason}: ${waitsFor.map((id) => displayIn(facts, id)).join(', ')}`
            : refusal.reason,
        );
      }
    }
    const admitted = reasons.length === 0;
    if (!actsOn) reasons.push(SWITCHED_OFF);
    return {
      check: { changeRequestId, customerId, admitted, actsOn, held, waitsFor, reasons },
      cr,
    };
  }

  // ── inside ──────────────────────────────────────────────────────────────

  private async customers(): Promise<string[]> {
    const clients = await this.deps.org.clients();
    const out: string[] = [];
    for (const client of clients) {
      for (const customer of await this.deps.org.customers(client.id)) out.push(customer.id);
    }
    return out;
  }

  private async fetchStale(work: CustomerWork): Promise<void> {
    const now = this.deps.now().getTime();
    const repositories = new Set(
      work.view.items.flatMap((item) =>
        item.type === 'change_request' ? [item.repositoryId] : [],
      ),
    );
    for (const repositoryId of repositories) {
      const fetched = this.deps.baseMoves.fetchedAt(repositoryId);
      if (fetched !== null && now - Date.parse(fetched) < this.deps.settings.fetchMs) continue;
      await this.deps.baseMoves.refresh(repositoryId, this.deps.settings.checkFetchMs);
    }
  }

  // A targeted start or resume's outcome, once its row is written (run-logging 11.2).
  private noteTargeted(
    kind: 'start' | 'resume',
    result: { outcome: 'done' | 'refused' | 'failed'; reason: string | null },
    actionId: string,
    by: RecordedActor,
  ): void {
    this.log.info('dispatch.act', {
      kind,
      outcome: result.outcome,
      reason: result.reason,
      actionId,
      by: actorId(by),
    });
  }

  // An agent's grant, revoke or dismiss, logged with its audit context: the tool, the decision,
  // who asked and approved, the request and the execution. The agent's own reason is not copied,
  // as on the log row's note (`auditNote`). Nothing without a context.
  private noteAct(
    message: string,
    audit: ActionAuditContext | undefined,
    outcome: 'done' | 'reused',
    fields: Record<string, unknown>,
  ): void {
    if (audit === undefined) return;
    this.deps.note?.(message, {
      ...fields,
      agent: {
        tool: audit.tool,
        decision: audit.decision,
        requestedBy: audit.requestedBy,
        approvedBy: audit.approvedBy,
        requestId: audit.requestId,
        executionId: audit.executionId,
        outcome: audit.outcome ?? outcome,
      },
    });
  }

  private async changed(customerId: string): Promise<void> {
    this.invalidate(customerId);
    await this.deps.signal.changed(customerId, { type: 'dispatch', id: customerId });
  }

  // The facts, and the merges of completed change requests seen in what landed but not yet
  // recorded (`seen`): an evaluation records them, a report only leaves those out.
  async parallelWorkForDesign(changeRequestId: string, viewer: Viewer) {
    const customerId = await this.customerOf(changeRequestId, viewer);
    const { facts } = await observeRuntimeOperation('dispatch.facts', () =>
      this.factsOf(customerId, viewer),
    );
    const candidate = facts.changeRequests.find((cr) => cr.ref.id === changeRequestId);
    if (candidate === undefined) return [];
    // Each change request in flight beside it, scored in sync (`decide.ts`): what it shares.
    const overlaps = codeWindowOf(facts, candidate.ref.repositoryId).flatMap((other) => {
      if (other.ref.id === candidate.ref.id) return [];
      const conflict = conflictOf(candidate, other, facts);
      return conflict.degree >= 2 ? [{ other, conflict }] : [];
    });
    const ids = overlaps.map(({ other }) => other.ref.id);
    const [summaries, briefs] = await Promise.all([
      this.deps.gateway.summaries(ids, viewer),
      this.deps.gateway.briefs(ids, viewer),
    ]);
    return overlaps.map(({ other, conflict }) => ({
      changeRequestId: other.ref.id,
      displayNumber: other.ref.displayNumber,
      title: other.ref.title,
      degree: conflict.degree,
      status: 'ready' as const,
      reason: conflict.reason,
      changes: oneLine(
        withoutTriageCode(briefs.get(other.ref.id)?.requirements ?? other.ref.title),
        1600,
      ),
      files: other.files?.paths ?? [],
      prUrl: summaries.find((summary) => summary.id === other.ref.id)?.prUrl ?? null,
    }));
  }

  factsOf(customerId: string, viewer: Viewer) {
    return new DispatchFactsReader(this.deps).factsOf(customerId, viewer);
  }

  private async readReport(customerId: string, viewer: Viewer): Promise<DispatchReport> {
    const { facts, work } = await observeRuntimeOperation('dispatch.facts', () =>
      this.factsOf(customerId, viewer),
    );
    const acts = await this.deps.store.acts(customerId);
    const held = await this.heldOf(customerId, acts, work);
    const headers = new Map(Object.entries(work.view.workItems));
    const repositories = new Map(Object.entries(work.view.repositories));
    const displayOf = (id: string | null): string | null =>
      id === null
        ? null
        : (headers.get(id)?.displayNumber ??
          facts.workItems.find((w) => w.ref.id === id)?.ref.displayNumber ??
          null);
    return reportOf({
      facts,
      acts,
      acted: await this.actedOf(customerId, facts, viewer),
      workItemDisplayOf: displayOf,
      epicDisplayOf: (id) =>
        id !== null && headers.get(id)?.kind === 'epic' ? displayOf(id) : null,
      repositoryNameOf: (id) => repositories.get(id)?.name ?? '',
      held: () => held,
      pausesItself: acts && this.deps.control !== undefined,
    });
  }

  // Why a ready draft is not started by the Dispatcher now; null when it would be.
  private async heldOf(
    customerId: string,
    acts: boolean,
    work: CustomerWork,
  ): Promise<Held | null> {
    if (!acts) return 'switched_off';
    if (!newWorkMayStart(work.status)) return 'no_new_work';
    const since = new Date(this.deps.now().getTime() - HOUR_MS);
    const actions = await this.deps.store.actionsSince(customerId, since);
    const starts = actions.filter((a) => a.kind === 'start' && a.outcome === 'done');
    return starts.length >= this.deps.settings.maxStartsPerHour ? 'hourly_cap' : null;
  }

  private async actedOf(
    customerId: string,
    facts: DispatchFacts,
    viewer: Viewer,
  ): Promise<Acted[]> {
    const since = new Date(facts.now.getTime() - this.deps.settings.actedWindowMs);
    const actions = await this.deps.store.actionsSince(customerId, since);
    const ids = [...new Set(actions.flatMap((a) => a.changeRequestId ?? []))];
    const names = new Map(
      (ids.length === 0 ? [] : await this.deps.gateway.summaries(ids, viewer)).map((s) => [
        s.id,
        s.displayNumber,
      ]),
    );
    // Every action, a resume of an interrupted park recorded by the Dispatcher's former rule 3
    // (`resume_interrupted`) among them.
    return actions.map((a) => ({
      id: a.id,
      kind: a.kind,
      changeRequest:
        a.changeRequestId === null
          ? null
          : {
              id: a.changeRequestId,
              displayNumber: names.get(a.changeRequestId) ?? 'a change request',
            },
      outcome: a.outcome,
      reason: a.reason,
      by: a.by,
      at: a.at.toISOString(),
    }));
  }

  // In the customer's frame.
  private evaluateOnce(customerId: string): Promise<void> {
    return withRunContext({ customerId }, () => this.evaluateIn(customerId));
  }

  private async evaluateIn(customerId: string): Promise<void> {
    const { facts, work, seen } = await observeRuntimeOperation('dispatch.facts', () =>
      this.factsOf(customerId, ROGO),
    );
    // Each merge seen is recorded: what releases the work that waits for it, for this
    // evaluation's next read and for the start admission alike.
    for (const merge of seen) await this.recordMergeSeen(customerId, merge);
    const impactQueued = await observeRuntimeOperation(
      'dispatch.impact.enqueue',
      () => this.enqueueImpacts(facts),
      { crs: facts.changeRequests.length },
    );
    const mergeOrdersRecorded = (await this.deps.recordMergeOrder?.(facts)) ?? 0;
    const acts = await this.deps.store.acts(customerId);
    // Acting reads accepted current advice; queued models run independently in the worker.
    const pass = acts
      ? await observeRuntimeOperation(
          'dispatch.acting',
          () => this.actingPass(customerId, facts, work),
          { crs: facts.changeRequests.length },
        )
      : { acted: [], held: null, locked: false };
    const { acted, held, locked } = pass;
    // 6.5: a hold is reported only while work waits on the Dispatcher — a draft whose turn has
    // come or one waiting at its stop point. Switched off is every customer's default; with nothing
    // waiting it holds nothing.
    const waiting = facts.changeRequests.some((cr) => cr.readiness === 'ready' || isWaiting(cr));
    const holding: Held | null = acts ? held : 'switched_off';
    this.deps.recordHeld?.(customerId, waiting ? holding : null, this.deps.now());
    // One line per evaluation (run-logging 11.2): what it saw, queued and decided.
    this.log.info('dispatch.evaluated', {
      candidates: facts.changeRequests.length,
      mergesSeen: seen.length,
      impactQueued,
      mergeOrdersRecorded,
      acts,
      held,
      ...(locked && { lockBusy: true }),
      decisions: acted.map((a) => ({
        kind: a.kind,
        changeRequestId: a.changeRequestId,
        outcome: a.outcome,
      })),
    });
    if (seen.length > 0 || impactQueued > 0 || mergeOrdersRecorded > 0 || acted.length > 0)
      await this.changed(customerId);
    else this.invalidate(customerId);
  }

  private async currentFacts(customerId: string): Promise<DispatchFacts> {
    const { facts } = await observeRuntimeOperation('dispatch.facts', () =>
      this.factsOf(customerId, ROGO),
    );
    return facts;
  }

  private async recordMergeSeen(
    customerId: string,
    merge: { changeRequestId: string; sha: string },
  ): Promise<void> {
    await this.deps.store.recordMergeSeen({ ...merge, customerId });
  }

  // One acting pass of a customer the Dispatcher acts for.
  private async actingPass(
    customerId: string,
    now: DispatchFacts,
    work: CustomerWork,
  ): Promise<{ acted: ActOutcome[]; held: Held | null; locked: boolean }> {
    const held = await this.heldOf(customerId, true, work);
    const control = this.deps.control;
    // The pass reads resume → unblock → run next → start (_plans/dispatcher-keeps-work-moving.md
    // 6.7): pause and resume (2), `unblock_cr` for what is stuck or parked (3), `next_to_run` (6,
    // the stop point's design redo — act 5 — among its acts), then the stop point's release (4),
    // then starts (1) — a pass frees implementation slots in order
    // (_plans/mvp-rework/10-cr-orchestration.md).
    const release = control?.release;
    const stopDeps =
      release === undefined
        ? null
        : {
            store: this.deps.store,
            facts: () => this.currentFacts(customerId),
            control: { release: release.bind(control) },
            byId: actorId(DISPATCHER),
            log: this.log,
          };
    const unblock = this.deps.unblock;
    const nextToRun = this.deps.nextToRun;
    let nextResult: NextToRunResult | null = null;
    let unblockPending = 0;
    const pass = await this.deps.withActingLock(customerId, async () => {
      const resumed =
        control === undefined
          ? []
          : await pauseOn(now, held, {
              store: this.deps.store,
              control,
              byId: actorId(DISPATCHER),
              log: this.log,
            });
      // Then unblock what is stuck or parked, and move one held change request (5.1) — not in
      // a pass where unblock_cr acted already: one act per repository per pass.
      const unblocked =
        unblock === undefined
          ? []
          : await this.unblockStuck(now, held, unblock, () => {
              unblockPending += 1;
            });
      const ran =
        nextToRun === undefined || unblocked.some((a) => a.outcome === 'done')
          ? []
          : await this.runNext(now, held, nextToRun, (r) => (nextResult = r));
      return [
        ...resumed,
        ...unblocked,
        ...ran,
        ...(stopDeps === null ? [] : await releaseOn(now, held, stopDeps)),
        ...(await actOn(
          now,
          held,
          {
            store: this.deps.store,
            starter: this.deps.starter,
            by: DISPATCHER,
            byId: actorId(DISPATCHER),
            maxStartsPerHour: this.deps.settings.maxStartsPerHour,
            log: this.log,
          },
          ROGO,
        )),
      ];
    });
    const locked = pass === null;
    const acted = pass ?? [];
    if (acted.some((action) => action.kind === 'release' && action.outcome === 'done'))
      await this.deps.recordMergeOrder?.(await this.currentFacts(customerId));
    if (
      pass !== null &&
      [...now.repositorySettings.values()].some((settings) => settings.decision === 'shadow')
    )
      await this.recordShadow(customerId, now, acted);
    // 5.4: work waits, nothing runs, and neither service could act — a person must.
    if (!locked && held === null)
      await this.noteStall(
        customerId,
        stallOf(
          now,
          nextResult,
          acted.filter((a) => a.kind !== 'pause' && a.outcome === 'done').length,
          unblockPending,
        ),
      );
    return { acted, held, locked };
  }

  // A shadow repository's pass: what the Dispatcher would have released, beside what it did.
  private async recordShadow(
    customerId: string,
    now: DispatchFacts,
    acted: readonly ActOutcome[],
  ): Promise<void> {
    const comparison = shadowOf(
      now,
      acted
        .filter((action) => action.kind === 'release' && action.outcome === 'done')
        .map((action) => action.changeRequestId),
    );
    for (const proposed of comparison.proposed)
      await this.deps.store.recordAction({
        customerId,
        kind: 'shadow_release',
        changeRequestId: proposed.changeRequestId,
        workItemId: null,
        outcome: 'done',
        reason: JSON.stringify({ at: comparison.at, ...proposed }),
        by: actorId(DISPATCHER),
      });
    await this.deps.store.recordAction({
      customerId,
      kind: 'shadow_comparison',
      changeRequestId: null,
      workItemId: null,
      outcome: 'done',
      reason: JSON.stringify(comparison),
      by: actorId(DISPATCHER),
    });
  }

  // `unblock_cr` (act) for every stuck running change request and every blocked one (5.1), once
  // each a pass, as the Dispatcher: its own rows decide whether anything is sent; a person's turn,
  // pause or review is not its. Only `switched_off` and `no_new_work` hold it (an hourly start cap
  // starts nothing here). One failing never stops the rest.
  private async unblockStuck(
    facts: DispatchFacts,
    held: Held | null,
    unblock: Pick<IUnblock, 'unblock'>,
    // Called for each one `unblock_cr` waits to act on by itself (a grace period, a backoff).
    pending: () => void,
  ): Promise<ActOutcome[]> {
    const parks = this.deps.parks;
    // Unread, only the stuck ones are asked this pass.
    const blocked = new Set(
      parks === undefined
        ? []
        : await parks.blocked().catch((error: unknown) => {
            this.deps.warn('dispatch.parks.unread', { err: error });
            return [];
          }),
    );
    const out: ActOutcome[] = [];
    // One act per repository per pass (5.1): once one acted in a repository, the rest of it are
    // read this pass (what they would do is recorded) and acted on in the next.
    const actedIn = new Set<string>();
    for (const cr of facts.changeRequests) {
      if (cr.ref.state !== 'stuck' && !blocked.has(cr.ref.id)) continue;
      try {
        const result = await withRunContext({ changeRequestId: cr.ref.id }, () =>
          unblock.unblock({
            changeRequestId: cr.ref.id,
            mode: actedIn.has(cr.ref.repositoryId) ? 'read' : 'act',
            by: actorId(DISPATCHER),
            held: held === 'switched_off' || held === 'no_new_work' ? held : null,
          }),
        );
        if (result.outcome === 'waiting') pending();
        const outcome = unblockOutcomeOf(result.outcome);
        if (outcome === 'done') actedIn.add(cr.ref.repositoryId);
        if (outcome !== null) {
          out.push({
            kind: 'unblock',
            changeRequestId: cr.ref.id,
            outcome,
            reason: `${result.action}: ${result.outcomeDetail ?? result.why}`.slice(0, 600),
          });
        }
      } catch (error) {
        this.log.error('dispatch.act.failed', {
          kind: 'unblock',
          changeRequestId: cr.ref.id,
          err: error,
        });
      }
    }
    return out;
  }

  // `next_to_run` (act) through its already-locked entry point (5.1): at most one act a pass.
  private async runNext(
    facts: DispatchFacts,
    held: Held | null,
    nextToRun: Pick<NextToRunService, 'runLocked'>,
    seen: (result: NextToRunResult) => void,
  ): Promise<ActOutcome[]> {
    try {
      const result = await nextToRun.runLocked(
        facts.customerId,
        { mode: 'act', by: actorId(DISPATCHER) },
        ROGO,
        { facts, held },
      );
      seen(result);
      const acted = result.acted;
      if (acted === null) return [];
      const reason = acted.reason === null ? acted.action : `${acted.action}: ${acted.reason}`;
      return [
        {
          kind: 'next_to_run',
          changeRequestId: acted.changeRequestId,
          outcome: acted.outcome,
          reason: reason.slice(0, 600),
        },
      ];
    } catch (error) {
      this.log.error('dispatch.act.failed', { kind: 'next_to_run', err: error });
      return [];
    }
  }

  // A stall recorded for the `dispatch.progress` check, and notified once when it is new: a warn
  // line naming the one action and its evidence, and `notifyStall` (a `cr.signal.stuck`).
  private async noteStall(customerId: string, stall: Stall | null): Promise<void> {
    const recorder = this.deps.recordStall;
    if (recorder === undefined) return;
    const fresh = recorder(customerId, stall, this.deps.now());
    if (!fresh || stall === null) return;
    await withRunContext({ changeRequestId: stall.changeRequestId }, async () => {
      this.deps.warn('dispatch.stall', {
        root: stall.display,
        action: stall.action,
        evidence: stall.evidence,
      });
      await this.deps.notifyStall?.(stall).catch((error: unknown) => {
        this.log.error('dispatch.stall.notify_failed', { err: error });
      });
    });
  }

  // The customer's facts and what holds acting now: `next_to_run`'s read (its public entry).
  async factsAndHeld(
    customerId: string,
    viewer: Viewer,
  ): Promise<{ facts: DispatchFacts; held: Held | null }> {
    const { facts, work } = await observeRuntimeOperation('dispatch.facts', () =>
      this.factsOf(customerId, viewer),
    );
    const acts = await this.deps.store.acts(customerId);
    return { facts, held: await this.heldOf(customerId, acts, work) };
  }

  // The customer a change request belongs to.
  customerOf(changeRequestId: string, viewer: Viewer): Promise<string> {
    return this.customerOfChangeRequest(changeRequestId, viewer);
  }

  private async enqueueImpacts(facts: DispatchFacts): Promise<number> {
    return (await this.deps.impactScoring?.enqueueNeeded(facts)) ?? 0;
  }
}

let _service: DispatchService | undefined;

export function registerDispatchService(service: DispatchService): void {
  _service = service;
}

export function getDispatchService(): DispatchService {
  if (!_service) throw new Error('DispatchService not wired. Call wireApiPorts() first.');
  return _service;
}

export function resetDispatchService(): void {
  _service = undefined;
}
