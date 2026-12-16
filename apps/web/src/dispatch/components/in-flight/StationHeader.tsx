// The line's header (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6d "The station header"): one column per station, each with its count and a
// stack of its marks, so where work piles up shows before any row is read.
// Every other station is faintly shaded, as the rails below it are, so the
// eye follows a column down the whole line. A click filters the page to that
// station; a second click lets it go.
//
// The marks are the rows' own (`StateMark`, small and still); the one the
// pointer is on elsewhere on the page (`hotId`) is ringed. At most twelve
// are stacked; the count says the rest.

import { type InFlightState, STATIONS, type StationId } from '@rogo/api-schemas';

import { Button } from '@/shared/components/ui/button';
import { cn } from '@/shared/lib/utils';

import { StateMark } from './StateMark';

const SHORT = new Map<StationId, string>([
  ['intake', 'Intake'],
  ['queued', 'Queue'],
  ['design', 'Design'],
  ['design_review', 'D. rev'],
  ['plan', 'Plan'],
  ['plan_review', 'P. rev'],
  ['build', 'Build'],
  ['final_review', 'Final'],
  ['done', 'Done'],
]);

const STACK = 12;

export interface StationHeaderProps {
  readonly stations: readonly {
    readonly station: StationId;
    readonly marks: readonly { readonly id: string; readonly state: InFlightState }[];
  }[];
  readonly selected: StationId | null;
  readonly onSelect: (station: StationId | null) => void;
  readonly hotId?: string | null;
  readonly className?: string;
}

export function StationHeader({
  stations,
  selected,
  onSelect,
  hotId = null,
  className,
}: StationHeaderProps) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a row of toggle buttons laid out as the line's grid, not a form's fieldset
    <div
      role="group"
      aria-label="Where the work is"
      data-slot="station-header"
      className={cn('grid grid-cols-9 items-end self-stretch', className)}
    >
      {STATIONS.map(({ id, label }) => {
        const marks = stations.find((s) => s.station === id)?.marks ?? [];
        const count = marks.length;
        const on = selected === id;
        return (
          <Button
            key={id}
            type="button"
            variant="ghost"
            data-station={id}
            aria-pressed={on}
            aria-label={`${String(count)} at ${label}`}
            title={`${String(count)} at ${label}. ${on ? 'Click to show every station.' : 'Click to show only these.'}`}
            className={cn(
              'h-full min-w-0 flex-col justify-end gap-1.5 rounded-b-none px-0 pt-1.5 pb-2 font-normal even:bg-muted/35',
              on && 'bg-accent/12 even:bg-accent/12 hover:bg-accent/15',
            )}
            onClick={() => {
              onSelect(on ? null : id);
            }}
          >
            <span
              aria-hidden="true"
              className="flex min-h-7 w-11.5 flex-wrap-reverse content-start items-end justify-center gap-[3px]"
            >
              {marks.slice(0, STACK).map((mark) => (
                <StateMark
                  key={mark.id}
                  state={mark.state}
                  size="sm"
                  still
                  className={
                    mark.id === hotId
                      ? 'ring-2 ring-ring ring-offset-1 ring-offset-card'
                      : undefined
                  }
                />
              ))}
            </span>
            <span
              data-slot="station-count"
              className={cn(
                'text-[13px] leading-none tabular-nums',
                count === 0 ? 'font-medium text-muted-foreground/55' : 'font-semibold',
              )}
            >
              {count}
            </span>
            <span className="flex min-h-[1.9rem] max-w-full items-start justify-center px-0.5 text-center text-xs leading-[0.95rem] text-balance whitespace-normal text-muted-foreground">
              <span className="@max-[900px]:hidden">{label}</span>
              <span className="hidden @max-[900px]:inline">{SHORT.get(id) ?? label}</span>
            </span>
          </Button>
        );
      })}
    </div>
  );
}
