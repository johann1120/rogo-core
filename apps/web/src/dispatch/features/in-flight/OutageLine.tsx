// Trouble that hits everything, said once (_plans/initiatives-and-epics/detailed-design-stage3.md,
// decision 7 and 6d "The outage line"): one line above the line and the
// column — what is down, since when, how many running steps it holds, that
// nothing new starts, and the check's fix. The rows it holds turn grey and
// say so; Stuck keeps only what is stuck for its own reasons.
//
// A blocking check that holds nothing (`assignments.global`) only means
// nothing new can start: running work goes on.

import type { InFlightOutage } from '@rogo/api-schemas';
import { StateMark } from '@/dispatch/components/in-flight/StateMark';
import { formatAge, msSince } from '@/dispatch/lib/inFlightWords';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';

export function OutageLine({
  outage,
  held,
  nowMs,
}: {
  readonly outage: InFlightOutage;
  /** How many running steps it holds. */
  readonly held: number;
  readonly nowMs: number;
}) {
  const since = formatAge(msSince(outage.since, nowMs));
  const steps = held === 1 ? '1 running step is' : `${String(held)} running steps are`;
  const holds = outage.holding
    ? `${steps} held, not stuck; they go on when it is back.`
    : 'Running work goes on.';
  return (
    <Banner
      tone="destructive"
      role="status"
      data-slot="outage-line"
      className="flex flex-wrap items-center gap-2.5 py-2 text-[13px]"
    >
      <StateMark state="stuck" size="sm" still />
      <span>
        <b className="font-semibold">{outage.title}</b>
        {since === 'just now' ? ', just now.' : ` for ${since}.`} {holds}
        {outage.detail === null ? null : ` ${outage.detail}`}
      </span>
      <span className="text-xs text-muted-foreground">Nothing new starts until then.</span>
      {outage.fix === null ? null : (
        <Button asChild variant="outline" size="sm" className="ml-auto h-7">
          <a href={outage.fix.href}>{outage.fix.label}</a>
        </Button>
      )}
    </Banner>
  );
}
