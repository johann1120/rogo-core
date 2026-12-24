import { FakeModelCompletion } from '../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
// The Dispatcher keeps work moving — a no-stall simulation (_plans/dispatcher-keeps-work-moving.md,
// 6.6). The real `DispatchService` pass with `next_to_run` wired the way
// `test/unit/dispatch/dispatch-keeps-work-moving.spec.ts` wires it (its already-locked entry point,
// a `NextToRunService` over `FakeActionHistory`, the stall recorded by a `DispatchPulse`), over a
// random world per seed: chains of change requests, overlapping functional areas, the Dispatcher's
// pauses and a person's, a person's turn, judge outcomes (an answer, an error, `no_model`), runs
// that go stuck and signals that fail. Between passes the world moves: running work completes and
// merges, a design names a further area, code is committed, a redo takes main in, a person pauses,
// resumes, answers or acts on a raised stall, the judge's model comes and goes.
//
// The invariant, after every pass: when no started change request is moving and the Dispatcher
// holds one (a pause of its own, a ready draft it did not start), either the pass acted (a start,
// a resume, a release, a redo, an unblock act), or `recordStall` saw a stall naming a root whose
// action is a person's. The exceptions are what moves by itself, bounded: a judgement retried on a
// later pass, an act refused or failed and tried again after its wait (at most `MAX_SELF_WAIT`
// passes in a row), and a pass that only paused (kept from when `stallOf` counted a pause as
// acting; it no longer does).
//
// A stuck run `unblock_cr` escalates (`escalates`) is its own test at the end of this file: the
// work it holds is a stall a person can act on (a `stuck` blocker, `next-to-run.ts`).
//
// The same seeds with the pass built without `next_to_run` (the code of 2026-11-05) violate it:
// a root the Dispatcher paused, out of date, its judge with no model, and nothing ever moves —
// with no stall raised. Every failure message names its seed.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DispatchDeps } from '../../src/dispatch/core/DispatchService.js';
import { NextToRunService } from '../../src/dispatch/core/NextToRunService.js';
import { FakeActionHistory } from '../../src/dispatch/core/ports/__fakes__/FakeActionHistory.js';
import type {
  NextCandidate,
  NextToRunResult,
} from '../../src/dispatch/core/ports/NextToRun.port.js';
import { DispatchPulse } from '../../src/dispatch/core/pulse.js';
import type { Stall } from '../../src/dispatch/core/stall.js';
import {
  registerFunctionalAreaStore,
  resetFunctionalAreaStore,
} from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { ASSIGNED_ASK_MODEL, configureAsk } from '../../src/models/core/ask/ask.js';
import { FakeAskLog } from '../../src/models/core/ask/ports/__fakes__/FakeAskLog.js';
import { registerAskLog, resetAskLog } from '../../src/models/core/ask/ports/AskLog.port.js';
import type {
  CompletionReply,
  IModelCompletion,
} from '../../src/models/core/ask/ports/ModelCompletion.port.js';
import {
  registerModelCompletion,
  resetModelCompletion,
} from '../../src/models/core/ask/ports/ModelCompletion.port.js';
import { registerModelUses } from '../../src/models/core/ports/ModelUses.port.js';
import { FakeDispatcherControl } from '../../src/shared/core/ports/__fakes__/FakeDispatcherControl.js';
import { FakeModelUses } from '../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import {
  areaStoreOf,
  CUSTOMER,
  codeMap,
  dispatchRig,
  REPO,
  type Rig,
  type RigCr,
} from '../_helpers/dispatch.js';
import { attachImpactWorker } from '../_helpers/impact-worker.js';
import { EVERYONE } from '../_helpers/tool-call.js';

const SEEDS = 100;
const PASSES = 36;
const PASS_MS = 5 * 60 * 1000;
// What moves by itself waits at most this many passes in a row (the judge's retry, 15 min; a
// refusal's hour).
const MAX_SELF_WAIT = 14;
const START = new Date('2026-11-03T23:00:00.000Z');

