'use client';

// The owner line under a step's Summary outcome (_plans/activity-view-rework/implementation-plan.md,
// 5.3): `$x · time · n rounds` for the step in the run shown, then a flag only where one is true —
// cost or time at least 2× what the step usually takes per run (only once its baseline counts 10+
// runs; below that the comparison is left out, with no line saying so), submits the gate rejected,
// and a step that is not priced (never shown as $0). No flag, no filler.
//
// `ownerLineFacts` is the pure part, so the flags are tested without rendering.

import type { RunBaselineScope, StepBaselineWire } from '@rogo/api-schemas';
import { formatDuration } from '@rogo/api-schemas/primitives';

import { stepBaselineOf, useRunBaselines } from '@/change-requests/features/run-baselines/api';
import { levelRecordOf } from '@/change-requests/lib/delivery';
import type { StepRoundRecords } from '@/change-requests/lib/runTree';
import type { ActivityRecordRow, CostRollup } from '@/change-requests/lib/snapshotTypes';
import { Pill } from '@/shared/components/ui/pill';
import { useNowSeconds } from '@/shared/hooks/useNow';
import { formatUsd } from '@/shared/lib/formatUsd';

import { fmtUsage, NO_COST, stepCostOf } from '../overview/facts';

/** A step's baseline must count this many runs before "× usual" is said at all. */
export const USUAL_FLOOR_RUNS = 10;
/** How many times the usual cost or time a run must reach to be flagged. */
export const OVER_USUAL_FACTOR = 2;

export type OwnerLineCost =
  // Every record that filed a session is priced; `usd` is their sum (0 = really free).
  | { readonly kind: 'priced'; readonly usd: number; readonly partial: boolean }
  // At least one is not: `atLeastUsd` is the priced ones plus what is known of the rest.
  | { readonly kind: 'unpriced'; readonly atLeastUsd: number; readonly partial: boolean };

export type OwnerLineFlag =
  | { readonly kind: 'cost_over_usual'; readonly times: number; readonly usualUsd: number }
  | { readonly kind: 'time_over_usual'; readonly times: number; readonly usualMs: number }
  | { readonly kind: 'rejected_submits'; readonly count: number }
  | { readonly kind: 'not_priced'; readonly atLeastUsd: number };

export interface OwnerLineFacts {
  // Null where no record of the step filed an agent session, or the tree served no cost.
  readonly cost: OwnerLineCost | null;
  // The rollup `cost` is read from (`stepCostOf`), worded by the overview's `fmtUsage`: its money
  // and its own tokens (tokens-and-cost-everywhere 5.2), the split and the cache in its tooltip.
  readonly rollup: CostRollup | null;
  // First record's start → last record's end (now while one is open); null when none started.
  readonly wallMs: number | null;
  readonly running: boolean;
  readonly rounds: number;
  readonly flags: readonly OwnerLineFlag[];
}

export interface OwnerLineInput {
  // The step's rounds in the run shown (`RunTreeReader.step(step, phaseId, runId).rounds`).
  readonly rounds: readonly StepRoundRecords[];
  // The step's row of the run baselines (`stepBaselineOf`); null when none ran it or not read.
  readonly baseline: StepBaselineWire | null;
  // Now, for an open record's end; null leaves an open step's time out.
  readonly nowMs: number | null;
}

function costOf(rollup: CostRollup | null): OwnerLineCost | null {
  if (rollup === null || rollup.records === 0) return null;
  const partial = rollup.partialRecords > 0;
  if (rollup.unpricedRecords > 0) {
    return { kind: 'unpriced', atLeastUsd: rollup.usd + rollup.unpricedKnownUsd, partial };
  }
  return { kind: 'priced', usd: rollup.usd, partial };
}

const isOpen = (record: ActivityRecordRow): boolean =>
  record.startedAt !== null && record.completedAt === null;

const stamp = (iso: string | null): number | null => {
  if (iso === null) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
};

function recordsOfRounds(rounds: readonly StepRoundRecords[]): ActivityRecordRow[] {
  const seen = new Set<string>();
  const out: ActivityRecordRow[] = [];
  for (const round of rounds) {
    for (const { record } of round.records) {
      if (seen.has(record.id)) continue;
      seen.add(record.id);
      out.push(record);
    }
  }
  return out;
}

function wallOf(records: readonly ActivityRecordRow[], nowMs: number | null): number | null {
  let first: number | null = null;
  let last: number | null = null;
  for (const record of records) {
    const start = stamp(record.startedAt);
    if (start === null) continue;
    const end = isOpen(record) ? nowMs : stamp(record.completedAt);
    if (end === null) return null;
    first = first === null ? start : Math.min(first, start);
    last = last === null ? end : Math.max(last, end);
  }
  return first === null || last === null ? null : Math.max(0, last - first);
}

// A closed record's refusals are `submitRejections`; an open one's are still in its draft's
// `outputData.rejections`. Null on a closed record is "not recorded", which counts nothing.
function rejectedSubmitsOf(record: ActivityRecordRow): number {
  if (Array.isArray(record.submitRejections)) return record.submitRejections.length;
  if (record.completedAt === null) {
    const draft = levelRecordOf(record)?.record['rejections'];
    if (Array.isArray(draft)) return draft.length;
  }
  return 0;
}

