// The owner's facts about one change request (_plans/activity-view-rework/implementation-plan.md,
// 6.1): every run and what it cost, the money spent over time, each restart and what the run before
// it cost, the run that shipped, and the steps that stand out against the usual — and, for the
// overview's charts, each step beside its usual, what was done again inside the run shown, and
// which models did the work.
//
// Everything is read from the snapshot's run tree through `runTree.ts`: a run's cost is the
// `CostRollup` the tree serves for it, a step's its rounds' rollups added up (`stepCostOf`, the step
// card's owner line's own rule), and spend over time is each record
// ref's own `RecordCost` at its `createdAt` — one cost per record, every session of every attempt
// already in it. The usual is the run baselines (`features/run-baselines`), compared only where a
// step's baseline counted at least `BASELINE_FLOOR` runs — the owner line's floor. An unpriced cost
// is never shown as $0: it reads "not priced, at least $known". Spend is compared like with like
// (CR-17): a step's charged amount with its usual charged, its estimated (API-equivalent) amount
// with its usual estimate — never an estimate against a charged usual — and a figure an estimate
// contributes to is marked `~`.

import {
  combineUsage,
  NO_USAGE,
  type RunBaselineScope,
  type RunBaselinesWire,
  type StepBaselineWire,
} from '@rogo/api-schemas';
import { formatDuration } from '@rogo/api-schemas/primitives';

import { stepBaselineOf } from '@/change-requests/features/run-baselines/api';
import {
  type ActivityLabels,
  activityLabel,
  activityLabels,
} from '@/change-requests/lib/activityLabel';
import { runTreeReader } from '@/change-requests/lib/runTree';
import type {
  ActivityRecordRow,
  CostRollup,
  CrSnapshot,
  RecordCost,
  RunEndReason,
  RunNode,
  RunRecordRef,
  RunStepNode,
  StepRoundNode,
  WorkflowStepRow,
} from '@/change-requests/lib/snapshotTypes';
import { type FormattedUsage, formatUsage, type UsageInput } from '@/shared/lib/formatUsage';
import { formatUsd } from '@/shared/lib/formatUsd';

import { phaseStepNodeId, primaryActivityType, stepTitle } from '../../WorkflowGraph/stepMeta';

/** A step's usual is compared only from this many runs (the owner line's floor, 5.3). */
export const BASELINE_FLOOR = 10;

/** One step of one run, as the overview lists it: a change-request step or a phase's step. */
export interface StepFact {
  readonly runId: string;
  // The run step's id in the tree.
  readonly id: string;
  // The workflow step id (a phase step's own id); what `onOpenStep` and the baselines name.
  readonly stepKey: string;
  readonly scope: RunBaselineScope;
  // The phase the step ran for; null for a change-request step.
  readonly phaseId: string | null;
  readonly phaseNumber: number | null;
  readonly label: string;
  // The activity type the card opens on: the definition's (a gate's reviewer), else the first record's.
  readonly activityType: string | null;
  // The step's rounds' rollups added up (`stepCostOf`) — what its card's owner line shows.
  readonly cost: CostRollup;
  // Every round but the last: work the step did again after a send-back, a redo or a gate cycle.
  readonly reworkCost: CostRollup;
  readonly rounds: number;
  // First record's start → last record's end; null when no record is timed.
  readonly wallMs: number | null;
}

export interface RunFact {
  readonly id: string;
  readonly number: number;
  readonly current: boolean;
  readonly shipped: boolean;
  // The run the page shows (the one that shipped, else the current run).
  readonly shown: boolean;
  readonly endReason: RunEndReason | null;
  readonly startedAt: number;
  // When it ended; for a run still going or one that shipped without an end, its last record's end.
  readonly endedAt: number | null;
  // The tree's own rollup for the run.
  readonly cost: CostRollup;
  readonly steps: readonly StepFact[];
}

/** One record's spend, at the moment it was created. */
export interface SpendPoint {
  readonly recordId: string;
  readonly runId: string;
  readonly at: number;
  // The record's priced cost; 0 for an unpriced one (counted in `unpriced` instead).
  readonly usd: number;
  readonly unpriced: boolean;
  readonly knownUsd: number;
  // Priced spend so far, this record included.
  readonly cumulativeUsd: number;
}