// ── a seeded PRNG ───────────────────────────────────────────────────────────

function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 1_831_565_813) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface Rand {
  next: () => number;
  chance: (p: number) => boolean;
  int: (lo: number, hi: number) => number;
  pick: <T>(xs: readonly T[]) => T;
}

function randOf(seed: number): Rand {
  const next = prng(seed);
  const pick = <T>(xs: readonly T[]): T => {
    const x = xs[Math.floor(next() * xs.length)];
    if (x === undefined) throw new Error('pick from nothing');
    return x;
  };
  return {
    next,
    chance: (p) => next() < p,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    pick,
  };
}

// ── the judge's model ───────────────────────────────────────────────────────

type ModelMode = 'none' | 'answers' | 'flaky';

// The route of the agent assigned to the `ask` step — where a question goes when nothing names a
// model (`ASSIGNED_ASK_MODEL`, since the ask step's agent answers Rogo's direct questions).
const ASSIGNED_ROUTE = ASSIGNED_ASK_MODEL.slice(0, ASSIGNED_ASK_MODEL.indexOf('/'));

// Answers `change_impact` from the world's own random stream: affects, unaffected, unsure, or an
// error (a failed judgement, retried on a later pass). Its model is `ROGO_ASK_MODEL` (`setModel`);
// the world assigns no agent to the ask step, so with that model gone nothing answers: the
// assigned route is not wired and the judgement is `no_model`.
class SimJudge extends FakeModelCompletion implements IModelCompletion {
  override hostsTools(_route: string): boolean {
    return false;
  }
  rand: Rand = randOf(0);

  override hasRoute(route: string): Promise<boolean> {
    return Promise.resolve(route !== ASSIGNED_ROUTE);
  }

  override routeIsBilled(): Promise<boolean> {
    return Promise.resolve(false);
  }

  override complete(): Promise<CompletionReply> {
    const roll = this.rand.next();
    if (roll < 0.15) return Promise.reject(new Error('sim: the provider failed'));
    let verdict = 'unsure';
    if (roll < 0.45) verdict = 'affects';
    else if (roll < 0.8) verdict = 'unaffected';
    const redo =
      verdict === 'affects' ? this.rand.pick(['detailed_design', 'high_level_design', null]) : null;
    return Promise.resolve({
      content: JSON.stringify({ verdict, reason: `Judged ${verdict}.`, redo, note: '' }),
      responseId: null,
      answeredModel: null,
      inputTokens: 1,
      cachedInputTokens: 0,
      outputTokens: 1,
    });
  }
}

const judge = new SimJudge();

function setModel(on: boolean): void {
  configureAsk({ defaultModel: on ? 'fake/judge' : null, timeoutMs: 2000, captureContent: false });
}

// ── the world ───────────────────────────────────────────────────────────────

const AREAS = ['payments', 'refunds', 'ledger'] as const;
type Area = (typeof AREAS)[number];
const AREA_DIR: ReadonlyMap<Area, string> = new Map([
  ['payments', 'payments'],
  ['refunds', 'payments/refunds'],
  ['ledger', 'ledger'],
]);

interface SimCr {
  readonly rig: RigCr;
  readonly after: SimCr | null;
  // The pass it appears on (a draft linked later).
  readonly appearsAt: number;
  started: boolean;
  completed: boolean;
  personPaused: boolean;
  // Parked on a person's answer (`yours`).
  parked: boolean;
  stuck: boolean;
  // `unblock_cr` escalated its stuck spell to a person.
  escalated: boolean;
  // `unblock_cr`'s answer for its current stuck spell, decided once.
  unblockRetries: boolean | null;
}

interface PassRecord {
  stall: Stall | null | undefined;
  next: NextToRunResult | null;
  held: string | null | undefined;
}

