import { nextStart } from './decide/decide.js';
// The Dispatcher's one list of unattended acts (work-chains-and-dispatcher, Constraint 13).
// 1. Start designs unless a predecessor ended, under the switch and hourly cap. Degree mode
//    asks no overlap hold; legacy hold/shadow keeps the old start path.
// 2. In degree mode, resume remaining Dispatcher pauses when their design is current; never
//    create a new pause. Legacy hold/shadow may still pause code, with a separate design guard.
// 3. Interrupted parks belong to unblock_cr, not this module.
// 4. Release nextStart's lowest eligible degree, then longest wait, one at a time with a fresh
//    read after each claim. Resend only an exact-arrival claim whose signal was not known.
// 5. Design redos belong to next_to_run's currency decision and its guarded history.
// 6. next_to_run moves one held root through its own lock and current offers.
// 7. unblock_cr handles stuck/blocked work through its own safe-row policy.
// Nothing acts on stepped-in work. All attempts are recorded; scores/order are inputs and
// receipts of the pass, never model calls under admission's lock.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { withRunContext } from '../../run-context.js';
import type { Viewer } from '../../shared/core/domain/access-scope.js';
import type { RecordedActor } from '../../shared/core/domain/actor.js';
import { AlreadyStartedError } from '../../shared/core/domain/errors.js';
import {
  StartRefusedError,
  type WorkItemChangeRequests,
} from '../../work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { currencyOf, type DesignStep } from './design-currency/currency.js';
import {
  type DispatchChangeRequest,
  type DispatchFacts,
  isWaiting,
  ownerHeld,
  releaseClaimed,
  repositorySettingsOf,
  type StartedWork,
} from './facts/facts.js';
import { inCodeMap } from './facts/meet.js';
import { holdIn, type Pause, pausesOf, permitted } from './overlap/hold.js';
import { implementingWork, runningWork, startedWorkOf } from './overlap/work.js';
import type {
  ControlSent,
  IDispatcherControl,
  RefusalDetail,
} from './ports/DispatcherControl.port.js';
import type {
  DispatchActionKind,
  IDispatchStore,
  StoredAction,
  StoredDispatcherPause,
} from './ports/DispatchStore.port.js';
import { releaseHold } from './release-hold.js';
import type { Held } from './rules/next.js';

const HOUR_MS = 60 * 60 * 1000;

// Production reads the owning CR's frozen policy; a number keeps pure callers
// and fixtures able to state their allowance directly.
export type PerCrBound = number | ((changeRequestId: string) => Promise<number>);

// The Dispatcher's log lines (run-logging 11.2): `dispatch.act` per outcome (info) and
// `dispatch.act.failed` with `err` before a failed act's row (error), each in the change
// request's frame, which writes its ids. Absent: nothing is logged.
export interface ActLog {
  info: (message: string, fields: Record<string, unknown>) => void;
  error: (message: string, fields: Record<string, unknown>) => void;
}

// Run `fn` in the change request's frame: every line inside carries its ids.
function inFrameOf<T>(cr: DispatchChangeRequest, fn: () => Promise<T>): Promise<T> {
  return withRunContext(
    {
      changeRequestId: cr.ref.id,
      ...(cr.ref.workItemId !== null && { workItemId: cr.ref.workItemId }),
    },
    fn,
  );
}

// A failed act, with its error, before its row is written.
function actFailed(log: ActLog | undefined, kind: ActOutcome['kind'], error: unknown): void {
  log?.error('dispatch.act.failed', { kind, err: error });
}

// What came of one act, once its row is written.
function noteActed(log: ActLog | undefined, outcome: ActOutcome, detail?: RefusalDetail): void {
  log?.info('dispatch.act', {
    kind: outcome.kind,
    outcome: outcome.outcome,
    reason: outcome.reason,
    ...(detail === undefined ? {} : { detail }),
  });
}

export interface ActDeps {
  store: Pick<IDispatchStore, 'recordAction' | 'actionsSince'>;
  starter: Pick<WorkItemChangeRequests, 'startLinked'>;
  by: RecordedActor;
  byId: string;
  maxStartsPerHour: number;
  log?: ActLog;
}

export interface ActOutcome {
  kind:
    | Extract<DispatchActionKind, 'start' | 'pause' | 'resume' | 'release'>
    | 'unblock'
    | 'next_to_run';
  changeRequestId: string;
  outcome: 'done' | 'refused' | 'failed';
  reason: string | null;
}