export interface RestartFact {
  // The run the restart started.
  readonly runId: string;
  readonly runNumber: number;
  readonly at: number;
  // The run before it, how it ended and what it cost.
  readonly previousRunId: string;
  readonly previousRunNumber: number;
  readonly previousEndReason: RunEndReason | null;
  readonly previousCost: CostRollup;
}

/**
 * One step (a phase step across its phases) as the charts show it: what it cost in the run shown and
 * in the runs before it, its rounds and wall time in the run shown, and its usual — only once the
 * usual counted `BASELINE_FLOOR` runs.
 */
export interface StepCost {
  readonly scope: RunBaselineScope;
  readonly stepKey: string;
  readonly label: string;
  // The run shown reached it.
  readonly ran: boolean;
  readonly cost: CostRollup;
  // The same step in every earlier run: thrown away on restarts.
  readonly earlier: CostRollup;
  readonly rounds: number;
  readonly wallMs: number | null;
  readonly usual: StepBaselineWire | null;
}

/** The records one model ran, across every run, and what they cost. */
export interface ModelFact {
  readonly model: string;
  readonly records: number;
  readonly cost: CostRollup;
}

// `cost` is the charged amount against the usual charged; `estimated` the estimate against the
// usual estimate.
export type UsualMetric = 'cost' | 'estimated' | 'time' | 'rounds';

/** A step's value beside its usual; `outlier` is the one rule "What stands out" uses too. */
export interface AgainstUsual {
  readonly value: number;
  readonly usual: number;
  readonly ratio: number;
  readonly outlier: boolean;
}

export interface Outlier {
  readonly scope: RunBaselineScope;
  readonly stepKey: string;
  readonly label: string;
  readonly what: string;
  readonly ratio: number;
}

export interface Overview {
  // Oldest first.
  readonly runs: readonly RunFact[];
  readonly shown: RunFact | null;
  readonly restarts: readonly RestartFact[];
  readonly spend: readonly SpendPoint[];
  // Every run's rollup added up.
  readonly total: CostRollup;
  // Every run but the one shown.
  readonly earlier: CostRollup;
  readonly lifeStart: number | null;
  readonly lifeEnd: number | null;
  // The shown run's longest step by wall time.
  readonly longestStep: StepFact | null;
  // The shown run's steps with an unpriced record.
  readonly unpricedSteps: readonly StepFact[];
  readonly outliers: readonly Outlier[];
  // Every step any run reached, the run shown's first, in the order it ran them.
  readonly stepCosts: readonly StepCost[];
  // The run shown's rounds before each step's last.
  readonly rework: CostRollup;
  // Most money first.
  readonly models: readonly ModelFact[];
  // The average run's priced cost, when the baselines have one.
  readonly averageRunUsd: number | null;
  readonly baselineRuns: number | null;
}

export const NO_COST: CostRollup = {
  usd: 0,
  estimatedUsd: 0,
  records: 0,
  unpricedRecords: 0,
  unpricedKnownUsd: 0,
  unpricedKnownEstimatedUsd: 0,
  partialRecords: 0,
  tokens: { in: 0, cached: 0, out: 0 },
  unknownCachedSessions: 0,
  usage: NO_USAGE,
};

// An optional field from an older server: absent on either side leaves the sum absent, so it is
// never read as a measured 0.
function sumOptional(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined || b === undefined ? undefined : a + b;
}

/** Rollups added field by field. */
export function sumRollups(rollups: readonly CostRollup[]): CostRollup {
  return rollups.reduce<CostRollup>((a, b) => {
    const estimatedBound = sumOptional(a.unpricedKnownEstimatedUsd, b.unpricedKnownEstimatedUsd);
    const unknownCached = sumOptional(a.unknownCachedSessions, b.unknownCachedSessions);
    return {
      usd: a.usd + b.usd,
      estimatedUsd: a.estimatedUsd + b.estimatedUsd,
      records: a.records + b.records,
      unpricedRecords: a.unpricedRecords + b.unpricedRecords,
      unpricedKnownUsd: a.unpricedKnownUsd + b.unpricedKnownUsd,
      partialRecords: a.partialRecords + b.partialRecords,
      ...(estimatedBound !== undefined && { unpricedKnownEstimatedUsd: estimatedBound }),
      ...(a.tokens !== undefined &&
        b.tokens !== undefined && {
          tokens: {
            in: a.tokens.in + b.tokens.in,
            cached: a.tokens.cached + b.tokens.cached,
            out: a.tokens.out + b.tokens.out,
          },
        }),
      ...(unknownCached !== undefined && { unknownCachedSessions: unknownCached }),
      usage: combineUsage([a.usage, b.usage]),
    };
  }, NO_COST);
}