interface Violation {
  readonly seed: number;
  readonly pass: number;
  readonly world: string;
  // The 2026-11-05 shape: a root the Dispatcher paused that waits for no change request (held by
  // what landed alone), its judgement `no_model`.
  readonly noModelRoot: boolean;
}

interface SeedResult {
  readonly violations: Violation[];
  readonly passes: number;
  readonly acted: number;
  readonly stalls: number;
  readonly selfWaits: number;
  readonly latePauses: number;
  readonly longestStill: number;
}

class World {
  readonly crs: SimCr[] = [];
  head: string;
  pass = 0;
  // The stall a person may answer between passes.
  lastStall: Stall | null = null;
  unblockActs = 0;
  // What this pass recorded: its stall, `next_to_run`'s result, what held every start.
  readonly record: PassRecord = { stall: undefined, next: null, held: undefined };

  constructor(
    readonly seed: number,
    readonly rand: Rand,
    readonly rig: Rig,
    readonly control: FakeDispatcherControl,
    readonly model: ModelMode,
    readonly escalates: boolean,
  ) {
    this.head = rig.init;
  }

  newPass(): void {
    this.record.stall = undefined;
    this.record.next = null;
    this.record.held = undefined;
  }

  now(): Date {
    return new Date(START.getTime() + this.pass * PASS_MS);
  }

  // Change requests of the world: some started by a person already, some drafts, some coming after
  // another (a chain), some linked later on.
  populate(): void {
    const count = this.rand.int(3, 7);
    for (let i = 0; i < count; i += 1) this.add(i);
  }

  // Where the i-th change request sits: after another, started by a person, or linked later.
  private placeOf(): { after: SimCr | null; preStarted: boolean; appearsAt: number } {
    const earlier = this.crs.filter((c) => c.appearsAt === 0);
    if (earlier.length > 0 && this.rand.chance(0.3)) {
      return { after: this.rand.pick(earlier), preStarted: false, appearsAt: 0 };
    }
    if (this.rand.chance(0.4)) return { after: null, preStarted: true, appearsAt: 0 };
    return {
      after: null,
      preStarted: false,
      appearsAt: this.rand.chance(0.3) ? this.rand.int(1, 12) : 0,
    };
  }

  private add(i: number): void {
    const n = 100 + i;
    const declared = this.rand.chance(0.35)
      ? [this.rand.pick(AREAS), this.rand.pick(AREAS)]
      : [this.rand.pick(AREAS)];
    const { after, preStarted, appearsAt } = this.placeOf();
    const rig = this.rig.cr(n, {
      status: preStarted ? 'design_review' : 'draft',
      ...(preStarted && {
        stop: { after: 'detailed_design', stoppedAt: null, releasedAt: START.toISOString() },
      }),
      declared: [...new Set(declared)],
      predecessors: after === null ? [] : [after.rig.id],
      readiness:
        after === null ? { kind: 'ready', since: START.toISOString() } : { kind: 'waits', on: [] },
      basis: {
        baseSha: preStarted ? this.rig.init : null,
        createdAt: START.toISOString(),
        startedAt: preStarted ? new Date(START.getTime() + i * 3000).toISOString() : null,
      },
    });
    if (appearsAt > 0) this.rig.gateway.setStatus(rig.id, 'cancelled');
    this.crs.push({
      rig,
      after,
      appearsAt,
      started: preStarted,
      completed: false,
      personPaused: false,
      parked: false,
      stuck: false,
      escalated: false,
      unblockRetries: null,
    });
  }

  live(): Set<string> {
    return new Set(
      this.rig.store.pauses.filter((p) => p.resumedAt === null).map((p) => p.changeRequestId),
    );
  }

  open(): SimCr[] {
    return this.crs.filter((c) => c.started && !c.completed);
  }

  // Each started change request's in-flight state, as the view reads it.
  sync(): void {
    const live = this.live();
    for (const c of this.crs) {
      if (!c.started || c.completed) continue;
      if (c.stuck) c.rig.state = 'stuck';
      else if (c.parked) c.rig.state = 'yours';
      else if (c.personPaused || live.has(c.rig.id)) c.rig.state = 'paused';
      else c.rig.state = 'moving';
    }
  }

