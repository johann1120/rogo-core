// What a step usually costs (_plans/activity-view-rework/implementation-plan.md, 5.1): per workflow
// step, the average cost, wall time and rounds per run that ran it, and the average run, over the
// runs a window holds. Read from the stored run tree (the CR store documents' `runs`, each
// record's sessions and requests), never from the run audits, which key a step by its activity
// type and so add every phase's developer and the final review's fixer together.
//
// A step is keyed by where it sits and its own step id: a change-request step (`scope: 'cr'`) by
// its step id, a phase's step (`scope: 'phase'`) by its step id whatever the phase, so phase 1's
// and phase 2's developer are one row, and the final review's developer — a change-request step —
// another. A step's numbers are its own records and those of every step nested under it
// (implementation holds its phases' records), as the snapshot's run tree rolls a step's cost up.
// The `phase-<n>` steps themselves are no row.
//
// Every average is per run: a step's numbers in one run are summed first (phase 1's and phase 2's
// developer together), then divided by the runs that ran the step. A restarted change request's
// earlier runs are runs of their own, so a restart never doubles a step's average.
//
// Charged and estimated spend are averaged apart (CR-17, ED2): each session is split by its own
// route (`sessionCostOf`, through `recordCostsOf`), the charged usual is divided by every run that
// ran the step, and the estimated usual only by the runs whose step had no unpriced record — an
// old unpriced run counted as an estimate of 0 would make the estimated usual climb as old runs
// age out, with no change in the work. `avgCostUsd` keeps its combined meaning.
//
// Pure: the source (`RunBaselineSource`) reads the window; this only counts.

import { roundUsd } from '../../../models/core/domain/request-cost.js';
import type { RunStepKind } from '../domain/run-history.js';
import { costSessionOf, recordCostsOf, type SessionCostRow } from '../domain/snapshot-cost.js';

// ---- What the source reads ---------------------------------------------------------------------

export interface BaselineRun {
  id: string;
  changeRequestId: string;
  number: number;
  startedAt: Date;
  endedAt: Date | null;
}

export interface BaselineStep {
  id: string;
  runId: string;
  // The round it is nested in; null at the top level.
  parentRoundId: string | null;
  // The workflow step id; `phase-<n>` for a phase.
  stepKey: string;
  stepIndex: number;
  kind: RunStepKind;
}

export interface BaselineRound {
  id: string;
  runStepId: string;
  runId: string;
}

export interface BaselineRecord {
  id: string;
  runId: string | null;
  roundId: string | null;
  status: string;
  startedAt: Date | null;
  completedAt: Date | null;
}

// A session row with what its split is read from (CR-17): `api_cost_usd` (null = unpriced,
// 0 = free), its recorded auth mode and legacy route hints, its tokens.
export interface BaselineSession extends SessionCostRow {
  activityRecordId: string | null;
}

export interface BaselineRequest {
  activityRecordId: string | null;
  // The session it belongs to; its split joins it by this id.
  agentSessionId: string | null;
  costUsd: number | null;
  costSource: string | null;
  tokensCachedInput: number | null;
}

// The runs started in a window that have ended or whose change request completed, with every row
// below them.
export interface RunBaselineWindow {
  runs: BaselineRun[];
  steps: BaselineStep[];
  rounds: BaselineRound[];
  records: BaselineRecord[];
  sessions: BaselineSession[];
  requests: BaselineRequest[];
}

// ---- What it answers ---------------------------------------------------------------------------

// `cr` — a change-request step; `phase` — a phase's step, whichever phase.
export type BaselineScope = 'cr' | 'phase';

export interface StepBaseline {
  scope: BaselineScope;
  stepKey: string;
  // The runs that ran the step: every average below is divided by it, wall time excepted.
  runs: number;
  // Σ of the priced records' cost per run ÷ `runs`. An unpriced record adds nothing here and is
  // counted in `unpricedRecords`.
  avgCostUsd: number;
  // Its charged part ÷ `runs`, and its estimated part (API-equivalent) ÷ `estimatedRuns` — the
  // runs whose step had no unpriced record; 0 when there are none.
  avgChargedUsd: number;
  avgEstimatedUsd: number;
  estimatedRuns: number;
  unpricedRecords: number;
  // Its first record's start → its last record's end, per run, ÷ `timedRuns` (the runs where
  // both are known); null when none is.
  avgWallMs: number | null;
  timedRuns: number;
  // Its rounds per run (a phase step's summed over its phases) ÷ `runs`.
  avgRounds: number;
}

export interface AverageRun {
  // Σ of every priced record's cost in the run ÷ `RunBaselines.runs`.
  costUsd: number;
  // Its charged part ÷ runs, its estimated part ÷ `estimatedRuns` (the runs with no unpriced
  // record).
  chargedUsd: number;
  estimatedUsd: number;
  estimatedRuns: number;
  unpricedRecords: number;
  // The run's first record's start → its last record's end, ÷ `timedRuns`; null when none is.
  wallMs: number | null;
  timedRuns: number;
}