/**
 * A step's cost: its rounds' rollups added up — the one rule the overview's step rows and the step
 * card's owner line both read, so the two never show a step two ways. Null when no round was served
 * a cost (a live round the tree does not hold yet).
 */
export function stepCostOf(
  rounds: readonly { readonly cost: CostRollup | null }[],
): CostRollup | null {
  const served = rounds.flatMap((r) => (r.cost === null ? [] : [r.cost]));
  return served.length === 0 ? null : sumRollups(served);
}

/** One record's cost as a rollup of one record; a record with no session adds nothing. */
export function rollupOfRecord(cost: RecordCost | null): CostRollup {
  if (cost === null) return NO_COST;
  return {
    usd: cost.usd ?? 0,
    // A priced record's estimate is in the priced amount; an unpriced one's in its lower bound.
    estimatedUsd: cost.unpriced ? 0 : cost.estimatedUsd,
    records: 1,
    unpricedRecords: cost.unpriced ? 1 : 0,
    unpricedKnownUsd: cost.unpriced ? cost.knownUsd : 0,
    unpricedKnownEstimatedUsd: cost.unpriced ? cost.estimatedUsd : 0,
    ...(cost.tokens !== undefined && { tokens: cost.tokens }),
    ...(cost.unknownCachedSessions !== undefined && {
      unknownCachedSessions: cost.unknownCachedSessions,
    }),
    partialRecords: cost.partial ? 1 : 0,
    usage: cost.usage,
  };
}

/** The least a rollup cost: its priced records and what is known of its unpriced ones. */
export function floorUsd(cost: CostRollup): number {
  return cost.usd + cost.unpricedKnownUsd;
}

/**
 * The least of a rollup's spend that was an estimate (API-equivalent, list price), and the least
 * that was charged. Null when an older server sent no split of the unpriced lower bound.
 */
export function estimatedFloorUsd(cost: CostRollup): number | null {
  if (cost.unpricedRecords > 0 && cost.unpricedKnownEstimatedUsd === undefined) return null;
  return cost.estimatedUsd + (cost.unpricedKnownEstimatedUsd ?? 0);
}

export function chargedFloorUsd(cost: CostRollup): number | null {
  const estimated = estimatedFloorUsd(cost);
  return estimated === null ? null : floorUsd(cost) - estimated;
}

/** A rollup's usage — what `formatUsage` reads — as the api built it. */
export function usageOfRollup(cost: CostRollup): UsageInput {
  return cost.usage;
}

const ms = (iso: string | null | undefined): number | null => {
  if (iso == null) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
};

// Every record entry the snapshot carries, by id: the current run's and `earlierRecords`.
function recordIndex(snapshot: CrSnapshot): ReadonlyMap<string, ActivityRecordRow> {
  const all = [
    ...snapshot.crActivityRecords,
    ...snapshot.phases.flatMap((p) => p.activityRecords),
    ...(snapshot.earlierRecords ?? []),
  ];
  return new Map(all.map((r) => [r.id, r]));
}

interface Leaf {
  readonly node: RunStepNode;
  readonly phaseId: string | null;
  readonly phaseNumber: number | null;
  readonly scope: RunBaselineScope;
}

// The steps a run reached, containers opened: implementation → `phase-<n>` → a phase's steps.
function leavesOf(
  steps: readonly RunStepNode[],
  at: { phaseId: string | null; phaseNumber: number | null; scope: RunBaselineScope },
): Leaf[] {
  return steps.flatMap((node) => {
    if (node.kind !== 'child_workflow' && node.kind !== 'phase') return [{ node, ...at }];
    return node.rounds.flatMap((round) => leavesOf(round.childSteps, scopeOf(node, round, at)));
  });
}