  moving(): boolean {
    return this.open().some((c) => c.rig.state === 'moving');
  }

  // What the Dispatcher holds: its own live pauses, and ready drafts it did not start.
  held(): string[] {
    const live = this.live();
    const out: string[] = [];
    for (const c of this.crs) {
      if (c.completed || c.appearsAt > this.pass) continue;
      if (c.started && live.has(c.rig.id)) out.push(`CR-${String(c.rig.n)}`);
      if (!c.started && c.rig.readiness?.kind === 'ready') out.push(`CR-${String(c.rig.n)}`);
    }
    return out;
  }

  // What came of the pass's own acts: starts, redos (main taken in), resumes.
  applyActs(startedBefore: number, redosBefore: number): void {
    for (const id of this.rig.gateway.started.slice(startedBefore)) {
      const c = this.crs.find((x) => x.rig.id === id);
      if (c === undefined) continue;
      c.started = true;
      c.rig.basis = { ...c.rig.basis, baseSha: this.head, startedAt: this.now().toISOString() };
    }
    for (const redo of this.control.redos.slice(redosBefore)) {
      const c = this.crs.find((x) => x.rig.id === redo.changeRequestId);
      if (c !== undefined) c.rig.basis = { ...c.rig.basis, baseSha: this.head };
    }
  }

  private file(area: Area): string {
    return `${AREA_DIR.get(area) ?? area}/f${String(this.rand.int(1, 999))}.ts`;
  }

  private areasOf(c: SimCr): Area[] {
    return c.rig.declared.filter((a): a is Area => (AREAS as readonly string[]).includes(a));
  }

  // Between passes the world moves.
  async step(): Promise<void> {
    const r = this.rand;
    const live = this.live();
    for (const c of this.open()) {
      if (c.rig.state === 'moving') this.runOn(c);
      else this.waitOn(c);
    }
    // Work outside every change request lands on main.
    if (r.chance(0.1)) {
      this.head = this.rig.baseMoves.land(REPO, [this.file(r.pick(AREAS))], this.now());
    }
    // Drafts linked later.
    for (const c of this.crs.filter((x) => x.appearsAt === this.pass + 1)) {
      this.rig.gateway.setStatus(c.rig.id, 'draft');
      c.rig.readiness = { kind: 'ready', since: this.now().toISOString() };
    }
    // A person acts on the stall raised.
    if (this.lastStall !== null && r.chance(0.25)) await this.answerStall(this.lastStall, live);
    // The judge's model comes and goes.
    if (this.model === 'flaky' && r.chance(0.15)) setModel(r.chance(0.5));
    // A signal fails for a pass.
    this.control.fail = r.chance(0.03) ? new Error('sim: the control route failed') : null;
    await this.rig.baseMoves.refresh(REPO);
  }

  // A running change request completes and merges, goes stuck, commits code, finds a further area
  // in its design, is paused by a person, or parks on a person's answer.
  private runOn(c: SimCr): void {
    const r = this.rand;
    if (r.chance(0.12)) {
      this.complete(c);
      return;
    }
    if (r.chance(0.04)) {
      c.stuck = true;
      c.escalated = false;
      // `unblock_cr` retries it, or (where the world lets it) escalates it to a person.
      c.unblockRetries = r.chance(0.6) || !this.escalates;
      return;
    }
    if (r.chance(0.08)) c.rig.changed = this.areasOf(c).map((areaId) => ({ areaId, files: 1 }));
    if (r.chance(0.05)) {
      const more = r.pick(AREAS);
      if (!c.rig.declared.includes(more)) c.rig.declared = [...c.rig.declared, more];
    }
    if (r.chance(0.03)) c.personPaused = true;
    if (r.chance(0.03)) c.parked = true;
  }

