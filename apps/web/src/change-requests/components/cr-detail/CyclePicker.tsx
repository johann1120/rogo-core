'use client';

// Which cycle of a step the detail panel is showing.
//
// Every panel below reads ONE record, and until this existed that record was
// always `records.at(-1)` — the newest. A design sent back once therefore had
// its first design, and the reviews that rejected it, sitting on the CR and
// unreachable: the rail's `×2` said two cycles happened, the gate panel said
// "cycle 2 of 3", and nothing on screen could show cycle 1.
//
// The word is "cycle" throughout — the one `GateSummary` prints ("cycle 2 of
// 3") and the one the executor writes onto the record (`cycleOf`). Never
// `attemptNumber`, which is a retry of a SINGLE execution (it crashed, it ran
// again) and is a different axis, and why the panel's "Runs" list cannot
// answer this.

import {
  cycleOf,
  cyclesRunFor,
  gateValidatorsFor,
  leftOutOfRound,
} from '@/change-requests/lib/gateValidators';
import { stepRecords } from '@/change-requests/lib/panel';
import { supersededRecordIds } from '@/change-requests/lib/provisionalVerdict';
import type { StepRecordsInput, WorkflowStepRecords } from '@/change-requests/lib/runTree';
import { deriveStepState } from '@/change-requests/lib/stepState';
import { Button } from '@/shared/components/ui/button';
import { localTimeText, useHydrated } from '@/shared/components/ui/local-time';
import { Pill } from '@/shared/components/ui/pill';
import { DEFAULT_STATUS_CHIP } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import type { ActivityRecordRow, WorkflowStepRow } from '../../lib/snapshotTypes';
import { stepHeadline } from './stepHeadline';
import { stepStateTone } from './stepPanelKit';

export interface CycleOption {
  // Position, 1-based — the panel's key for the pick. Not the cycle number:
  // an unstamped record has none, and the key has to exist for every option.
  readonly key: number;
  // The cycle the record names, or null for an unstamped one (numbered by
  // position in its label).
  readonly cycle: number | null;
  readonly label: string;
  readonly record: ActivityRecordRow;
  readonly replaced: readonly ActivityRecordRow[];
  // A reviewer's provisional verdict its answer-round re-run superseded (8.4).
  readonly superseded: boolean;
}

/**
 * The cycles of a step that can be looked at, oldest first — one per record,
 * except where two records name the SAME cycle.
 *
 * Two records at one cycle is a redo inside that cycle; the last one is the
 * one that stood, so it replaces the earlier in place and they share a chip.
 *
 * Except a past CR's provisional verdict (design-review-convergence 8.4; the
 * questions round is gone since obligation-list-review-and-scoped-revision
 * 5.3, its records stay): a reviewer that asked the doer questions ran again in
 * the same cycle with the answers — the re-run stamped with the round's cycle,
 * like every call of the round — and the re-run names the record it supersedes
 * (`supersedesRecordId`). That is not a redo: the provisional run is the
 * reviewer's own verdict and questions, a run of its own, so it keeps a chip of
 * its own (`cycle N · superseded`) before the re-run's. Folded into the re-run's chip it was a line of tooltip
 * text, never openable — on CR-5 every lens asked and re-ran, L3 never did, so
 * exactly the lenses' earlier runs were out of reach while L3's were not.
 *
 * A record that names no cycle still gets its own chip, numbered by position.
 * This is not an edge case: a gate PRODUCER's first run happens before the
 * gate loop starts, so the executor stamps no cycle on it — CR-8's
 * `solution_architect` is [unstamped, cycle 2]. Dropping the unstamped one
 * left one option, the picker hid itself, and the first design stayed exactly
 * as unreachable as before. Position and cycle agree wherever both exist.
 *
 * A panel member's run is no cycle and no redo of one (`stepRecords`): a
 * cycle's chip is its consolidator's record, or its stand-in while the panel
 * has none.
 *
 * Given the workflow step's records in the current run (`step`, `runTree.ts`), a later run of a
 * cycle replaces an earlier one only inside the same stored round, and the cycle is the round's:
 * after a redo, the next round of cycle 1 is a chip of its own.
 */
