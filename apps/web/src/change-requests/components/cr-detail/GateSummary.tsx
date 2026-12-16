'use client';

// The cross-cutting "where is this gate" row: which review round we're in,
// out of how many, and how each validator that has weighed in at this round
// called it. Composed above any panel whose step is a gate validator, or a
// gate producer's panel from cycle 2 on (`deriveGateSummary`, this folder) —
// `SummaryBody` (ActivityDetailPanel.tsx) wires it in centrally, once, over
// every gate. No reviewer panel below it knows this row exists.
//
// Every chip goes somewhere (rule 4): a reviewer word IS a button, selecting
// that validator's step in whichever view is on screen — the same
// `onSelect(nodeId, activityType)` contract `StepRail`/`WorkflowGraph` use.
//
// "Show cycle N" opens the page's gate cycles tab at this gate and cycle
// (in-session-doer-validation 11.3): the card stays the place for one step,
// the tab the place for the sequence. Only where the page offers the tab
// (`GateCycleLinkContext`) and the cycle is in it.

import { gateBudgetLabel } from '@/change-requests/lib/gateBudget';
import { Button } from '@/shared/components/ui/button';
import { cn } from '@/shared/lib/utils';

import type { GateSummaryModel } from './deriveGateSummary';
import { useGateCycleLink } from './GateCycleView';

export function GateSummary({
  model,
  onSelect,
}: {
  readonly model: GateSummaryModel;
  readonly onSelect?: ((nodeId: string, activityType: string) => void) | undefined;
}) {
  const link = useGateCycleLink();
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1" data-testid="gate-summary">
      <span className="text-xs font-medium text-muted-foreground">Reviews this cycle</span>
      <span className="text-xs text-muted-foreground">
        {gateBudgetLabel(model.cycle, model.budget)}
      </span>
      {model.validators.map((v) => (
        <Button
          key={v.activityType}
          variant="ghost"
          size="sm"
          className={cn(
            'h-auto p-0 text-xs',
            // A blocking verdict is why the round isn't clean — it must read
            // heavier than a sibling's plain pass, not the same weight in a
            // different colour (a reader scanning the row landed on the pass
            // and missed the block sitting right next to it).
            v.severity === 'blocking' ? 'font-semibold' : 'font-normal',
          )}
          onClick={() => onSelect?.(v.nodeId, v.activityType)}
        >
          {v.label} <span className={cn('ml-1', v.tone)}>{v.verdictLabel}</span>
        </Button>
      ))}
      {link?.canShow(model.cycle) === true && (
        <Button
          variant="ghost"
          size="sm"
          className="h-auto p-0 text-xs font-normal text-muted-foreground hover:text-foreground"
          data-testid="gate-summary-show-cycle"
          onClick={() => {
            link.show(model.cycle);
          }}
        >
          Show cycle {model.cycle}
        </Button>
      )}
      {model.override !== null && (
        <span className="basis-full text-xs text-warning" data-testid="gate-override">
          Overridden by {model.override.by}: {model.override.reason}
        </span>
      )}
    </div>
  );
}