  // One that does not run: a person resumes it, answers it, or mends what unblock_cr escalated.
  private waitOn(c: SimCr): void {
    const r = this.rand;
    if (c.personPaused && r.chance(0.2)) c.personPaused = false;
    if (c.parked && r.chance(0.25)) c.parked = false;
    if (c.stuck && c.escalated && r.chance(0.2)) {
      c.stuck = false;
      c.escalated = false;
    }
  }

  // It completes and merges in its areas; what comes after it is ready.
  private complete(c: SimCr): void {
    c.completed = true;
    // The view places it by its status again: done.
    delete c.rig.state;
    this.rig.gateway.setStatus(c.rig.id, 'completed');
    c.rig.done = {
      merged: false,
      prUrl: `https://example.com/pull/${String(c.rig.n)}`,
      mergeSha: null,
    };
    this.head = this.rig.baseMoves.merge(
      REPO,
      [this.areasOf(c).map((a) => this.file(a))],
      this.now(),
      c.rig.id,
    );
    for (const next of this.crs.filter((x) => x.after === c)) {
      next.rig.readiness = { kind: 'ready', since: this.now().toISOString() };
    }
  }

  // A person does what the stall names: takes main in by hand and resumes a paused root, starts a
  // held draft anyway, or ends their own hold on what the root waits for.
  private async answerStall(stall: Stall, live: Set<string>): Promise<void> {
    const root = this.crs.find((c) => c.rig.id === stall.changeRequestId);
    if (root === undefined || root.completed) return;
    if (!root.started) {
      await this.rig.gateway.start(root.rig.id, {
        by: { kind: 'user', id: 'auth0|person' },
      } as never);
      root.started = true;
      root.rig.basis = {
        ...root.rig.basis,
        baseSha: this.head,
        startedAt: this.now().toISOString(),
      };
      return;
    }
    root.rig.basis = { ...root.rig.basis, baseSha: this.head };
    root.rig.changed = [];
    if (live.has(root.rig.id)) await this.rig.store.recordDispatcherResume(root.rig.id);
    for (const c of this.open()) {
      c.personPaused = false;
      c.parked = false;
    }
  }

  // The 2026-11-05 shape: a root the Dispatcher paused that waits for no change request, held by
  // what landed alone, its judgement `no_model`.
  noModelRoot(): boolean {
    return this.rig.store.pauses.some(
      (p) =>
        p.resumedAt === null &&
        p.waitsFor.length === 0 &&
        this.rig.store.judgements.some(
          (j) => j.changeRequestId === p.changeRequestId && j.verdict === 'no_model',
        ),
    );
  }

  describe(next: NextToRunResult | null): string {
    const live = new Map(
      this.rig.store.pauses.filter((p) => p.resumedAt === null).map((p) => [p.changeRequestId, p]),
    );
    const name = (id: string) => {
      const c = this.crs.find((x) => x.rig.id === id);
      return c === undefined ? id : `CR-${String(c.rig.n)}`;
    };
    const lines = this.crs
      .filter((c) => !c.completed && c.appearsAt <= this.pass)
      .map((c) => {
        const pause = live.get(c.rig.id);
        const verdicts = this.rig.store.judgements
          .filter((j) => j.changeRequestId === c.rig.id)
          .map((j) => j.verdict);
        return [
          `CR-${String(c.rig.n)}`,
          c.started ? (c.rig.state ?? 'moving') : `draft(${c.rig.readiness?.kind ?? '-'})`,
          `[${c.rig.declared.join(',')}]`,
          c.rig.changed.length > 0 ? 'committed' : '',
          c.after === null ? '' : `after CR-${String(c.after.rig.n)}`,
          pause === undefined
            ? ''
            : `dispatcher-paused waits_for={${pause.waitsFor.map((id) => name(id)).join(',')}}`,
          c.rig.basis.baseSha === this.head ? 'basis=head' : 'basis<head',
          verdicts.length > 0 ? `judged ${verdicts.join('/')}` : '',
        ]
          .filter((s) => s !== '')
          .join(' ');
      });
    const candidates =
      next === null
        ? ['next_to_run: not in the pass']
        : next.candidates.map((c) => `  ${c.display}: ${c.action.kind} — ${c.why}`);
    return [...lines, ...candidates].join('\n    ');
  }
}

