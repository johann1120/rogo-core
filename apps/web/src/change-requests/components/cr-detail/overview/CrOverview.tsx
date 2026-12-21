'use client';

// The change request's overview for its owner (_plans/activity-view-rework/implementation-plan.md,
// 6.2): what is off the usual first — what stands out, each step beside its usual — then, in one
// row, where the money went: what it bought (the result, work done again, restarts), each step's
// cost, and which models did the work; last, every earlier run with its
// steps, each opening in the step card. The charts are the mock's (_wip/activity-view-rework)
// designs A, C and D; the facts are `overviewOf` (facts.ts); the usual is the page's one baselines
// read.

import type { RunBaselinesWire } from '@rogo/api-schemas';
import { formatDuration } from '@rogo/api-schemas/primitives';
import { type ReactNode, useMemo, useState } from 'react';

import { useRunBaselines } from '@/change-requests/features/run-baselines/api';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { Button } from '@/shared/components/ui/button';
import { useHydrated } from '@/shared/components/ui/local-time';
import { SegmentedControl } from '@/shared/components/ui/segmented-control';
import { formatUsd } from '@/shared/lib/formatUsd';
import { cn } from '@/shared/lib/utils';

import {
  type AgainstUsual,
  againstUsual,
  endReasonWords,
  floorUsd,
  fmtUsage,
  type Overview,
  overviewOf,
  type RunFact,
  type StepCost,
  sumRollups,
  type UsualMetric,
} from './facts';

/** Opens a run's step in the step card: the run, the workflow step id and its phase (null: a CR step). */
export type OpenStep = (runId: string, stepKey: string, phaseId: string | null) => void;

interface CrOverviewProps {
  readonly snapshot: CrSnapshot;
  readonly onOpenStep: OpenStep;
  readonly about?: ReactNode;
}

// The page's overview: the baselines from the page's one read (`RunBaselinesProvider`).
export function CrOverview({ snapshot, onOpenStep, about }: CrOverviewProps) {
  const { baselines } = useRunBaselines();
  return (
    <CrOverviewView
      snapshot={snapshot}
      baselines={baselines}
      onOpenStep={onOpenStep}
      about={about}
    />
  );
}

export function CrOverviewView({
  snapshot,
  baselines,
  onOpenStep,
  about,
}: CrOverviewProps & { readonly baselines: RunBaselinesWire | null }) {
  const hydrated = useHydrated();
  const o = useMemo(() => overviewOf(snapshot, baselines), [snapshot, baselines]);
  const baselineFrom =
    hydrated && baselines !== null
      ? new Date(baselines.from).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
      : '—';
  return (
    <section
      aria-label="Overview"
      data-testid="cr-overview"
      className="flex min-w-0 flex-col gap-4 overflow-auto pb-4"
    >
      {about}
      {o.runs.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No run yet: the overview fills once the change request has started.
        </p>
      ) : (
        <>
          <StandsOut o={o} hasBaselines={baselines !== null} />
          <VsUsual o={o} hasBaselines={baselines !== null} />
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-3">
            <MoneyQuality o={o} />
            <MoneyBars o={o} />
            <ModelMix o={o} />
          </div>
          <EarlierRuns o={o} onOpenStep={onOpenStep} />
        </>
      )}
      <p className="text-xs text-muted-foreground" data-testid="overview-usual">
        {baselines === null || o.baselineRuns === null
          ? 'No usual to compare against yet.'
          : `Usual = the average over the ${String(o.baselineRuns)} runs since ${baselineFrom}; a step is compared only once ten runs ran it. Steps on a subscription are not priced.`}
      </p>
    </section>
  );
}

// ── pieces ───────────────────────────────────────────────────────────────────────────────────

function Card({
  title,
  note,
  children,
}: {
  readonly title: string;
  readonly note?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {note !== undefined && <span className="text-xs text-muted-foreground">{note}</span>}
      </header>
      {children}
    </section>
  );
}

function Legend({ swatch, label }: { readonly swatch: string; readonly label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={cn('inline-block size-2.5 rounded-sm', swatch)} />
      {label}
    </span>
  );
}