export function ownerLineFacts({ rounds, baseline, nowMs }: OwnerLineInput): OwnerLineFacts {
  const records = recordsOfRounds(rounds);
  const rollup = stepCostOf(rounds);
  const cost = costOf(rollup);
  const wallMs = wallOf(records, nowMs);
  const flags: OwnerLineFlag[] = [];

  // The baseline averages priced records only, so the run's priced records are what compares —
  // and charged with charged (CR-17): an estimate (work on a plan) is never set against the usual
  // charged, so a wholly estimated step raises no cost flag.
  if (
    baseline !== null &&
    baseline.runs >= USUAL_FLOOR_RUNS &&
    baseline.avgChargedUsd > 0 &&
    cost !== null &&
    rollup !== null
  ) {
    const times = (rollup.usd - rollup.estimatedUsd) / baseline.avgChargedUsd;
    if (times >= OVER_USUAL_FACTOR) {
      flags.push({ kind: 'cost_over_usual', times, usualUsd: baseline.avgChargedUsd });
    }
  }
  if (
    baseline !== null &&
    baseline.timedRuns >= USUAL_FLOOR_RUNS &&
    baseline.avgWallMs !== null &&
    baseline.avgWallMs > 0 &&
    wallMs !== null
  ) {
    const times = wallMs / baseline.avgWallMs;
    if (times >= OVER_USUAL_FACTOR) {
      flags.push({ kind: 'time_over_usual', times, usualMs: baseline.avgWallMs });
    }
  }

  const rejected = records.reduce((n, r) => n + rejectedSubmitsOf(r), 0);
  if (rejected > 0) flags.push({ kind: 'rejected_submits', count: rejected });
  if (cost?.kind === 'unpriced') flags.push({ kind: 'not_priced', atLeastUsd: cost.atLeastUsd });

  return {
    cost,
    rollup,
    wallMs,
    running: records.some((r) => isOpen(r)),
    rounds: rounds.length,
    flags,
  };
}

// ── words ─────────────────────────────────────────────────────────────────────────────────────

const times = (n: number): string => `${n.toFixed(1)}×`;

/** The flags that stand on their own beside the line; "not priced" is the cost itself. */
export function flagText(flag: OwnerLineFlag): string | null {
  switch (flag.kind) {
    case 'cost_over_usual': {
      return `${times(flag.times)} usual charged cost (${formatUsd(flag.usualUsd)})`;
    }
    case 'time_over_usual': {
      return `${times(flag.times)} usual time (${formatDuration(flag.usualMs, { style: 'step' })})`;
    }
    case 'rejected_submits': {
      return `${String(flag.count)} rejected submit${flag.count === 1 ? '' : 's'}`;
    }
    case 'not_priced': {
      return null;
    }
  }
}

// ── component ─────────────────────────────────────────────────────────────────────────────────

export interface OwnerLineProps {
  // The step's rounds in the run shown (`RunTreeReader.step(step, phaseId, shownRun.run.id).rounds`).
  readonly rounds: readonly StepRoundRecords[];
  // The step's baseline row: `cr` for a change-request step (the final review's developer
  // included), `phase` for a phase's step, keyed by its own workflow step id.
  readonly scope: RunBaselineScope;
  readonly stepKey: string;
}

export function OwnerLine({ rounds, scope, stepKey }: OwnerLineProps) {
  const { baselines } = useRunBaselines();
  const running = rounds.some((r) => r.records.some(({ record }) => isOpen(record)));
  const nowSeconds = useNowSeconds(running);
  if (rounds.length === 0) return null;

  const facts = ownerLineFacts({
    rounds,
    baseline: stepBaselineOf(baselines, scope, stepKey),
    nowMs: nowSeconds === null ? null : nowSeconds * 1000,
  });
  const notPriced = facts.flags.some((f) => f.kind === 'not_priced');
  const usage = fmtUsage(facts.rollup ?? NO_COST);
  const flagged = facts.flags.flatMap((f) => {
    const text = flagText(f);
    return text === null ? [] : [{ kind: f.kind, text }];
  });

  return (
    <div
      data-testid="owner-line"
      className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
    >
      <span className="flex flex-wrap items-center gap-1">
        {facts.cost !== null && (
          <>
            <span
              data-testid="owner-line-cost"
              className={notPriced ? 'text-warning' : 'tabular-nums'}
              title={usage.tooltip}
            >
              {usage.text}
            </span>
            <span aria-hidden>·</span>
          </>
        )}
        {facts.wallMs !== null && (
          <>
            <span data-testid="owner-line-time" className="tabular-nums">
              {formatDuration(facts.wallMs, { style: 'step' })}
            </span>
            <span aria-hidden>·</span>
          </>
        )}
        <span data-testid="owner-line-rounds">
          {String(facts.rounds)} round{facts.rounds === 1 ? '' : 's'}
        </span>
      </span>
      {flagged.map((f) => (
        <Pill
          key={f.kind}
          data-testid={`owner-line-flag-${f.kind}`}
          className="bg-warning/10 text-warning"
        >
          {f.text}
        </Pill>
      ))}
    </div>
  );
}