// Whether it may start by itself: its turn has come, every functional area it declared is still
// in the code map (a former id is not gone, it is what it became: `inCodeMap` resolves it; step
// 2.4), and it is not held (`hold.ts`: an overlap with started work, or a code map that cannot be
// trusted). Out of date or not — what landed, or a basis that cannot be read — it starts fresh
// (5.5): a draft's branch is cut at its start.
export function mayStartAlone(cr: DispatchChangeRequest, facts: DispatchFacts): boolean {
  return startRefusal(cr, facts) === null;
}

// The first of `mayStartAlone`'s conditions that fails, in words, with the started work a hold
// waits for; null when it may start. The targeted start (`DispatchService.startCheck`) reads it.
export function startRefusal(
  cr: DispatchChangeRequest,
  facts: DispatchFacts,
): { reason: string; waitsFor: string[] } | null {
  const degreeMode = repositorySettingsOf(facts, cr.ref.repositoryId).decision === 'degree';
  if (
    cr.ref.started ||
    cr.stepped === true ||
    cr.readiness === null ||
    cr.readiness === 'ended' ||
    (!degreeMode && cr.readiness !== 'ready')
  ) {
    return {
      reason:
        cr.readiness === null
          ? 'it is not a draft waiting to start'
          : `its turn has not come (${cr.readiness})`,
      waitsFor: [],
    };
  }
  if (ownerHeld(facts, cr)) {
    return { reason: 'it is on hold by the product owner', waitsFor: [] };
  }
  const tree = facts.trees.get(cr.ref.repositoryId);
  const gone = tree?.hasCodeMap === true ? cr.declared.filter((id) => !inCodeMap(tree, id)) : [];
  if (gone.length > 0) {
    return { reason: `a functional area it declared is gone: ${gone.join(', ')}`, waitsFor: [] };
  }
  // With a stop point designs run in parallel: neither an overlap nor an untrusted code map holds
  // the start (the release asks both).
  if (degreeMode || stopsOn(facts, cr)) return null;
  const hold = holdIn(facts, cr);
  if (!hold.held) return null;
  return {
    reason:
      hold.reason === 'code_map_invalid'
        ? "its repository's code map cannot be trusted"
        : 'it meets started work it has no permission to run beside',
    waitsFor: hold.waitsFor.map((w) => w.changeRequestId),
  };
}

// Whether its repository starts with a stop point (`dispatcher.stopAfter`): its start asks no hold.
function stopsOn(facts: DispatchFacts, cr: DispatchChangeRequest): boolean {
  const settings = repositorySettingsOf(facts, cr.ref.repositoryId);
  return settings.decision === 'degree' || settings.stopAfter !== 'none';
}

function reasonOf(error: unknown): string {
  return errorMessage(error).slice(0, 600);
}

// One start through the chain: what came of it, and whether the draft is started work now (it
// started, or someone started it first).
async function startOneOf(
  cr: DispatchChangeRequest,
  deps: Pick<ActDeps, 'starter' | 'by' | 'log'>,
  viewer: Viewer,
): Promise<{ outcome: ActOutcome; startedWork: boolean }> {
  try {
    await deps.starter.startLinked(cr.ref.id, { by: deps.by }, viewer);
    return {
      outcome: { kind: 'start', changeRequestId: cr.ref.id, outcome: 'done', reason: null },
      startedWork: true,
    };
  } catch (error) {
    const refused = error instanceof AlreadyStartedError || error instanceof StartRefusedError;
    if (!refused) actFailed(deps.log, 'start', error);
    return {
      outcome: {
        kind: 'start',
        changeRequestId: cr.ref.id,
        outcome: refused ? 'refused' : 'failed',
        reason: reasonOf(error),
      },
      startedWork: error instanceof AlreadyStartedError,
    };
  }
}