// `3 rounds`, `1 round`.
function plural(n: number, word: string): string {
  return `${String(n)} ${word}${n === 1 ? '' : 's'}`;
}

const shownWords = (run: RunFact | null): string =>
  run?.shipped === true ? 'the run that shipped' : 'the current run';

// ── each step beside its usual ───────────────────────────────────────────────────────────────

// `Cost` is what was charged against the usual charged; `~Estimated` the API-equivalent estimate
// (work on a plan) against the usual estimate (CR-17).
const METRICS: { value: UsualMetric; label: string }[] = [
  { value: 'cost', label: 'Cost' },
  { value: 'estimated', label: '~Estimated' },
  { value: 'time', label: 'Time' },
  { value: 'rounds', label: 'Rounds' },
];

function inWords(metric: UsualMetric, v: number): string {
  if (metric === 'cost') return formatUsd(v);
  if (metric === 'estimated') return `~${formatUsd(v)}`;
  if (metric === 'time') return formatDuration(v, { style: 'compact' });
  return v.toFixed(v < 10 && !Number.isInteger(v) ? 1 : 0);
}

const timesWords = (ratio: number): string =>
  `${ratio >= 10 ? String(Math.round(ratio)) : ratio.toFixed(1)}×`;

// Every step of the run shown that has a usual on the measure picked, furthest off first; an
// outlier (the rule "What stands out" uses) in the warning colour.
function VsUsual({ o, hasBaselines }: { readonly o: Overview; readonly hasBaselines: boolean }) {
  const [metric, setMetric] = useState<UsualMetric>('cost');
  const rows = o.stepCosts
    .flatMap((s) => {
      const a = againstUsual(s, metric);
      return a === null ? [] : [{ step: s, a }];
    })
    .toSorted((x, y) => y.a.ratio - x.a.ratio);
  const max = Math.max(...rows.flatMap((r) => [r.a.value, r.a.usual]), 1e-9);
  const without = o.stepCosts.filter((s) => s.ran && s.usual === null).length;
  return (
    <Card
      title="Each step against its usual"
      note={
        <SegmentedControl
          aria-label="Compare on"
          size="sm"
          value={metric}
          onValueChange={setMetric}
          options={METRICS}
        />
      }
    >
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="overview-vs-usual-none">
          {hasBaselines
            ? 'No step of this run has a usual on this yet: a step is compared once ten runs ran it.'
            : 'Nothing to compare against yet: the usual is not read.'}
        </p>
      ) : (
        <ul className="flex flex-col gap-2.5" data-testid="overview-vs-usual">
          {rows.map(({ step, a }) => (
            <UsualRow
              key={`${step.scope}:${step.stepKey}`}
              step={step}
              a={a}
              max={max}
              metric={metric}
            />
          ))}
        </ul>
      )}
      {without > 0 && rows.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {plural(without, 'step')} not compared: fewer than ten runs ran{' '}
          {without === 1 ? 'it' : 'them'}.
        </p>
      )}
    </Card>
  );
}

function UsualRow({
  step,
  a,
  max,
  metric,
}: {
  readonly step: StepCost;
  readonly a: AgainstUsual;
  readonly max: number;
  readonly metric: UsualMetric;
}) {
  const at = (v: number): string => `${String((v / max) * 100)}%`;
  const lo = Math.min(a.value, a.usual);
  const hi = Math.max(a.value, a.usual);
  return (
    <li
      className="grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)_4rem] items-center gap-3"
      title={`${step.label}: ${inWords(metric, a.value)} against a usual${metric === 'cost' ? ' charged' : ''} ${inWords(metric, a.usual)}`}
      data-outlier={a.outlier}
    >
      <span className={cn('truncate text-sm', a.outlier && 'font-medium')}>{step.label}</span>
      <span className="relative h-4" aria-hidden>
        <span className="absolute inset-x-0 top-1/2 h-px bg-border" />
        <span
          className={cn(
            'absolute top-1/2 h-1 -translate-y-1/2 rounded-full',
            a.outlier ? 'bg-warning' : 'bg-muted-foreground/40',
          )}
          style={{ left: at(lo), width: `${String(((hi - lo) / max) * 100)}%` }}
        />
        <span
          className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-muted-foreground bg-card"
          style={{ left: at(a.usual) }}
        />
        <span
          className={cn(
            'absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card',
            a.outlier ? 'bg-warning' : 'bg-chart-1',
          )}
          style={{ left: at(a.value) }}
        />
      </span>
      <span
        className={cn(
          'text-right text-sm tabular-nums',
          a.outlier ? 'font-semibold text-warning' : 'text-muted-foreground',
        )}
      >
        {timesWords(a.ratio)}
      </span>
    </li>
  );
}