export function cycleOptions(
  records: readonly ActivityRecordRow[],
  step?: WorkflowStepRecords,
): CycleOption[] {
  const steps = stepRecords(records);
  const cycleOfRecord = (record: ActivityRecordRow): number | null => cycleOf(record, step);
  // The seat a run of a cycle replaces: its round when placed, else its cycle.
  const seatKeyOf = (record: ActivityRecordRow, cycle: number | null): string | null => {
    const round = step?.roundOf(record.id);
    if (round !== undefined && round.id !== null) return `round:${round.id}`;
    return cycle === null ? null : `cycle:${String(cycle)}`;
  };
  const superseded = supersededRecordIds(steps);
  const kept: { record: ActivityRecordRow; replaced: ActivityRecordRow[] }[] = [];
  const seatOfCycle = new Map<string, number>();
  for (const record of steps) {
    // A superseded provisional verdict: a chip of its own, never a seat a
    // later run of its cycle replaces.
    if (superseded.has(record.id)) {
      kept.push({ record, replaced: [] });
      continue;
    }
    const key = seatKeyOf(record, cycleOfRecord(record));
    const seat = key === null ? undefined : seatOfCycle.get(key);
    if (seat === undefined) {
      if (key !== null) seatOfCycle.set(key, kept.length);
      kept.push({ record, replaced: [] });
    } else {
      // `splice`, not `kept[seat] = record`: an index write is a "generic
      // object injection sink" to the security linter even with a number.
      const previous = kept.at(seat);
      if (previous !== undefined) {
        kept.splice(seat, 1, {
          record,
          replaced: [...previous.replaced, previous.record],
        });
      }
    }
  }
  return kept.map(({ record, replaced }, i) => {
    const cycle = cycleOfRecord(record);
    const label = `cycle ${String(cycle ?? i + 1)}`;
    const isSuperseded = superseded.has(record.id);
    return {
      key: i + 1,
      cycle,
      label: isSuperseded ? `${label} · superseded` : label,
      record,
      replaced,
      superseded: isSuperseded,
    };
  });
}

/** A gate cycle a reviewer was not asked in, and why — shown as a chip that opens nothing. */
export interface LeftOutCycle {
  readonly cycle: number;
  // `leftOutOfRound`'s words: `not needed — <reason>` for a concern lens the change did not
  // need, `not run — checks failed` behind a failed check.
  readonly why: string;
}

/**
 * The cycles of its gate a validator has no record in because the gate left it out on purpose
 * — a concern lens the round did not need (`skippedLenses`), a reviewer behind a failed check
 * — read off the round's own records (`leftOutOfRound`), oldest first. Without them the picker
 * of a lens first asked in cycle 2 started at "cycle 2", and one asked only in the cycle that
 * passed showed no picker at all: the gate's cycle 1 was missing from it with no word why.
 *
 * `steps` is the validator's table — the CR's, or its phase's — and `records` its gate's records in
 * the current run (`runTree.ts`, read by round) or its scope's. Empty for a step that is no
 * gate's validator, and for a cycle that is owed and has no record yet (a round still running):
 * only what the gate decided is shown.
 */
export function leftOutCycles(
  activityType: string,
  steps: readonly WorkflowStepRow[],
  records: StepRecordsInput,
): LeftOutCycle[] {
  const gate = steps.find(
    (step) =>
      step.kind === 'gate_cycle' &&
      step.config.producerActivityType !== activityType &&
      step.config.validatorActivityTypes.includes(activityType),
  );
  if (gate === undefined) return [];
  const expected = gateValidatorsFor(gate, records);
  if (!expected.includes(activityType)) return [];
  const ran = new Set(
    stepRecords(records)
      .filter((r) => r.activityType === activityType)
      .map((r) => cycleOf(r, 'rounds' in records ? records : undefined)),
  );
  const out: LeftOutCycle[] = [];
  const last = cyclesRunFor(expected, records) ?? 0;
  for (let cycle = 1; cycle <= last; cycle++) {
    if (ran.has(cycle)) continue;
    const why = leftOutOfRound(expected, activityType, cycle, records);
    if (why !== null) out.push({ cycle, why });
  }
  return out;
}