export async function actOn(
  facts: DispatchFacts,
  held: Held | null,
  deps: ActDeps,
  viewer: Viewer,
): Promise<ActOutcome[]> {
  if (held !== null) return [];
  const since = new Date(facts.now.getTime() - HOUR_MS);
  const actions = await deps.store.actionsSince(facts.customerId, since);
  let starts = actions.filter((a) => a.kind === 'start' && a.outcome === 'done').length;
  const due = facts.changeRequests
    .filter((cr) => mayStartAlone(cr, facts))
    .toSorted((a, b) => (a.readySince ?? '').localeCompare(b.readySince ?? ''));
  // What this pass started: started work for every draft after it (Phase 5, "In one pass").
  const startedNow: StartedWork[] = [];
  const out: ActOutcome[] = [];
  for (const cr of due) {
    if (starts >= deps.maxStartsPerHour) break;
    // A start with a stop point designs: it holds nothing and nothing holds it.
    const stops = stopsOn(facts, cr);
    if (!stops && holdIn(facts, cr, startedNow).held) continue;
    const { outcome, startedWork } = await inFrameOf(cr, async () => {
      const started = await startOneOf(cr, deps, viewer);
      await deps.store.recordAction({
        customerId: facts.customerId,
        kind: 'start',
        changeRequestId: cr.ref.id,
        workItemId: cr.ref.workItemId,
        outcome: started.outcome.outcome,
        reason: started.outcome.reason,
        by: deps.byId,
      });
      noteActed(deps.log, started.outcome);
      return started;
    });
    if (outcome.outcome === 'done') starts += 1;
    // Started (or someone started it first): started work for every draft after it — unless it
    // starts with a stop point, designing, holding nothing.
    if (startedWork && !stops) startedNow.push({ ...startedWorkOf(cr), claimed: true });
    out.push(outcome);
  }
  return out;
}

// ── pause and resume (rule 2) ───────────────────────────────────────────────

export interface PauseDeps {
  store: Pick<
    IDispatchStore,
    | 'recordAction'
    | 'actionsSince'
    | 'dispatcherPauses'
    | 'recordDispatcherPause'
    | 'recordDispatcherResume'
  >;
  control: Pick<IDispatcherControl, 'pause' | 'resume'>;
  byId: string;
  log?: ActLog;
}

// The same act refused for the same change request within the hour: not tried again until then.
function refusedLately(
  actions: readonly { kind: DispatchActionKind; changeRequestId: string | null; outcome: string }[],
  kind: 'pause' | 'resume',
  changeRequestId: string,
): boolean {
  const last = actions.find((a) => a.kind === kind && a.changeRequestId === changeRequestId);
  return last?.outcome === 'refused';
}

// One pass of rule 2: what it reads once, and what it did.
interface PausePass {
  facts: DispatchFacts;
  deps: PauseDeps;
  // The last hour's log, newest first.
  actions: StoredAction[];
  // The change requests it paused itself and has not resumed.
  live: ReadonlyMap<string, StoredDispatcherPause>;
  // What should be paused now.
  pauses: ReadonlyMap<string, Pause>;
  byId: ReadonlyMap<string, DispatchChangeRequest>;
  out: ActOutcome[];
}

// Send one pause or resume and log it; whether it was sent, and whether a refusal said the run
// is not paused (a resume's only).
function send(
  pass: PausePass,
  kind: 'pause' | 'resume',
  cr: DispatchChangeRequest,
): Promise<{ sent: boolean; notPaused: boolean }> {
  return inFrameOf(cr, () => sendIn(pass, kind, cr));
}

async function sendIn(
  pass: PausePass,
  kind: 'pause' | 'resume',
  cr: DispatchChangeRequest,
): Promise<{ sent: boolean; notPaused: boolean }> {
  const { deps, facts } = pass;
  let outcome: ActOutcome;
  let notPaused = false;
  try {
    const sent =
      kind === 'pause'
        ? await deps.control.pause(cr.ref.id, deps.byId)
        : await deps.control.resume(cr.ref.id, deps.byId);
    if (sent.sent) {
      outcome = { kind, changeRequestId: cr.ref.id, outcome: 'done', reason: null };
    } else {
      outcome = { kind, changeRequestId: cr.ref.id, outcome: 'refused', reason: sent.refused };
      notPaused = sent.notPaused === true;
    }
  } catch (error) {
    actFailed(deps.log, kind, error);
    outcome = { kind, changeRequestId: cr.ref.id, outcome: 'failed', reason: reasonOf(error) };
  }
  await deps.store.recordAction({
    customerId: facts.customerId,
    kind,
    changeRequestId: cr.ref.id,
    workItemId: cr.ref.workItemId,
    outcome: outcome.outcome,
    reason: outcome.reason,
    by: deps.byId,
  });
  noteActed(deps.log, outcome);
  pass.out.push(outcome);
  return { sent: outcome.outcome === 'done', notPaused };
}