export interface RunBaselines {
  runs: number;
  // Null when the window holds no run.
  averageRun: AverageRun | null;
  // Change-request steps first, then phase steps; each by its first step index, then key.
  steps: StepBaseline[];
}

// ---- Counting ----------------------------------------------------------------------------------

interface Tally {
  costUsd: number;
  // The priced records' split: chargedUsd + estimatedUsd = costUsd.
  chargedUsd: number;
  estimatedUsd: number;
  // Any record unpriced in this run marks its estimate incomplete.
  unpricedRecords: number;
  firstStart: number | null;
  lastEnd: number | null;
  rounds: number;
}

function emptyTally(): Tally {
  return {
    costUsd: 0,
    chargedUsd: 0,
    estimatedUsd: 0,
    unpricedRecords: 0,
    firstStart: null,
    lastEnd: null,
    rounds: 0,
  };
}

interface RecordFacts {
  // Its priced cost and its split; 0 when it filed no session or is unpriced.
  usd: number;
  chargedUsd: number;
  estimatedUsd: number;
  unpriced: boolean;
  start: number | null;
  end: number | null;
}

function addRecord(tally: Tally, facts: RecordFacts): void {
  tally.costUsd += facts.usd;
  tally.chargedUsd += facts.chargedUsd;
  tally.estimatedUsd += facts.estimatedUsd;
  if (facts.unpriced) tally.unpricedRecords += 1;
  if (facts.start !== null) {
    tally.firstStart =
      tally.firstStart === null ? facts.start : Math.min(tally.firstStart, facts.start);
  }
  if (facts.end !== null) {
    tally.lastEnd = tally.lastEnd === null ? facts.end : Math.max(tally.lastEnd, facts.end);
  }
}

function wallOf(tally: Tally): number | null {
  if (tally.firstStart === null || tally.lastEnd === null) return null;
  return tally.lastEnd >= tally.firstStart ? tally.lastEnd - tally.firstStart : null;
}

const scopeKey = (scope: BaselineScope, stepKey: string): string => `${scope}\n${stepKey}`;

const roundTo = (value: number, places: number): number => {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
};

// One record's cost and times. A record that filed no session costs nothing and is not unpriced.
function factsOf(window: RunBaselineWindow): (record: BaselineRecord) => RecordFacts {
  const costs = recordCostsOf(
    window.records,
    window.sessions.map((s) => ({ ...costSessionOf(s), activityRecordId: s.activityRecordId })),
    window.requests,
  );
  return (record) => {
    const cost = costs.get(record.id);
    const priced = cost !== undefined && cost.usd !== null;
    return {
      usd: cost?.usd ?? 0,
      chargedUsd: priced ? cost.chargedUsd : 0,
      estimatedUsd: priced ? cost.estimatedUsd : 0,
      unpriced: cost?.unpriced ?? false,
      start: record.startedAt?.getTime() ?? null,
      end: record.completedAt?.getTime() ?? null,
    };
  };
}

interface StepRow {
  scope: BaselineScope;
  stepKey: string;
  firstIndex: number;
  // Per run id.
  tallies: Map<string, Tally>;
}

// A step's row scope, or null for a `phase-<n>` step (no row of its own).
function scopeOf(step: BaselineStep): BaselineScope | null {
  if (step.kind === 'phase') return null;
  return step.parentRoundId === null ? 'cr' : 'phase';
}

const SCOPE_ORDER: Record<BaselineScope, number> = { cr: 0, phase: 1 };

function byRowOrder(a: StepRow, b: StepRow): number {
  return (
    SCOPE_ORDER[a.scope] - SCOPE_ORDER[b.scope] ||
    a.firstIndex - b.firstIndex ||
    a.stepKey.localeCompare(b.stepKey)
  );
}

// The window's steps and rounds by id (its runs' only), and each step row's tally per run.
class StepTallies {
  readonly rows = new Map<string, StepRow>();
  private readonly steps: Map<string, BaselineStep>;
  private readonly rounds: Map<string, BaselineRound>;

  constructor(window: RunBaselineWindow) {
    const runIds = new Set(window.runs.map((run) => run.id));
    this.steps = new Map(
      window.steps.filter((s) => runIds.has(s.runId)).map((s) => [s.id, s] as const),
    );
    this.rounds = new Map(
      window.rounds.filter((r) => this.steps.has(r.runStepId)).map((r) => [r.id, r] as const),
    );
    // Every step that ran in a run, even one with no record, ran it; each adds its rounds.
    for (const step of this.steps.values()) this.tallyOf(step);
    for (const round of this.rounds.values()) {
      const step = this.steps.get(round.runStepId);
      const tally = step === undefined ? null : this.tallyOf(step);
      if (tally !== null) tally.rounds += 1;
    }
  }