// Where a container's children ran: a phase's round names its phase; implementation keeps its own.
function scopeOf(
  node: RunStepNode,
  round: StepRoundNode,
  at: { phaseId: string | null; phaseNumber: number | null; scope: RunBaselineScope },
): { phaseId: string | null; phaseNumber: number | null; scope: RunBaselineScope } {
  if (node.kind !== 'phase') return at;
  return { phaseId: round.phaseId, phaseNumber: node.phaseNumber, scope: 'phase' };
}

// A step's name: the definition's title, else its first record's activity, else its id.
function nameOf(
  def: WorkflowStepRow | undefined,
  activityType: string | null,
  stepKey: string,
  labels: ActivityLabels,
): string {
  if (def !== undefined) return stepTitle(def, labels);
  return activityType === null ? stepKey : activityLabel(labels, activityType);
}

// First record's start → last record's end; null when none is timed.
function wallOf(
  refs: readonly RunRecordRef[],
  records: ReadonlyMap<string, ActivityRecordRow>,
): number | null {
  const starts: number[] = [];
  const ends: number[] = [];
  for (const ref of refs) {
    const row = records.get(ref.id);
    const start = ms(row?.startedAt) ?? ms(ref.createdAt);
    const end = ms(row?.completedAt) ?? start;
    if (start !== null) starts.push(start);
    if (end !== null) ends.push(end);
  }
  if (starts.length === 0 || ends.length === 0) return null;
  return Math.max(0, Math.max(...ends) - Math.min(...starts));
}

function refsOf(node: RunStepNode) {
  return node.rounds.flatMap((r) => r.records);
}

function stepFact(
  runId: string,
  leaf: Leaf,
  snapshot: CrSnapshot,
  records: ReadonlyMap<string, ActivityRecordRow>,
): StepFact {
  const { node } = leaf;
  const table =
    leaf.scope === 'cr'
      ? snapshot.workflowDefinition.steps
      : snapshot.phaseWorkflowDefinition.steps;
  const def: WorkflowStepRow | undefined = table.find((s) => s.id === node.stepKey);
  const labels = activityLabels(snapshot);
  const refs = refsOf(node);
  const ran = new Set(refs.map((r) => r.activityType));
  const activityType =
    (def === undefined ? null : primaryActivityType(def, ran)) ?? refs[0]?.activityType ?? null;
  const name = nameOf(def, activityType, node.stepKey, labels);
  return {
    runId,
    id: node.id,
    stepKey: node.stepKey,
    scope: leaf.scope,
    phaseId: leaf.phaseId,
    phaseNumber: leaf.phaseNumber,
    label: leaf.phaseNumber === null ? name : `Phase ${String(leaf.phaseNumber)} · ${name}`,
    activityType,
    cost: stepCostOf(node.rounds) ?? NO_COST,
    reworkCost: stepCostOf(node.rounds.slice(0, -1)) ?? NO_COST,
    rounds: node.rounds.length,
    wallMs: wallOf(refs, records),
  };
}

// Every record ref in a run, child steps included.
function runRefs(run: RunNode): RunRecordRef[] {
  const out: RunRecordRef[] = [];
  const walk = (steps: readonly RunStepNode[]): void => {
    for (const s of steps) {
      for (const round of s.rounds) {
        out.push(...round.records);
        walk(round.childSteps);
      }
    }
  };
  walk(run.steps);
  return out;
}

// One step's (or one phase-step key's, across phases) total for comparing against its usual.
interface Compared {
  readonly scope: RunBaselineScope;
  readonly stepKey: string;
  readonly label: string;
  readonly cost: CostRollup;
  readonly rounds: number;
  readonly wallMs: number | null;
}