// What a paused one still waits for: what it was paused for that is still started work with no
// permission for the pair, and whatever running work it meets now.
function stillWaitsFor(
  pass: PausePass,
  pause: StoredDispatcherPause,
  cr: DispatchChangeRequest,
): string[] {
  if (repositorySettingsOf(pass.facts, cr.ref.repositoryId).decision === 'degree') return [];
  return waitsAgainst(pass.facts, pause, cr, pass.pauses.get(cr.ref.id));
}

// The same over the facts alone, reading what the pause rule would pause it for now itself: the
// targeted resume (`DispatchService.resumeCheck`) asks this, so it and the pass agree.
export function waitsForOf(
  facts: DispatchFacts,
  pause: Pick<StoredDispatcherPause, 'waitsFor'>,
  cr: DispatchChangeRequest,
): string[] {
  if (repositorySettingsOf(facts, cr.ref.repositoryId).decision === 'degree') return [];
  const now = pausesOf(facts, runningWork(facts)).find((p) => p.changeRequestId === cr.ref.id);
  return waitsAgainst(facts, pause, cr, now);
}

// `now`: what the pause rule would pause it for today.
function waitsAgainst(
  facts: DispatchFacts,
  pause: Pick<StoredDispatcherPause, 'waitsFor'>,
  cr: DispatchChangeRequest,
  now: Pause | undefined,
): string[] {
  const started = new Map(implementingWork(facts).map((w) => [w.id, w]));
  const paused = startedWorkOf(cr);
  const carried = pause.waitsFor.filter((id) => {
    const other = started.get(id);
    return (
      other !== undefined &&
      // Either way round: a permission with the paused one as the earlier lets the pair run
      // together as well, while it has not lapsed.
      !permitted(facts, other, paused) &&
      !permitted(facts, paused, other)
    );
  });
  const meets = now?.waitsFor.map((w) => w.changeRequestId) ?? [];
  return [...new Set([...carried, ...meets])];
}

// Resume what it paused itself once nothing it waits for holds it and its design is current
// (`currencyOf`); keep the record of what still waits. One whose waits are cleared but whose design
// is not current — what landed meanwhile (the other's merge among it) not judged `unaffected`, an
// area of its design gone, a basis that cannot be read — is not this rule's: `next_to_run` owns it
// (_plans/dispatcher-keeps-work-moving.md 2.5, 6.7) and resumes or redoes it. Its record stays, and
// waits for no change request.
//
// A record whose pause is over without it closes, so `pauseNew` may pause that change request
// again should it come to overlap later: one that is no longer open (it ended — completed,
// failed or cancelled — and left the facts), and one the control finds not paused (a person
// resumed it). Nothing is sent for the first; the second's refusal is logged like any other.
async function resumeReleased(pass: PausePass): Promise<void> {
  for (const pause of pass.live.values()) {
    const cr = pass.byId.get(pause.changeRequestId);
    if (cr?.stepped === true) continue;
    if (cr === undefined) {
      await pass.deps.store.recordDispatcherResume(pause.changeRequestId);
      continue;
    }
    const waits = stillWaitsFor(pass, pause, cr);
    if (waits.length > 0 || currencyOf(cr, pass.facts).kind !== 'current') {
      if (waits.join('\n') !== pause.waitsFor.join('\n')) {
        await pass.deps.store.recordDispatcherPause({
          changeRequestId: cr.ref.id,
          customerId: pass.facts.customerId,
          waitsFor: waits,
        });
      }
      continue;
    }
    if (refusedLately(pass.actions, 'resume', cr.ref.id)) continue;
    const sent = await send(pass, 'resume', cr);
    if (sent.sent || sent.notPaused) await pass.deps.store.recordDispatcherResume(cr.ref.id);
  }
}

// Pause what came to overlap and is not paused by it already.
async function pauseNew(pass: PausePass): Promise<void> {
  for (const pause of pass.pauses.values()) {
    if (pass.live.has(pause.changeRequestId)) continue;
    const target = pass.byId.get(pause.changeRequestId);
    if (
      target === undefined ||
      target.stepped === true ||
      repositorySettingsOf(pass.facts, target.ref.repositoryId).decision === 'degree'
    )
      continue;
    const cr = pass.byId.get(pause.changeRequestId);
    if (cr === undefined || refusedLately(pass.actions, 'pause', cr.ref.id)) continue;
    const sent = await send(pass, 'pause', cr);
    if (sent.sent) {
      await pass.deps.store.recordDispatcherPause({
        changeRequestId: cr.ref.id,
        customerId: pass.facts.customerId,
        waitsFor: pause.waitsFor.map((w) => w.changeRequestId),
      });
    }
  }
}