// The chips in cycle order: each left-out cycle before the first option of a
// later cycle; an unstamped option (a producer's first run) holds its place.
type Chip = { kind: 'run'; option: CycleOption } | { kind: 'left-out'; leftOut: LeftOutCycle };

function chipsOf(options: readonly CycleOption[], leftOut: readonly LeftOutCycle[]): Chip[] {
  const pending = leftOut.toSorted((a, b) => a.cycle - b.cycle);
  const chips: Chip[] = [];
  for (const option of options) {
    while (option.cycle !== null && (pending[0]?.cycle ?? Infinity) < option.cycle) {
      const next = pending.shift();
      if (next !== undefined) chips.push({ kind: 'left-out', leftOut: next });
    }
    chips.push({ kind: 'run', option });
  }
  for (const rest of pending) chips.push({ kind: 'left-out', leftOut: rest });
  return chips;
}

function started(record: ActivityRecordRow): string | null {
  return record.startedAt === null
    ? null
    : `started ${localTimeText(record.startedAt, 'datetime')}`;
}

function chipTitle(option: CycleOption, hydrated: boolean): string | undefined {
  const headline = stepHeadline(option.record);
  // A past CR's provisional verdict its re-run replaced says so before anything else.
  const standing = option.superseded ? 'superseded by a later run of its cycle' : null;
  if (!hydrated) return [headline, standing].filter((l) => l !== null).join('\n') || undefined;
  const lines = [headline, standing, started(option.record)];
  for (const record of option.replaced) {
    const parts = [
      deriveStepState(record, false).label,
      `attempt ${String(record.attemptNumber)}`,
      started(record),
    ];
    lines.push(`replaced an earlier run: ${parts.filter((part) => part !== null).join(', ')}`);
  }
  return lines.filter((line) => line !== null).join('\n') || undefined;
}

export function CyclePicker({
  options,
  leftOut = [],
  selected,
  onSelect,
}: {
  readonly options: readonly CycleOption[];
  // The gate cycles this reviewer was left out of (`leftOutCycles`): a chip
  // each, in its place, that says why and opens nothing.
  readonly leftOut?: readonly LeftOutCycle[];
  // The cycle on screen. The panel resolves "newest" to a key before handing
  // it here, so exactly one chip is always current.
  readonly selected: number | null;
  readonly onSelect: (key: number) => void;
}) {
  const hydrated = useHydrated();
  // One cycle is the common case — the gate passed first time — and a lone
  // "cycle 1" chip is noise with nothing to switch to. A run beside a cycle
  // the gate left this reviewer out of is not: the cycle is the gate's.
  if (options.length === 0 || options.length + leftOut.length < 2) return null;
  return (
    <nav
      aria-label="Cycles of this step"
      className="mt-2 flex flex-wrap items-center gap-1"
      data-testid="cycle-picker"
    >
      {chipsOf(options, leftOut).map((chip) => {
        if (chip.kind === 'left-out') {
          const { cycle, why } = chip.leftOut;
          return (
            <Pill
              key={`left-out-${String(cycle)}`}
              data-testid="cycle-chip-left-out"
              title={why}
              className={cn(DEFAULT_STATUS_CHIP, 'font-normal tabular-nums')}
            >
              cycle {cycle}: {why.split(' — ')[0]}
            </Pill>
          );
        }
        const { option } = chip;
        const { key, label, record } = option;
        const current = key === selected;
        return (
          <Button
            key={key}
            type="button"
            variant="ghost"
            size="sm"
            data-testid="cycle-chip"
            aria-current={current ? 'true' : undefined}
            // What that cycle concluded — the same one-line fact the rail
            // shows, so "rejected" reads differently from "approved" before
            // anyone clicks.
            title={chipTitle(option, hydrated)}
            onClick={() => {
              onSelect(key);
            }}
            className={cn(
              'h-auto rounded-sm px-2 py-0.5 text-xs tabular-nums',
              current
                ? 'bg-muted text-foreground'
                : stepStateTone(deriveStepState(record, false).kind),
            )}
          >
            {label}
          </Button>
        );
      })}
    </nav>
  );
}