// ── was the money well spent ─────────────────────────────────────────────────────────────────

// One bar for every dollar: what went into the result, what the run shown did again, and what
// restarts threw away. A share of a quarter or more of work done again or thrown away is flagged.
function MoneyQuality({ o }: { readonly o: Overview }) {
  const total = floorUsd(o.total);
  if (total <= 0) return null;
  const rework = floorUsd(o.rework);
  const thrown = floorUsd(o.earlier);
  const parts = [
    {
      key: 'useful',
      label: 'went into the result',
      usd: Math.max(total - rework - thrown, 0),
      bar: 'bg-chart-1',
      flag: false,
    },
    {
      key: 'rework',
      label: `done again inside ${shownWords(o.shown)}`,
      usd: rework,
      bar: 'bg-warning',
      flag: rework / total >= 0.25,
    },
    {
      key: 'thrown',
      label: 'thrown away on restarts',
      usd: thrown,
      bar: 'bg-muted-foreground/40',
      flag: thrown / total >= 0.25,
    },
  ].filter((p) => p.usd > 0.005);
  const share = (usd: number): number => Math.round((usd / total) * 100);
  const spend = fmtUsage(o.total);
  return (
    <Card
      title="Was the money well spent?"
      note={
        <span data-testid="overview-spend" title={spend.tooltip}>
          {spend.text}
        </span>
      }
    >
      <div
        className="flex h-8 gap-0.5 overflow-hidden rounded-md"
        data-testid="overview-money-quality"
      >
        {parts.map((p) => (
          <span
            key={p.key}
            className={p.bar}
            style={{ width: `${String((p.usd / total) * 100)}%` }}
            title={`${p.label}: ${formatUsd(p.usd)} · ${String(share(p.usd))}%`}
          />
        ))}
      </div>
      <div className="flex flex-col gap-2">
        {parts.map((p) => (
          <div key={p.key} className="flex items-start gap-2" data-testid="overview-money-part">
            <span className={cn('mt-1.5 size-2.5 shrink-0 rounded-sm', p.bar)} />
            <span className="flex flex-col">
              <span className={cn('text-lg font-semibold tabular-nums', p.flag && 'text-warning')}>
                {formatUsd(p.usd)}{' '}
                <span className="text-sm font-normal text-muted-foreground">{share(p.usd)}%</span>
              </span>
              <span className="text-xs text-muted-foreground">{p.label}</span>
            </span>
          </div>
        ))}
      </div>
      {o.total.unpricedRecords > 0 && (
        <p className="text-xs text-muted-foreground">
          Priced records only: {plural(o.total.unpricedRecords, 'record')} on a subscription add
          nothing here.
        </p>
      )}
    </Card>
  );
}

// ── where the money went ─────────────────────────────────────────────────────────────────────