function comparedOf(steps: readonly StepFact[]): Compared[] {
  const by = new Map<string, { head: StepFact; group: StepFact[] }>();
  for (const s of steps) {
    const key = `${s.scope}:${s.stepKey}`;
    const seen = by.get(key);
    if (seen === undefined) by.set(key, { head: s, group: [s] });
    else seen.group.push(s);
  }
  return [...by.values()].map(({ head, group }) => {
    const timed = group.filter((s) => s.wallMs !== null);
    return {
      scope: head.scope,
      stepKey: head.stepKey,
      // A phase step across phases is named once, without its phase.
      label: group.length > 1 ? head.label.replace(/^Phase \d+ · /, '') : head.label,
      cost: sumRollups(group.map((s) => s.cost)),
      rounds: group.reduce((n, s) => n + s.rounds, 0),
      wallMs: timed.length === 0 ? null : timed.reduce((n, s) => n + (s.wallMs ?? 0), 0),
    };
  });
}

const key = (scope: RunBaselineScope, stepKey: string): string => `${scope}:${stepKey}`;

// Every step any run reached, keyed once: the run shown's in its order, then the earlier runs' own.
function stepCostsOf(runs: readonly RunFact[], baselines: RunBaselinesWire | null): StepCost[] {
  const shown = comparedOf(runs.find((r) => r.shown)?.steps ?? []);
  const earlier = comparedOf(runs.filter((r) => !r.shown).flatMap((r) => r.steps));
  const before = new Map(earlier.map((c) => [key(c.scope, c.stepKey), c]));
  const usualOf = (c: Compared): StepBaselineWire | null => {
    const base = baselines === null ? null : stepBaselineOf(baselines, c.scope, c.stepKey);
    return base === null || base.runs < BASELINE_FLOOR ? null : base;
  };
  const ran = shown.map((c) => ({
    scope: c.scope,
    stepKey: c.stepKey,
    label: c.label,
    ran: true,
    cost: c.cost,
    earlier: before.get(key(c.scope, c.stepKey))?.cost ?? NO_COST,
    rounds: c.rounds,
    wallMs: c.wallMs,
    usual: usualOf(c),
  }));
  const seen = new Set(shown.map((c) => key(c.scope, c.stepKey)));
  const only = earlier
    .filter((c) => !seen.has(key(c.scope, c.stepKey)))
    .map((c) => ({
      scope: c.scope,
      stepKey: c.stepKey,
      label: c.label,
      ran: false,
      cost: NO_COST,
      earlier: c.cost,
      rounds: 0,
      wallMs: null,
      usual: usualOf(c),
    }));
  return [...ran, ...only];
}

// A value beside its usual; an outlier at 2× or more, and only once it is big enough to matter.
function against(value: number, usual: number, bigEnough: boolean): AgainstUsual | null {
  if (usual <= 0) return null;
  const ratio = value / usual;
  return { value, usual, ratio, outlier: bigEnough && ratio >= 2 };
}

/**
 * A step of the run shown beside its usual on one measure: charged cost against the usual charged,
 * estimated cost against the usual estimate (each more than $1), rounds (three or more) or wall
 * time (ten minutes or more) at twice the usual or more is an outlier. Null when the run shown did
 * not reach the step or it has no usual for that measure — an estimate has none until a run with
 * every record priced set one (`estimatedRuns`), and a split an older server never sent is none.
 */
export function againstUsual(s: StepCost, metric: UsualMetric): AgainstUsual | null {
  const u = s.usual;
  if (u === null || !s.ran) return null;
  if (metric === 'cost') {
    const usd = chargedFloorUsd(s.cost);
    return usd === null ? null : against(usd, u.avgChargedUsd, usd > 1);
  }
  if (metric === 'estimated') {
    const usd = estimatedFloorUsd(s.cost);
    if (usd === null || u.estimatedRuns <= 0) return null;
    return against(usd, u.avgEstimatedUsd, usd > 1);
  }
  if (metric === 'rounds') return against(s.rounds, u.avgRounds, s.rounds >= 3);
  if (u.avgWallMs === null || s.wallMs === null) return null;
  return against(s.wallMs, u.avgWallMs, s.wallMs >= 10 * 60_000);
}