// Pause what came to overlap earlier-started running work, and resume what the Dispatcher paused
// once nothing it waits for holds it — resumes first. `held` as for starts: only while the switch
// is on and new work may start.
export async function pauseOn(
  facts: DispatchFacts,
  held: Held | null,
  deps: PauseDeps,
): Promise<ActOutcome[]> {
  if (held === 'switched_off' || held === 'no_new_work') return [];
  const since = new Date(facts.now.getTime() - HOUR_MS);
  const live = await deps.store.dispatcherPauses(facts.customerId);
  const pass: PausePass = {
    facts,
    deps,
    actions: await deps.store.actionsSince(facts.customerId, since),
    live: new Map(live.map((p) => [p.changeRequestId, p])),
    pauses: new Map(pausesOf(facts, runningWork(facts)).map((p) => [p.changeRequestId, p])),
    byId: new Map(facts.changeRequests.map((cr) => [cr.ref.id, cr])),
    out: [],
  };
  await resumeReleased(pass);
  await pauseNew(pass);
  return pass.out;
}

// ── release (act 4) ─────────────────────────────────────────────────────────

export interface StopDeps {
  facts?: () => Promise<DispatchFacts>;
  store: Pick<IDispatchStore, 'recordAction' | 'actionsSince'>;
  control: Pick<IDispatcherControl, 'release'>;
  byId: string;
  log?: ActLog;
}

// The once-per-head key of a stop point's or a paused root's design redo, `next_to_run`'s (act 5,
// 6): its claim key and the start of its redo log row's reason, `redo:<step>:<landed head>`.
export function redoKeyOf(step: DesignStep, head: string | null): string {
  return `redo:${step}:${head ?? 'gone'}`;
}

// Its waiting change requests, longest waiting first.
function waitingOf(facts: DispatchFacts): DispatchChangeRequest[] {
  return facts.changeRequests
    .filter((cr) => isWaiting(cr))
    .toSorted((a, b) => (a.stop?.stoppedAt ?? '').localeCompare(b.stop?.stoppedAt ?? ''));
}

function logged(
  facts: DispatchFacts,
  deps: StopDeps,
  kind: 'release',
  cr: DispatchChangeRequest,
  send: () => Promise<ControlSent>,
  note: string | null,
): Promise<ActOutcome> {
  return inFrameOf(cr, () => loggedIn(facts, deps, kind, cr, send, note));
}

async function loggedIn(
  facts: DispatchFacts,
  deps: StopDeps,
  kind: 'release',
  cr: DispatchChangeRequest,
  send: () => Promise<ControlSent>,
  note: string | null,
): Promise<ActOutcome> {
  let outcome: ActOutcome;
  let detail: RefusalDetail | undefined;
  try {
    const sent = await send();
    if (!sent.sent) detail = sent.detail;
    outcome = sent.sent
      ? { kind, changeRequestId: cr.ref.id, outcome: 'done', reason: note }
      : {
          kind,
          changeRequestId: cr.ref.id,
          outcome: 'refused',
          reason: withKey(note, sent.refused),
        };
  } catch (error) {
    actFailed(deps.log, kind, error);
    outcome = {
      kind,
      changeRequestId: cr.ref.id,
      outcome: 'failed',
      reason: withKey(note, reasonOf(error)),
    };
  }
  await deps.store.recordAction({
    customerId: facts.customerId,
    kind,
    changeRequestId: cr.ref.id,
    workItemId: cr.ref.workItemId,
    outcome: outcome.outcome,
    reason: outcome.reason,
    by: deps.byId,
    ...(detail === undefined ? {} : { detail }),
  });
  noteActed(deps.log, outcome, detail);
  return outcome;
}

function withKey(key: string | null, reason: string): string {
  return (key === null ? reason : `${key} — ${reason}`).slice(0, 600);
}

// Act 4: release what waits at its stop point and nothing holds; resend a claimed one's release.
// `held` as for the pause: only `switched_off` and `no_new_work` stop it.
export async function releaseOn(
  facts: DispatchFacts,
  held: Held | null,
  deps: StopDeps,
): Promise<ActOutcome[]> {
  if (held === 'switched_off' || held === 'no_new_work') return [];
  const actions = await deps.store.actionsSince(
    facts.customerId,
    new Date(facts.now.getTime() - HOUR_MS),
  );
  return [...(await releaseWaiting(facts, deps, actions)), ...(await releaseByDegree(facts, deps))];
}