  // The step's row's tally in the step's run; null for a step with no row.
  tallyOf(step: BaselineStep): Tally | null {
    const scope = scopeOf(step);
    if (scope === null) return null;
    const key = scopeKey(scope, step.stepKey);
    const row = this.rows.get(key) ?? {
      scope,
      stepKey: step.stepKey,
      firstIndex: step.stepIndex,
      tallies: new Map<string, Tally>(),
    };
    this.rows.set(key, row);
    row.firstIndex = Math.min(row.firstIndex, step.stepIndex);
    const tally = row.tallies.get(step.runId) ?? emptyTally();
    row.tallies.set(step.runId, tally);
    return tally;
  }

  // The tallies a record in the round adds to: its step's row and every enclosing step's, each
  // once however deep it sits. A malformed parent chain is followed at most once per step.
  talliesOver(roundId: string, runId: string): Set<Tally> {
    const out = new Set<Tally>();
    const seen = new Set<string>();
    let round = this.rounds.get(roundId);
    while (round !== undefined) {
      const step = this.steps.get(round.runStepId);
      if (step === undefined || seen.has(step.id)) break;
      seen.add(step.id);
      const tally = step.runId === runId ? this.tallyOf(step) : null;
      if (tally !== null) out.add(tally);
      round = step.parentRoundId === null ? undefined : this.rounds.get(step.parentRoundId);
    }
    return out;
  }
}

export function runBaselinesOf(window: RunBaselineWindow): RunBaselines {
  const tallies = new StepTallies(window);
  const facts = factsOf(window);
  const runTallies = new Map(window.runs.map((run) => [run.id, emptyTally()] as const));
  for (const record of window.records) {
    const runTally = record.runId === null ? undefined : runTallies.get(record.runId);
    if (runTally === undefined || record.runId === null) continue;
    const recordFacts = facts(record);
    addRecord(runTally, recordFacts);
    if (record.roundId === null) continue;
    for (const tally of tallies.talliesOver(record.roundId, record.runId)) {
      addRecord(tally, recordFacts);
    }
  }
  return {
    runs: window.runs.length,
    averageRun: averageRunOf([...runTallies.values()]),
    steps: [...tallies.rows.values()].toSorted(byRowOrder).map((row) => stepBaselineOf(row)),
  };
}

function averages(tallies: readonly Tally[]): {
  costUsd: number;
  chargedUsd: number;
  estimatedUsd: number;
  estimatedRuns: number;
  unpricedRecords: number;
  wallMs: number | null;
  timedRuns: number;
  rounds: number;
} {
  const runs = tallies.length;
  const walls = tallies.map((t) => wallOf(t)).filter((w): w is number => w !== null);
  const sum = (pick: (t: Tally) => number): number =>
    tallies.reduce((total, t) => total + pick(t), 0);
  // The estimate's own denominator: only runs whose estimate is complete.
  const estimated = tallies.filter((t) => t.unpricedRecords === 0);
  return {
    costUsd: runs === 0 ? 0 : roundUsd(sum((t) => t.costUsd) / runs),
    chargedUsd: runs === 0 ? 0 : roundUsd(sum((t) => t.chargedUsd) / runs),
    estimatedUsd:
      estimated.length === 0
        ? 0
        : roundUsd(estimated.reduce((total, t) => total + t.estimatedUsd, 0) / estimated.length),
    estimatedRuns: estimated.length,
    unpricedRecords: sum((t) => t.unpricedRecords),
    wallMs:
      walls.length === 0
        ? null
        : Math.round(walls.reduce((total, w) => total + w, 0) / walls.length),
    timedRuns: walls.length,
    rounds: runs === 0 ? 0 : roundTo(sum((t) => t.rounds) / runs, 2),
  };
}

function stepBaselineOf(row: StepRow): StepBaseline {
  const tallies = [...row.tallies.values()];
  const avg = averages(tallies);
  return {
    scope: row.scope,
    stepKey: row.stepKey,
    runs: tallies.length,
    avgCostUsd: avg.costUsd,
    avgChargedUsd: avg.chargedUsd,
    avgEstimatedUsd: avg.estimatedUsd,
    estimatedRuns: avg.estimatedRuns,
    unpricedRecords: avg.unpricedRecords,
    avgWallMs: avg.wallMs,
    timedRuns: avg.timedRuns,
    avgRounds: avg.rounds,
  };
}

function averageRunOf(tallies: readonly Tally[]): AverageRun | null {
  if (tallies.length === 0) return null;
  const avg = averages(tallies);
  return {
    costUsd: avg.costUsd,
    chargedUsd: avg.chargedUsd,
    estimatedUsd: avg.estimatedUsd,
    estimatedRuns: avg.estimatedRuns,
    unpricedRecords: avg.unpricedRecords,
    wallMs: avg.wallMs,
    timedRuns: avg.timedRuns,
  };
}