// What one step does against its usual, in words: cost, rounds, wall time — each an outlier.
function standsOutOf(s: StepCost): Outlier[] {
  const at = { scope: s.scope, stepKey: s.stepKey, label: s.label };
  const out: Outlier[] = [];
  const atLeast = s.cost.unpricedRecords > 0 ? 'at least ' : '';
  const cost = againstUsual(s, 'cost');
  if (cost?.outlier === true) {
    out.push({
      ...at,
      what: `cost ${atLeast}${formatUsd(cost.value)} against a usual charged ${formatUsd(cost.usual)}`,
      ratio: cost.ratio,
    });
  }
  const estimated = againstUsual(s, 'estimated');
  if (estimated?.outlier === true) {
    out.push({
      ...at,
      what: `estimated ${atLeast}~${formatUsd(estimated.value)} against a usual ~${formatUsd(estimated.usual)}`,
      ratio: estimated.ratio,
    });
  }
  const rounds = againstUsual(s, 'rounds');
  if (rounds?.outlier === true) {
    out.push({
      ...at,
      what: `ran ${String(rounds.value)} rounds against a usual ${rounds.usual.toFixed(1)}`,
      ratio: rounds.ratio,
    });
  }
  const wall = againstUsual(s, 'time');
  if (wall?.outlier === true) {
    out.push({
      ...at,
      what: `took ${formatDuration(wall.value, { style: 'compact' })} against a usual ${formatDuration(wall.usual, { style: 'compact' })}`,
      ratio: wall.ratio,
    });
  }
  return out;
}

function outliersOf(stepCosts: readonly StepCost[]): Outlier[] {
  return stepCosts
    .flatMap((s) => standsOutOf(s))
    .toSorted((a, b) => b.ratio - a.ratio)
    .slice(0, 3);
}

// Every record that names a model, across every run, by model; most money first.
function modelsOf(
  nodes: readonly RunNode[],
  records: ReadonlyMap<string, ActivityRecordRow>,
): ModelFact[] {
  const by = new Map<string, { records: number; costs: CostRollup[] }>();
  for (const ref of nodes.flatMap((run) => runRefs(run))) {
    const model = records.get(ref.id)?.session?.model;
    if (model == null) continue;
    const m = by.get(model) ?? { records: 0, costs: [] };
    m.records += 1;
    m.costs.push(rollupOfRecord(ref.cost));
    by.set(model, m);
  }
  return [...by]
    .map(([model, m]) => ({ model, records: m.records, cost: sumRollups(m.costs) }))
    .toSorted((a, b) => floorUsd(b.cost) - floorUsd(a.cost) || b.records - a.records);
}

export function overviewOf(snapshot: CrSnapshot, baselines: RunBaselinesWire | null): Overview {
  const tree = runTreeReader(snapshot);
  const records = recordIndex(snapshot);
  const shownRun = tree.shownRun();
  const nodes = tree.runs().toSorted((a, b) => a.number - b.number);

  const runs: RunFact[] = nodes.map((run) => {
    const steps = leavesOf(run.steps, { phaseId: null, phaseNumber: null, scope: 'cr' }).map(
      (leaf) => stepFact(run.id, leaf, snapshot, records),
    );
    const lastEnd = runRefs(run).reduce<number | null>((max, ref) => {
      const row = records.get(ref.id);
      const end = ms(row?.completedAt) ?? ms(row?.startedAt) ?? ms(ref.createdAt);
      return end !== null && (max === null || end > max) ? end : max;
    }, null);
    const startedAt = ms(run.startedAt) ?? 0;
    return {
      id: run.id,
      number: run.number,
      current: run.current,
      shipped: shownRun?.run.id === run.id && shownRun.shipped,
      shown: shownRun?.run.id === run.id,
      endReason: run.endReason,
      startedAt,
      endedAt: ms(run.endedAt) ?? lastEnd,
      cost: run.cost,
      steps,
    };
  });

  const restarts: RestartFact[] = runs.slice(1).map((run, i) => {
    // `runs[i]` is the run before `run` (the slice starts one later).
    const previous = runs.at(i) ?? run;
    return {
      runId: run.id,
      runNumber: run.number,
      at: run.startedAt,
      previousRunId: previous.id,
      previousRunNumber: previous.number,
      previousEndReason: previous.endReason,
      previousCost: previous.cost,
    };
  });

  const points = nodes
    .flatMap((run) =>
      runRefs(run).map((ref) => ({
        recordId: ref.id,
        runId: run.id,
        at: ms(ref.createdAt) ?? ms(run.startedAt) ?? 0,
        cost: ref.cost,
      })),
    )
    .filter((p) => p.cost !== null)
    .toSorted((a, b) => a.at - b.at);
  let sum = 0;
  const spend: SpendPoint[] = points.map((p) => {
    const unpriced = p.cost?.usd == null;
    const usd = p.cost?.usd ?? 0;
    sum += usd;
    return {
      recordId: p.recordId,
      runId: p.runId,
      at: p.at,
      usd,
      unpriced,
      knownUsd: p.cost?.knownUsd ?? 0,
      cumulativeUsd: sum,
    };
  });

  const shown = runs.find((r) => r.shown) ?? null;
  const steps = shown?.steps ?? [];
  const longestStep = steps.reduce<StepFact | null>(
    (best, s) => (s.wallMs !== null && (best === null || s.wallMs > (best.wallMs ?? 0)) ? s : best),
    null,
  );
  const stepCosts = stepCostsOf(runs, baselines);
  const starts = runs.map((r) => r.startedAt);
  const ends = [...runs.map((r) => r.endedAt ?? r.startedAt), ...spend.map((p) => p.at)];

  return {
    runs,
    shown,
    restarts,
    spend,
    total: sumRollups(runs.map((r) => r.cost)),
    earlier: sumRollups(runs.filter((r) => !r.shown).map((r) => r.cost)),
    lifeStart: starts.length === 0 ? null : Math.min(...starts),
    lifeEnd: ends.length === 0 ? null : Math.max(...ends),
    longestStep,
    unpricedSteps: steps.filter((s) => s.cost.unpricedRecords > 0),
    outliers: outliersOf(stepCosts),
    stepCosts,
    rework: sumRollups(steps.map((s) => s.reworkCost)),
    models: modelsOf(nodes, records),
    averageRunUsd: baselines?.averageRun?.costUsd ?? null,
    baselineRuns: baselines?.runs ?? null,
  };
}