// The stop point's releases outside degree mode: each one nothing holds, and a claimed one's
// release resent.
async function releaseWaiting(
  facts: DispatchFacts,
  deps: StopDeps,
  actions: readonly StoredAction[],
): Promise<ActOutcome[]> {
  const releasedNow: StartedWork[] = [];
  const out: ActOutcome[] = [];
  for (const cr of waitingOf(facts)) {
    if (cr.stepped === true) continue;
    const { maxImplementing } = repositorySettingsOf(facts, cr.ref.repositoryId);
    if (releaseClaimed(cr)) {
      const resent = await resendClaimed(facts, deps, actions, cr, maxImplementing);
      if (resent !== null) out.push(resent);
      continue;
    }
    if (!mayRelease(cr, facts, releasedNow)) continue;
    const outcome = await logged(
      facts,
      deps,
      'release',
      cr,
      () => deps.control.release(cr.ref.id, deps.byId, { maxImplementing }),
      null,
    );
    if (outcome.outcome === 'done') {
      releasedNow.push({
        ...startedWorkOf(cr),
        claimed: false,
        releasedAt: facts.now.toISOString(),
      });
    }
    out.push(outcome);
  }
  return out;
}

// Outside degree mode and nothing holds it: released on this pass. A release refused on an
// earlier pass is asked again — the release is the one judge of whether it may go.
function mayRelease(
  cr: DispatchChangeRequest,
  facts: DispatchFacts,
  releasedNow: readonly StartedWork[],
): boolean {
  if (repositorySettingsOf(facts, cr.ref.repositoryId).decision === 'degree') return false;
  return releaseHold(cr, facts, releasedNow) === null;
}

// A claimed release whose run has not left the stop yet: sent again only once an hour, so a run
// on its way out is not sent the same arrival's release on every pass. Null: not sent now.
async function resendClaimed(
  facts: DispatchFacts,
  deps: StopDeps,
  actions: readonly StoredAction[],
  cr: DispatchChangeRequest,
  maxImplementing: number,
): Promise<ActOutcome | null> {
  if (actions.some((a) => a.kind === 'release' && a.changeRequestId === cr.ref.id)) return null;
  return await logged(
    facts,
    deps,
    'release',
    cr,
    () => deps.control.release(cr.ref.id, deps.byId, { maxImplementing, resend: true }),
    'resent: the release was claimed and its signal’s outcome is not known',
  );
}

// Degree mode: the next start the overlap degree allows, one at a time, reading the facts again
// after each.
async function releaseByDegree(facts: DispatchFacts, deps: StopDeps): Promise<ActOutcome[]> {
  const out: ActOutcome[] = [];
  const attempted = new Set<string>();
  const released: DispatchChangeRequest[] = [];
  let current = facts;
  for (;;) {
    const eligible: DispatchFacts = {
      ...current,
      changeRequests: current.changeRequests.filter(
        (cr) =>
          repositorySettingsOf(current, cr.ref.repositoryId).decision === 'degree' &&
          !attempted.has(cr.ref.id),
      ),
    };
    const decision = nextStart(eligible, released);
    if (decision === null) break;
    const cr = decision.candidate;
    attempted.add(cr.ref.id);
    const maxImplementing = repositorySettingsOf(current, cr.ref.repositoryId).maxImplementing;
    const outcome = await logged(
      current,
      deps,
      'release',
      cr,
      () => deps.control.release(cr.ref.id, deps.byId, { maxImplementing }),
      `degree ${String(decision.degree)}, allowance ${String(decision.allowance)}: ${decision.reason}`,
    );
    out.push(outcome);
    if (outcome.outcome === 'done') released.push(cr);
    if (deps.facts !== undefined) {
      current = await deps.facts();
      refreshReleased(released, current);
    }
  }
  return out;
}

// The released change requests as the fresh facts have them, in place.
function refreshReleased(released: DispatchChangeRequest[], current: DispatchFacts): void {
  for (let i = 0; i < released.length; i += 1) {
    const prior = released.at(i);
    const fresh = current.changeRequests.find((candidate) => candidate.ref.id === prior?.ref.id);
    if (fresh !== undefined) released.splice(i, 1, fresh);
  }
}