// ── one seed ────────────────────────────────────────────────────────────────

function needsPerson(c: NextCandidate): boolean {
  if (c.action.kind === 'escalate' || c.approvalNeeded) return true;
  return (
    c.action.kind === 'wait' &&
    c.blockers.some((b) => b.kind === 'person_owned' || b.kind === 'stuck')
  );
}

// What moves by itself: a judgement on a later pass, an act refused or failed and tried again.
function selfWait(next: NextToRunResult | null, attempted: boolean): boolean {
  if (attempted) return true;
  if (next === null) return false;
  return next.candidates.some(
    (c) =>
      c.action.kind === 'wait' &&
      (c.action.why.startsWith('what landed since its basis is judged') ||
        c.action.why.includes('was refused within the hour')),
  );
}

interface SeedOptions {
  // The pass with `next_to_run` in it (false: the pass of 2026-11-05).
  readonly nextToRun: boolean;
  // A stuck run `unblock_cr` cannot retry, escalated to a person (false: it always retries).
  readonly escalates: boolean;
}

// The unblock_cr a pass asks for every stuck change request: it retries the step (the run moves
// again), or escalates the spell to a person.
function unblockOf(holder: { world?: World }): NonNullable<DispatchDeps['unblock']> {
  return {
    unblock: (input) => {
      const world = holder.world;
      const c = world?.crs.find((x) => x.rig.id === input.changeRequestId);
      let outcome: 'acted' | 'escalated' | 'nothing' = 'nothing';
      let action = 'wait';
      if (world !== undefined && c?.stuck === true && c.unblockRetries === true) {
        c.stuck = false;
        c.unblockRetries = null;
        world.unblockActs += 1;
        outcome = 'acted';
        action = 'retry_step';
      } else if (c?.stuck === true) {
        c.escalated = true;
        outcome = 'escalated';
        action = 'escalate';
      }
      return Promise.resolve({ outcome, action, why: 'sim', outcomeDetail: null } as never);
    },
  };
}

// The rig with the pass wired as the root wires it (`dispatch-keeps-work-moving.spec.ts`): each
// pass's stall, `next_to_run` result and hold recorded on the world.
async function rigOf(
  options: SeedOptions,
  holder: { service?: NextToRunService; world?: World },
): Promise<{ rig: Rig; control: FakeDispatcherControl }> {
  const control = new FakeDispatcherControl();
  const pulse = new DispatchPulse();
  const record = (): PassRecord => {
    if (holder.world === undefined) throw new Error('no world');
    return holder.world.record;
  };
  const rig = await dispatchRig({
    control,
    settings: { maxStartsPerHour: 1000, judgeMaxPerDay: 1000 },
    unblock: unblockOf(holder),
    ...(options.nextToRun && {
      nextToRun: {
        runLocked: async (customerId, opts, given) => {
          if (holder.service === undefined) throw new Error('not built');
          const result = await holder.service.runLocked(customerId, opts, given);
          record().next = result;
          return result;
        },
      },
    }),
    recordStall: (customerId, stall, at) => {
      record().stall = stall;
      return pulse.recordStall(customerId, stall, at);
    },
  });
  // What holds every start this pass (switched off, no new work, the hourly cap).
  const recordHeld: DispatchDeps['recordHeld'] = (_c, held) => {
    record().held = held;
  };
  Object.assign(rig.deps, { recordHeld });
  holder.service = new NextToRunService({
    facts: (customerId) => rig.service.factsAndHeld(customerId, EVERYONE),
    store: rig.store,
    history: new FakeActionHistory(),
    control,
    starter: rig.deps.starter,
    withActingLock: (_c, act) => act(),
    customerOf: () => Promise.resolve(CUSTOMER),
    maxRedos: 2,
    now: () => new Date(),
  });
  await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
  return { rig, control };
}