/**
 * A rollup's money in words — the one wording of a cost, on the overview and the step card's owner
 * line alike (plan 5.3): every record priced, `$x`; any record not priced (all of them, or some
 * beside priced ones), "not priced, at least $floor" — the priced records plus what is known of the
 * rest — or plain "not priced" when nothing is known; never $0 for an unpriced cost. A record still
 * running adds " so far". Any estimate in the amount marks it `~` (CR-17): the facts wording of
 * `formatUsage`, with no tokens.
 */
export function fmtCost(cost: CostRollup): string {
  return formatUsage({ ...usageOfRollup(cost), tokens: null }, { wording: 'facts' }).text;
}

/**
 * A rollup's money and its own tokens (tokens-and-cost-everywhere 5.1): `fmtCost`'s wording with
 * the tokens its records counted beside it, and the tooltip that splits charged from estimated and
 * says the cache — unknown when no session reported it, never 0. A rollup that counted no record
 * shows no tokens. Each rollup carries only its own tokens, so a usual compared beside it never
 * borrows them.
 */
export function fmtUsage(cost: CostRollup): FormattedUsage {
  const usage = usageOfRollup(cost);
  return formatUsage(cost.records === 0 ? { ...usage, tokens: null } : usage, {
    wording: 'facts',
  });
}

export function endReasonWords(reason: RunEndReason | null): string {
  if (reason === 'restarted') return 'restarted';
  if (reason === 'stranded_reset') return 'reset';
  return 'ended';
}

/**
 * What the step card opens on for a run's step: the activity type (a gate's reviewer) and the
 * node id the rail and graph give the step (a change-request step's id; a phase step's
 * `phase-<phaseId>-<stepKey>`). Null when the run holds no such step.
 */
export function openTargetOf(
  snapshot: CrSnapshot,
  runId: string,
  stepKey: string,
  phaseId: string | null,
): { readonly activityType: string; readonly nodeId: string } | null {
  const run = overviewOf(snapshot, null).runs.find((r) => r.id === runId);
  const step = run?.steps.find((s) => s.stepKey === stepKey && s.phaseId === phaseId);
  if (step?.activityType == null) return null;
  return {
    activityType: step.activityType,
    nodeId: phaseId === null ? stepKey : phaseStepNodeId(phaseId, stepKey),
  };
}