// Each step's cost, most first: the run shown, then what earlier runs spent on it. Its bars mix
// charged and estimated spend, so no usual is drawn on them (CR-17); a step whose charged cost is
// an outlier against its usual charged prints its money in the warning colour — an estimate never
// is, against a charged usual.
function MoneyBars({ o }: { readonly o: Overview }) {
  const rows = o.stepCosts
    .map((s) => ({ s, shown: floorUsd(s.cost), thrown: floorUsd(s.earlier) }))
    .filter(
      (r) => r.shown + r.thrown > 0 || r.s.cost.unpricedRecords + r.s.earlier.unpricedRecords > 0,
    )
    .toSorted((a, b) => b.shown + b.thrown - (a.shown + a.thrown));
  const max = Math.max(...rows.map((r) => r.shown + r.thrown), 1e-9);
  const pct = (v: number): string => `${String((v / max) * 100)}%`;
  return (
    <Card title="Where the money went" note="warning colour: over twice the usual charged">
      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <Legend swatch="bg-chart-1" label={shownWords(o.shown)} />
        {o.restarts.length > 0 && <Legend swatch="bg-muted-foreground/40" label="earlier runs" />}
      </div>
      <ul className="flex flex-col gap-2.5" data-testid="overview-money-bars">
        {rows.map(({ s, shown, thrown }) => {
          const hot = againstUsual(s, 'cost')?.outlier === true;
          const both = sumRollups([s.cost, s.earlier]);
          return (
            <li
              key={`${s.scope}:${s.stepKey}`}
              className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)_auto] items-center gap-2"
              data-outlier={hot}
              title={`${s.label}: ${fmtUsage(s.cost).text} in ${shownWords(o.shown)}, ${fmtUsage(s.earlier).text} before${
                s.usual === null ? '' : `; usual charged ${formatUsd(s.usual.avgChargedUsd)}`
              }`}
            >
              <span className={cn('truncate text-sm', hot && 'font-medium')}>{s.label}</span>
              <span className="relative flex h-3 gap-px" aria-hidden>
                {shown > 0 && (
                  <span className="h-3 rounded-sm bg-chart-1" style={{ width: pct(shown) }} />
                )}
                {thrown > 0 && (
                  <span
                    className="h-3 rounded-sm bg-muted-foreground/40"
                    style={{ width: pct(thrown) }}
                  />
                )}
                {shown + thrown === 0 && (
                  <span className="h-3 w-full rounded-sm border border-dashed border-border" />
                )}
              </span>
              <span
                className={cn(
                  'truncate text-right text-sm tabular-nums',
                  hot
                    ? 'font-semibold text-warning'
                    : both.unpricedRecords > 0 && 'text-muted-foreground',
                )}
              >
                {fmtUsage(both).text}
              </span>
            </li>
          );
        })}
      </ul>
      {o.unpricedSteps.length > 0 && (
        <p className="text-xs text-muted-foreground" data-testid="overview-unpriced">
          Not priced: {o.unpricedSteps.map((s) => s.label).join(', ')}.
        </p>
      )}
    </Card>
  );
}

// ── which models did the work ────────────────────────────────────────────────────────────────

