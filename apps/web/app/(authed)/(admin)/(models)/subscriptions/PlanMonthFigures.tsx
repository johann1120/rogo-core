// This month on the plans (tokens-and-cost-everywhere 6.5): each plan's tokens and API-equivalent
// $ against its current price, and each model's $ per 1M tokens, cache-hit rate and cache savings
// at current rates — the figures the api reads from the published `run_insights.v_plan_month`,
// the same rows Grafana's "Plan value" and "$ per 1M tokens by model" panels read. Rendering only:
// every figure and its wording come from the api's figures and `formatUsage` / `planFigureWords`.

import type { PlanFigures, PlanModelFigure, Subscription } from '@rogo/api-schemas';

import {
  cacheHitWords,
  monthWords,
  perMillionWords,
  planValueWords,
  priceWords,
  savingsWords,
} from '@/models/lib/planFigureWords';
import { LoadError } from '@/shared/components/ui/load-error';
import { formatUsage } from '@/shared/lib/formatUsage';

const SUBHEAD = 'text-xs font-medium uppercase tracking-wide text-muted-foreground';

function Usage({
  usage,
  testId,
}: {
  readonly usage: PlanModelFigure['usage'];
  readonly testId: string;
}) {
  const { text, tooltip } = formatUsage(usage);
  return (
    <span className="tabular-nums" title={tooltip} data-testid={testId}>
      {text}
    </span>
  );
}

function ModelRow({ figure }: { readonly figure: PlanModelFigure }) {
  return (
    <li
      className="grid grid-cols-1 gap-x-4 gap-y-0.5 py-1.5 text-[13px] sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]"
      data-testid="plan-month-model"
    >
      <span className="truncate font-mono text-xs">{figure.model ?? 'unknown model'}</span>
      <span className="flex flex-wrap gap-x-3 text-muted-foreground">
        <Usage usage={figure.usage} testId="plan-month-model-usage" />
        <span>{perMillionWords(figure.usdPerMillionTokens)}</span>
        <span>{cacheHitWords(figure.cacheHitRate)}</span>
        <span>{savingsWords(figure.savings)}</span>
      </span>
    </li>
  );
}

export function PlanMonthFigures({
  figures,
  error,
  subscriptions,
}: {
  readonly figures: PlanFigures | null;
  readonly error?: unknown;
  readonly subscriptions: readonly Subscription[];
}) {
  const nameOf = new Map(subscriptions.map((s) => [s.harness, s.displayName]));
  return (
    <section
      aria-labelledby="plan-month-heading"
      className="flex flex-col gap-4 rounded-lg border bg-card p-4"
      data-testid="plan-month"
    >
      <div className="flex flex-col gap-1">
        <h2 id="plan-month-heading" className="text-[15px] font-semibold">
          {figures === null ? 'This month' : `This month · ${monthWords(figures.month)} (UTC)`}
        </h2>
        <p className="text-xs text-muted-foreground">
          API-equivalent at list price — what the work would have cost on a key, never what a plan
          billed. A plan’s value is at its current price; savings are at current rates.
        </p>
      </div>
      {figures === null ? (
        <LoadError what="this month’s figures" error={error} />
      ) : (
        <>
          <ul className="flex flex-col divide-y" aria-label="Plans this month">
            {figures.plans.map((plan) => (
              <li
                key={plan.subscription}
                className="flex flex-col gap-1 py-2"
                data-testid="plan-month-plan"
              >
                <span className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-[13px] font-medium">
                    {nameOf.get(plan.subscription) ?? plan.subscription}
                  </span>
                  <span className="text-[13px] tabular-nums" data-testid="plan-month-value">
                    {planValueWords(plan)}
                  </span>
                </span>
                <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                  {plan.sessions === 0 ? (
                    <span>no sessions this month</span>
                  ) : (
                    <Usage usage={plan.usage} testId="plan-month-usage" />
                  )}
                  <span>{priceWords(plan.planPriceUsdMonthly)}</span>
                  {plan.runningSessions > 0 && <span>{plan.runningSessions} still running</span>}
                </span>
              </li>
            ))}
          </ul>
          <div className="flex flex-col gap-1">
            <h3 className={SUBHEAD}>By model</h3>
            {figures.models.length === 0 ? (
              <p className="text-[13px] text-muted-foreground">
                No session ran on a plan this month.
              </p>
            ) : (
              <ul className="flex flex-col divide-y">
                {figures.models.map((figure) => (
                  <ModelRow key={figure.model ?? '\u0000'} figure={figure} />
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}
