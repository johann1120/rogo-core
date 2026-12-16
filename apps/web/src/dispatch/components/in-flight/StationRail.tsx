// A piece of work's place on the line of stations
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6d "The rail"): one
// equal cell per station (`STATIONS`), lined up with the header above it. The
// stations passed are in ink, the one it is at carries its state's mark, the
// rest are faint.
//
// - Build has one tick per phase, the mark on its phase.
// - A review past its first cycle shows "2/3" by the mark.
// - A queued row is dashed up to Queued, and its note says what it starts
//   after ("starts when CR-41 finishes").
// - A stuck row stops at its mark.
// - An intake has only its own cell, and a note of what it is doing.
//
// Every other cell is faintly shaded, as in the header, so the eye follows a
// column down the line. Decorative: the row names where it is in words.

import { type InFlightState, STATION_IDS, type StationId, stationIndex } from '@rogo/api-schemas';

import { cn } from '@/shared/lib/utils';

import { StateMark } from './StateMark';

type CellKind = 'done' | 'cur' | 'ahead' | 'none';
type LineKind = 'done' | 'wait' | 'ahead' | 'none';

const LINE = new Map<LineKind, string>([
  ['done', 'h-0.5 bg-foreground'],
  ['wait', 'h-0 border-t-[1.5px] border-dashed border-muted-foreground/55'],
  ['ahead', 'h-px bg-muted-foreground/30'],
  ['none', 'hidden'],
]);

const LAST = STATION_IDS.length - 1;
const BUILD = stationIndex('build');
const CELL = `100% / ${String(STATION_IDS.length)}`;

export interface RailCount {
  readonly number: number;
  readonly of: number;
}

export interface StationRailProps {
  readonly station: StationId;
  readonly state: InFlightState;
  /** An intake: its own cell only. */
  readonly intake?: boolean;
  /** At Build: the phase it is on, of the phases not superseded. */
  readonly phase?: RailCount | undefined;
  /** A review's round, of its budget; shown past the first. */
  readonly cycle?: RailCount | undefined;
  /** Beside the mark: a queued row's wait, an intake's doing. */
  readonly note?: string | null | undefined;
  readonly className?: string | undefined;
}

// Where the mark sits inside Build: its phase's place among the phases.
function phaseAt(number: number, of: number): string {
  return `${String(((number - 0.5) / of) * 100)}%`;
}

function cellKind(index: number, current: number, closedAhead: boolean): CellKind {
  if (index < current) return 'done';
  if (index === current) return 'cur';
  return closedAhead ? 'none' : 'ahead';
}

function leftLine(index: number, kind: CellKind, queued: boolean): LineKind {
  if (index === 0 || kind === 'none') return 'none';
  if (kind === 'ahead') return 'ahead';
  return queued ? 'wait' : 'done';
}

function rightLine(
  index: number,
  kind: CellKind,
  state: InFlightState,
  closedAhead: boolean,
): LineKind {
  if (index === LAST || kind === 'none') return 'none';
  if (kind === 'done') return state === 'queued' ? 'wait' : 'done';
  if (kind === 'cur') return state === 'stuck' || closedAhead ? 'none' : 'ahead';
  return 'ahead';
}

function Dot({
  done,
  at,
  faint,
}: {
  readonly done: boolean;
  readonly at: string;
  readonly faint: boolean;
}) {
  return (
    <span
      data-node={done ? 'done' : 'ahead'}
      className={cn(
        'absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full',
        done ? 'bg-foreground' : 'border-[1.25px] border-muted-foreground/45 bg-card',
        faint && 'opacity-60',
      )}
      style={{ left: at }}
    />
  );
}

function Ticks({ phase, markOn }: { phase: RailCount; markOn: number | null }) {
  return Array.from({ length: phase.of }, (_, index) => index + 1)
    .filter((n) => n !== markOn)
    .map((n) => {
      const done = markOn === null || n < markOn;
      return (
        <span
          key={n}
          data-tick={done ? 'done' : 'ahead'}
          className={cn(
            'absolute top-1/2 h-[7px] w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-[1px]',
            done ? 'bg-foreground' : 'bg-muted-foreground/40',
          )}
          style={{ left: phaseAt(n, phase.of) }}
        />
      );
    });
}

export function StationRail({
  station,
  state,
  intake = false,
  phase,
  cycle,
  note,
  className,
}: StationRailProps) {
  const current = stationIndex(station);
  const queued = state === 'queued';
  const hasNote = note !== null && note !== undefined && note !== '';
  // An intake has not reached the line yet; a queued row's note takes the
  // cells after it.
  const closedAhead = intake || (queued && hasNote);

  return (
    <div
      data-slot="station-rail"
      aria-hidden="true"
      className={cn('relative grid h-10.5 grid-cols-9', className)}
    >
      {STATION_IDS.map((id, index) => {
        const kind = cellKind(index, current, closedAhead);
        const buildPhase = index === BUILD && kind === 'cur' ? phase : undefined;
        const at = buildPhase === undefined ? '50%' : phaseAt(buildPhase.number, buildPhase.of);
        const left = leftLine(index, kind, queued);
        const right = rightLine(index, kind, state, closedAhead);
        return (
          <div
            key={id}
            data-station={id}
            data-cell={kind}
            className="relative min-w-0 even:bg-muted/35"
          >
            <span
              data-line={left}
              className={cn('absolute top-1/2 left-0 -translate-y-1/2', LINE.get(left))}
              style={{ width: at }}
            />
            <span
              data-line={right}
              className={cn('absolute top-1/2 right-0 -translate-y-1/2', LINE.get(right))}
              style={{ left: at }}
            />
            {kind === 'done' ? <Dot done at={at} faint={false} /> : null}
            {kind === 'ahead' ? <Dot done={false} at={at} faint={queued} /> : null}
            {buildPhase === undefined ? null : (
              <Ticks phase={buildPhase} markOn={buildPhase.number} />
            )}
            {kind === 'cur' ? (
              <span
                className="absolute top-1/2 z-[1] -translate-x-1/2 -translate-y-1/2"
                style={{ left: at }}
              >
                <StateMark state={state} />
              </span>
            ) : null}
            {kind === 'cur' && cycle !== undefined && cycle.number > 1 ? (
              <span
                data-cycle
                title={`Cycle ${String(cycle.number)} of ${String(cycle.of)}`}
                className={cn(
                  'absolute text-[10px] font-semibold leading-none tabular-nums',
                  state === 'stuck' ? 'text-destructive' : 'text-muted-foreground',
                )}
                style={{ left: `calc(${at} + 0.45rem)`, top: 'calc(50% - 1.05rem)' }}
              >
                {`${String(cycle.number)}/${String(cycle.of)}`}
              </span>
            ) : null}
          </div>
        );
      })}
      {hasNote ? (
        <span
          data-slot="station-rail-note"
          className="absolute top-1/2 -translate-y-1/2 truncate px-1.5 text-[11px] leading-4 text-muted-foreground"
          style={
            intake
              ? { left: `calc(${CELL} * 0.5 + 0.75rem)`, maxWidth: `calc(${CELL} * 7.5)` }
              : {
                  left: `calc(${CELL} * ${String(current + 1)} + 0.25rem)`,
                  maxWidth: `calc(${CELL} * ${String(LAST - current - 1)})`,
                }
          }
        >
          {note}
        </span>
      ) : null}
    </div>
  );
}
