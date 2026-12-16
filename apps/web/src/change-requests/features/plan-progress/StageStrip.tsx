'use client';

// The CR-level steps, before and after the phases — always mounted, from
// creation to merge, so the strip always answers "where are we".
//
// Two marks, never confused (cr-focus-view-declutter 4.2 / 4.3): the CURRENT
// stage — what is happening now, `liveStepOf`'s — wears its state's chip; the
// SHOWN stage — the one holding the step the detail panel shows — carries
// `aria-current="step"` and the accent underline, the same accent StepRail's
// selected card edge uses. Both sit on wrappers: the ghost Button is not
// re-styled, it inherits its colour from them.

import { Button } from '@/shared/components/ui/button';
import { NODE_STATE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import type { LiveStepWhy } from './live-step';
import type { CurrentStage, Stage } from './types';

// What a screen reader hears after the current stage's title. A completed
// change request's closer is current without being "now", so it says nothing.
const WHY_WORDS: Record<LiveStepWhy, string | null> = {
  running: '(running)',
  waiting: '(waiting)',
  stopped: '(stopped)',
  closer: null,
};

export function StageStrip({
  stages,
  currentStage,
  shownStageId,
  onSelect,
}: {
  readonly stages: readonly Stage[];
  readonly currentStage: CurrentStage | null;
  readonly shownStageId: string | null;
  readonly onSelect: (nodeId: string, activityType: string | null) => void;
}) {
  if (stages.length === 0) return null;
  return (
    // `py-1`, not `py-2`: at 1440px the default workflow's stages wrap to two
    // rows, and Focus must stay inside CrLiveView's 331px chrome budget.
    <ol
      className="flex flex-wrap items-center gap-x-1 gap-y-1 rounded-lg border bg-card px-3 py-1 text-sm"
      aria-label="Stages"
    >
      {stages.map((stage, i) => {
        const current = currentStage !== null && currentStage.id === stage.id ? currentStage : null;
        // The current stage's glyph is its chip's: a stage the run stopped on
        // reads ✕ whatever its own dot said.
        const tone = NODE_STATE[current === null ? stage.state : current.state];
        const shown = stage.id === shownStageId;
        const muted = stage.state === 'pending' || stage.state === 'skipped';
        const why = current === null ? null : WHY_WORDS[current.why];
        return (
          <li key={stage.id} className="flex items-center gap-1">
            {i > 0 && (
              <span aria-hidden="true" className="text-muted-foreground">
                →
              </span>
            )}
            <span
              data-testid="stage-shown-mark"
              className={cn('border-b-2', shown ? 'border-accent' : 'border-transparent')}
            >
              <span
                data-testid="stage-tone"
                className={cn(
                  'inline-flex rounded-md',
                  current === null && (muted ? 'text-muted-foreground' : 'text-foreground'),
                  current !== null && 'border font-medium',
                  current !== null && NODE_STATE[current.state].chip,
                )}
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-auto gap-1 px-1.5 py-0.5 text-sm"
                  aria-current={shown ? 'step' : undefined}
                  onClick={() => {
                    onSelect(stage.nodeId, stage.activityType);
                  }}
                >
                  <span aria-hidden="true" className={current === null ? tone.dot : undefined}>
                    {tone.icon}
                  </span>
                  {stage.title}
                  {/* A flex item: the space between is not drawn, only read. */}
                  {why !== null && ' '}
                  {why !== null && <span className="sr-only">{why}</span>}
                </Button>
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