// What one pass did, read off the fakes.
interface PassSeen {
  readonly didAct: boolean;
  // An act other than a pause refused or failed: tried again after its wait.
  readonly attempted: boolean;
  // A pause sent: `stallOf` counts it as acting, so the stall is raised on the next pass.
  readonly paused: boolean;
}

// The invariant, pass after pass, with its bounded exceptions and its counts.
class Invariant {
  readonly violations: Violation[] = [];
  acted = 0;
  stalls = 0;
  selfWaits = 0;
  latePauses = 0;
  longestStill = 0;
  private selfRun = 0;
  private pauseRun = 0;
  private still = 0;

  constructor(readonly world: World) {}

  check(pass: number, seen: PassSeen): void {
    const { world } = this;
    const { stall, next } = world.record;
    const moving = world.moving();
    if (seen.didAct) this.acted += 1;
    this.still = !moving && !seen.didAct ? this.still + 1 : 0;
    this.longestStill = Math.max(this.longestStill, this.still);
    if (moving || world.held().length === 0 || seen.didAct) {
      this.fine();
      return;
    }
    // Every start held (switched off, no new work, the hourly cap): its own check names it.
    if (world.record.held !== null && world.record.held !== undefined) {
      this.fine();
      return;
    }
    const root = next?.candidates.find((c) => c.changeRequestId === stall?.changeRequestId);
    if (stall !== null && stall !== undefined && root !== undefined && needsPerson(root)) {
      this.stalls += 1;
      this.fine();
      return;
    }
    if (selfWait(next, seen.attempted) && this.selfRun < MAX_SELF_WAIT) {
      this.selfWaits += 1;
      this.selfRun += 1;
      return;
    }
    if (seen.paused && this.pauseRun < 1) {
      this.latePauses += 1;
      this.pauseRun += 1;
      return;
    }
    this.violations.push({
      seed: world.seed,
      pass,
      world: world.describe(next),
      noModelRoot: world.noModelRoot(),
    });
  }

  private fine(): void {
    this.selfRun = 0;
    this.pauseRun = 0;
  }
}

async function runSeed(seed: number, options: SeedOptions): Promise<SeedResult> {
  const rand = randOf(seed);
  judge.rand = randOf(seed ^ 24_301);
  const model: ModelMode = rand.pick(['none', 'answers', 'flaky'] as const);
  setModel(model !== 'none');
  vi.setSystemTime(START);
  const holder: { service?: NextToRunService; world?: World } = {};
  const { rig, control } = await rigOf(options, holder);
  const world = new World(seed, rand, rig, control, model, options.escalates);
  holder.world = world;
  world.populate();
  const started = world.crs.filter((c) => c.started);
  const [first, root] = started;
  if (first !== undefined && root !== undefined) {
    await rig.store.recordDispatcherPause({
      changeRequestId: root.rig.id,
      customerId: CUSTOMER,
      waitsFor: [first.rig.id],
    });
  }
  const invariant = new Invariant(world);
  const resumes = () => control.sent.filter((s) => s.signal === 'resume').length;
  const impact = attachImpactWorker(rig);
  try {
    for (let pass = 0; pass < PASSES; pass += 1) {
      world.pass = pass;
      vi.setSystemTime(world.now());
      world.sync();
      world.newPass();
      const before = {
        resumes: resumes(),
        redos: control.redos.length,
        releases: control.releases.length,
        starts: rig.gateway.started.length,
        unblock: world.unblockActs,
        actions: rig.store.actions.length,
      };
      await rig.service.evaluate(CUSTOMER);
      await impact.run();
      world.applyActs(before.starts, before.redos);
      world.sync();
      const actions = rig.store.actions.slice(before.actions);
      invariant.check(pass, {
        didAct:
          resumes() > before.resumes ||
          control.redos.length > before.redos ||
          control.releases.length > before.releases ||
          rig.gateway.started.length > before.starts ||
          world.unblockActs > before.unblock,
        attempted: actions.some(
          (a) => a.kind !== 'pause' && (a.outcome === 'failed' || a.outcome === 'refused'),
        ),
        paused: actions.some((a) => a.kind === 'pause' && a.outcome === 'done'),
      });
      world.lastStall = world.record.stall ?? null;
      await world.step();
    }
  } finally {
    await impact.stop();
  }
  const { violations, acted, stalls, selfWaits, latePauses, longestStill } = invariant;
  return { violations, passes: PASSES, acted, stalls, selfWaits, latePauses, longestStill };
}