function ModelMix({ o }: { readonly o: Overview }) {
  const max = Math.max(...o.models.map((m) => m.records), 1);
  return (
    <Card title="Which models did the work" note="records, and what they cost">
      {o.models.length === 0 ? (
        <p className="text-sm text-muted-foreground">No record names a model.</p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="overview-models">
          {o.models.map((m) => (
            <li key={m.model} className="flex flex-col gap-1">
              <span className="flex items-baseline justify-between gap-2">
                <span className="truncate font-mono text-xs">{m.model}</span>
                <span
                  className="shrink-0 text-xs text-muted-foreground tabular-nums"
                  title={fmtUsage(m.cost).tooltip}
                >
                  {plural(m.records, 'record')} · {fmtUsage(m.cost).text}
                </span>
              </span>
              <span className="h-2 rounded-full bg-muted">
                <span
                  className="block h-2 rounded-full bg-chart-1"
                  style={{ width: `${String((m.records / max) * 100)}%` }}
                />
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ── what stands out ──────────────────────────────────────────────────────────────────────────

function StandsOut({ o, hasBaselines }: { readonly o: Overview; readonly hasBaselines: boolean }) {
  const total = floorUsd(o.total);
  const earlier = floorUsd(o.earlier);
  const items: { title: string; body: string }[] = [
    ...(total > 0 && earlier / total >= 0.25
      ? [
          {
            title: `${String(Math.round((earlier / total) * 100))}% of the money went on earlier runs`,
            body: `Before ${shownWords(o.shown)}, ${plural(o.restarts.length, 'earlier run')} spent: ${fmtUsage(o.earlier).text}.`,
          },
        ]
      : []),
    ...(total > 0 && floorUsd(o.rework) / total >= 0.25
      ? [
          {
            title: `${String(Math.round((floorUsd(o.rework) / total) * 100))}% of the money went on work done again`,
            body: `Inside ${shownWords(o.shown)}, steps ran again after a send-back, a redo or a gate cycle: ${fmtUsage(o.rework).text}.`,
          },
        ]
      : []),
    ...o.outliers.map((x) => ({
      title: `${x.label}: ${x.ratio >= 10 ? String(Math.round(x.ratio)) : x.ratio.toFixed(1)}× usual`,
      body: `It ${x.what}.`,
    })),
    ...(o.total.unpricedRecords > 0
      ? [
          {
            title: 'The real cost is higher',
            body: `${plural(o.total.unpricedRecords, 'record')} ran on a subscription and ${o.total.unpricedRecords === 1 ? 'is' : 'are'} not priced, so ${formatUsd(total)} is a floor.`,
          },
        ]
      : []),
  ].slice(0, 4);
  return (
    <Card title="What stands out">
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="overview-stands-out-none">
          {hasBaselines
            ? 'Nothing: every step compared is within twice its usual.'
            : 'Nothing to compare against yet: the usual is not read.'}
        </p>
      ) : (
        <ol className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="overview-stands-out">
          {items.map((it, i) => (
            <li key={it.title} className="flex gap-3 rounded-md bg-muted/40 p-3">
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-warning/15 text-xs font-semibold text-warning">
                {i + 1}
              </span>
              <span className="flex flex-col gap-0.5">
                <span className="text-sm font-medium">{it.title}</span>
                <span className="text-xs text-muted-foreground">{it.body}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

// ── every earlier run, its steps opening in the card ─────────────────────────────────────────

function EarlierRuns({ o, onOpenStep }: { readonly o: Overview; readonly onOpenStep: OpenStep }) {
  const hydrated = useHydrated();
  const earlier = o.runs.filter((r) => !r.shown).toReversed();
  if (earlier.length === 0) return null;
  return (
    <Card title="Earlier runs" note="each step opens in the step card, read-only">
      <ol className="flex flex-col gap-4">
        {earlier.map((run) => (
          <li key={run.id} className="flex flex-col gap-2" data-testid="overview-earlier-run">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
              <span className="font-medium">Run {run.number}</span>
              <span className="text-muted-foreground">{endReasonWords(run.endReason)}</span>
              <span className="tabular-nums" title={fmtUsage(run.cost).tooltip}>
                {fmtUsage(run.cost).text}
              </span>
              <span className="text-xs text-muted-foreground">
                {hydrated
                  ? new Date(run.startedAt).toLocaleString(undefined, {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : '—'}
                {run.endedAt !== null &&
                  ` · ${formatDuration(run.endedAt - run.startedAt, { style: 'compact' })}`}
              </span>
            </div>
            {run.steps.length === 0 ? (
              <p className="text-xs text-muted-foreground">It reached no step.</p>
            ) : (
              <ul className="flex flex-col gap-0.5">
                {run.steps.map((step) => (
                  <li
                    key={step.id}
                    className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 text-sm"
                  >
                    <Button
                      type="button"
                      variant="link"
                      className="h-auto justify-start truncate p-0"
                      data-testid="overview-open-step"
                      onClick={() => {
                        onOpenStep(run.id, step.stepKey, step.phaseId);
                      }}
                    >
                      {step.label}
                    </Button>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {plural(step.rounds, 'round')}
                    </span>
                    <span className="text-right tabular-nums" title={fmtUsage(step.cost).tooltip}>
                      {fmtUsage(step.cost).text}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>
    </Card>
  );
}
