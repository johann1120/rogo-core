// The intake's progress (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4f): Reading the code → Questions (with the open count) → Review →
// Approved.

import { CheckIcon } from '@/shared/components/ui/icons';
import { cn } from '@/shared/lib/utils';

import { PROGRESS_STEPS } from './intake-words';

export interface IntakeProgressProps {
  // 0–3 the step it is on; 4 once approved.
  readonly step: number;
  readonly openQuestions: number;
}

export function IntakeProgress({ step, openQuestions }: IntakeProgressProps) {
  return (
    <ol aria-label="Intake progress" className="flex flex-wrap items-center gap-2 text-sm">
      {PROGRESS_STEPS.map((title, index) => {
        const done = index < step;
        const current = index === step;
        return (
          <li
            key={title}
            aria-current={current ? 'step' : undefined}
            className={cn(
              'flex items-center gap-1.5',
              done && 'text-muted-foreground',
              current && 'font-medium text-foreground',
              !done && !current && 'text-muted-foreground',
            )}
          >
            {index > 0 && <span aria-hidden="true" className="h-px w-6 bg-border" />}
            <span
              aria-hidden="true"
              className={cn(
                'flex size-5 items-center justify-center rounded-full border text-xs',
                done && 'border-success bg-success/15 text-success',
                current && 'border-accent bg-accent/15 text-accent',
              )}
            >
              {done ? <CheckIcon className="size-3" /> : index + 1}
            </span>
            {title}
            {index === 1 && current && openQuestions > 0 && (
              <span className="text-warning">{openQuestions} to answer</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