function sum(results: SeedResult[], of: (r: SeedResult) => number): number {
  return results.reduce((n, r) => n + of(r), 0);
}

function report(v: Violation): string {
  return `seed ${String(v.seed)}, pass ${String(v.pass)}: nothing moves, the Dispatcher holds work, the pass did not act and raised no stall a person can act on\n    ${v.world}`;
}

// ── the suite ───────────────────────────────────────────────────────────────

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  registerModelCompletion(judge);
  registerModelUses(new FakeModelUses());
  registerAskLog(new FakeAskLog());
  registerFunctionalAreaStore(areaStoreOf(new Map([[REPO, await codeMap()]])));
});

afterAll(() => {
  vi.useRealTimers();
  resetModelCompletion();
  resetAskLog();
  resetFunctionalAreaStore();
});

describe('the Dispatcher keeps work moving: no stall goes unraised (6.6)', () => {
  const seeds = Array.from({ length: SEEDS }, (_, i) => 1000 + i * 7919);
  const all = async (options: SeedOptions): Promise<SeedResult[]> => {
    const results: SeedResult[] = [];
    for (const seed of seeds) results.push(await runSeed(seed, options));
    return results;
  };

  it(`with next_to_run in the pass, every one of ${String(SEEDS)} seeds × ${String(PASSES)} passes either runs work, acts, or raises a stall naming a person's action`, async () => {
    const results = await all({ nextToRun: true, escalates: false });
    const violations = results.flatMap((r) => r.violations);
    expect(violations.map((v) => report(v)).slice(0, 3)).toEqual([]);
    // The worlds were not idle: the pass acted, stalls were raised, judgements waited.
    expect(sum(results, (r) => r.acted)).toBeGreaterThan(SEEDS);
    expect(sum(results, (r) => r.stalls)).toBeGreaterThan(0);
  });

  it('without next_to_run (the pass of 2026-11-05), the same seeds stall unraised: a paused root waits for a redo nobody sends, its judge with no model', async () => {
    const results = await all({ nextToRun: false, escalates: false });
    const violations = results.flatMap((r) => r.violations);
    expect(violations.length).toBeGreaterThan(0);
    // The 2026-11-05 shape among them: a root the Dispatcher paused, judged `no_model`.
    expect(
      violations.find((v) => v.noModelRoot),
      'no violation with a no_model root the Dispatcher paused',
    ).toBeDefined();
    // And nothing moves for a long stretch.
    expect(Math.max(...results.map((r) => r.longestStill))).toBeGreaterThanOrEqual(6);
  });

  // Found by this sim (6.6) and fixed: a stuck run `unblock_cr` escalated held the work that overlaps
  // it with no stall raised — `blockerOf` read the stuck run as `running`. It is a `stuck` blocker
  // now, and `stallOf` counts a root waiting on one as needing a person.
  it('with next_to_run, a stuck run unblock_cr escalated raises a stall for the work it holds', async () => {
    const results = await all({ nextToRun: true, escalates: true });
    const violations = results.flatMap((r) => r.violations);
    expect(violations.map((v) => report(v)).slice(0, 3)).toEqual([]);
  });
});
