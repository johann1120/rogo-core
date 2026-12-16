// Which reviewers a gate expected — the one answer, shared by the step rail
// and the gate summary so the two cannot disagree about who was owed.
//
// `validatorActivityTypes` is the union across every assurance level (design
// review carries six), so it is the wrong list to show: at L3 it would mark
// `design_review_l1` and `_l2` missing when they were never wanted. The right
// list is `validatorsByLevel[level]`, where the level comes off the step the
// gate names as its `levelSource` (design triage, for design review).

//
// Given a gate's own records in the current run (`runTree.ts`'s `WorkflowStepRecords`), a round
// is the gate's stored round — its seats, at its gate cycle — not every record told that cycle;
// what the gate reads of other steps (the level its source published) comes from the step's
// scope in the current run. A plain list is read as before.

import { levelRecordOf, verdictPartsOf } from './delivery';
import { stepRecords, withoutPanelMembers } from './panel';
import { cycleOf } from './recordCycle';
import { latestCycleOf, recordsAtCycle, recordsOf, type StepRecordsInput } from './runTree';
import type { ActivityRecordRow, WorkflowStepRow } from './snapshotTypes';

// What a gate reads of its scope: a step's scope in the current run, or the list it was given.
function scopeOf(input: StepRecordsInput): readonly ActivityRecordRow[] {
  return 'rounds' in input ? input.scope : input;
}

function isPlaced(input: StepRecordsInput): boolean {
  return 'rounds' in input && input.source === 'run_tree';
}

function levelSourceOf(step: WorkflowStepRow): number | null {
  const raw = (step.config as Record<string, unknown>)['levelSource'];
  return typeof raw === 'number' ? raw : null;
}

/**
 * The assurance level a record was TOLD to run at.
 *
 * Written by the workflow into `inputData.parameters.assuranceLevel`
 * (`shared-steps.ts`, persisted by `activity-executor.ts`'s
 * `stepParametersOf`) — the same place `cycleOf` reads its cycle from, and the
 * exact value the run saw. Never sniffed from an activity's own type string.
 */
function toldLevelOf(record: ActivityRecordRow): number | null {
  const parameters = record.inputData?.['parameters'];
  if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters)) {
    return null;
  }
  const level = (parameters as Record<string, unknown>)['assuranceLevel'];
  return typeof level === 'number' && Number.isInteger(level) && level >= 1 ? level : null;
}

/**
 * The level THIS gate ran at, read off the records of its own producer and
 * validators — the last one that names a told level.
 *
 * Scoped to the gate's own activities on purpose. A CR scope holds the design
 * gate's records and the plan gate's, and both carry told levels; the last one
 * in the list is not necessarily this gate's.
 */
function toldLevelForGate(step: WorkflowStepRow, records: StepRecordsInput): number | null {
  if (step.kind !== 'gate_cycle') return null;
  const mine = new Set<string>([
    step.config.producerActivityType,
    ...step.config.validatorActivityTypes,
  ]);
  let told: number | null = null;
  for (const record of stepRecords(records)) {
    if (!mine.has(record.activityType)) continue;
    const level = toldLevelOf(record);
    if (level !== null) told = level;
  }
  return told;
}

/**
 * The assurance level this gate resolved to, or null when its runs were told
 * none and its source step has not run or published no level.
 *
 * What the gate's own runs were TOLD comes first, as in `gateValidatorsFor`:
 * the workflow takes the max over every hoisted level, the design's own
 * included, so a gate can run above the level its source published (a design
 * triage at 2, the design review at L3). Reading the source first expected
 * `design_review_l2`, found no record of it, and showed the round with no
 * validator and its decision "in progress". The source's level is the answer
 * only for a gate whose runs recorded none.
 */
export function gateLevelFor(
  step: WorkflowStepRow,
  steps: readonly WorkflowStepRow[],
  input: StepRecordsInput,
): number | null {
  const told = toldLevelForGate(step, input);
  const records = scopeOf(input);
  if (told !== null) return told;
  const sourceIndex = levelSourceOf(step);
  if (sourceIndex !== null) {
    const source = steps.find((s) => s.stepIndex === sourceIndex);
    if (source?.kind === 'activity') {
      const sourceRecord = withoutPanelMembers(records).findLast(
        (r) => r.activityType === source.activityType,
      );
      const level = levelRecordOf(sourceRecord)?.forWorkflow.assuranceLevel;
      if (typeof level === 'number') return level;
    }
  }
  // A PHASE gate names no level source — it cannot point at a step index in
  // the CR workflow (`step-tables.ts`), and its level arrives as
  // `inheritedAssurance`: what its runs were told, read above, is the only
  // answer on this side of the wire.
  return null;
}

/**
 * The validators a gate wanted at a given level. Falls back to the flat union
 * when the level is unknown: an over-wide list is a worse summary than a
 * right-sized one, but still better than a silently short one.
 */
export function validatorsAtLevel(step: WorkflowStepRow, level: number | null): readonly string[] {
  if (step.kind !== 'gate_cycle') return [];
  const byLevel = step.config.validatorsByLevel;
  if (byLevel === undefined || level === null) return step.config.validatorActivityTypes;
  return byLevel[String(level)] ?? step.config.validatorActivityTypes;
}

/**
 * Convenience for callers that hold the records but not the step list — the
 * level is read off whichever record published one, which is the same answer
 * as `gateLevelFor` whenever the gate has a `levelSource`.
 */
export function gateValidatorsFor(
  step: WorkflowStepRow,
  input: StepRecordsInput,
): readonly string[] {
  if (step.kind !== 'gate_cycle') return [];
  // What this gate's own runs were told, first. A phase gate publishes no
  // level anywhere — CR-8's code review resolved to L3 and ran exactly
  // `code_review_l3` + `local_verification`, but the fallback below found
  // nothing and widened to the union, so the rail listed L1 and L2 as
  // reviewers with "no result" that were never asked to run.
  const told = toldLevelForGate(step, input);
  if (told !== null) return validatorsAtLevel(step, told);
  const published = withoutPanelMembers(scopeOf(input)).findLast(
    (r) => typeof levelRecordOf(r)?.forWorkflow.assuranceLevel === 'number',
  );
  const raw = levelRecordOf(published)?.forWorkflow.assuranceLevel;
  return validatorsAtLevel(step, typeof raw === 'number' ? raw : null);
}

// The round a record ran in lives in its own module (`panel.ts` reads it too);
// re-exported here, where every gate reader already imports it from.
export { cycleOf } from './recordCycle';

/**
 * How many rounds a gate has actually turned, over the activities that make it
 * up — the highest cycle any of their records names.
 *
 * `null` when no record names one. That is the ordinary case (a step outside a
 * gate, or a gate that has not run), and it is deliberately not `1`: the caller
 * shows nothing rather than asserting a round nobody recorded. A design sent
 * back once reads 2 here, which is the whole point — the rail says
 * design → review → design → review happened without replaying it.
 *
 * Read over the step records (`stepRecords`): a panel member is never a round
 * of its own, but a round whose members are still running is — through the
 * panel's stand-in — the round the gate is on.
 */
export function cyclesRunFor(
  activityTypes: readonly string[],
  input: StepRecordsInput,
): number | null {
  const wanted = new Set(activityTypes);
  // A placed gate is on its latest round's gate cycle (after a redo, lower than an earlier one).
  if (isPlaced(input)) return latestCycleOf(input, wanted);
  let highest: number | null = null;
  for (const r of stepRecords(input)) {
    if (!wanted.has(r.activityType)) continue;
    const cycle = cycleOf(r);
    if (cycle !== null && (highest === null || cycle > highest)) highest = cycle;
  }
  return highest;
}

/**
 * Whether a gate validator with no record in round `cycle` was left out of it
 * on purpose. A gate that holds a system check and a reviewer runs the check
 * first and the reviewer only when it passed (`verify-before-review`,
 * apps/api/src/change-requests/infrastructure/temporal/workflows/shared-steps.ts), so a round
 * whose check did not pass has no review in it — and none is owed. Showing
 * that reviewer as "no result" would say the gate expected a verdict it never
 * asked for.
 *
 * Read off the round's own records, never an activity's type string: a
 * sibling validator whose record is a system check (`shape: 'system_result'`)
 * that finished without approving. A check still running decides nothing yet.
 */
export function skippedBehindCheck(
  validators: readonly string[],
  activityType: string,
  cycle: number | null,
  input: StepRecordsInput,
): boolean {
  if (cycle === null) return false;
  const round = roundAt(validators, cycle, input);
  if (round.some((r) => r.activityType === activityType)) return false;
  return round.some((r) => r.activityType !== activityType && failedCheck(r));
}

// The validators' step records in round `cycle`: the placed gate's round at that gate cycle, else
// every record told it.
function roundAt(
  validators: readonly string[],
  cycle: number,
  input: StepRecordsInput,
): ActivityRecordRow[] {
  const atCycle = isPlaced(input)
    ? recordsAtCycle(input, cycle)
    : recordsOf(input).filter((r) => cycleOf(r) === cycle);
  return stepRecords(atCycle).filter((r) => validators.includes(r.activityType));
}

function failedCheck(record: ActivityRecordRow): boolean {
  if (record.status === 'in_progress') return false;
  if (levelRecordOf(record)?.shape !== 'system_result') return false;
  return record.status !== 'success' || verdictPartsOf(record)?.decision !== 'approved';
}

/** What a reviewer left out behind a failed check reads as, wherever it is shown. */
export const SKIPPED_BEHIND_CHECK = 'not run — checks failed';

/**
 * Why a concern lens (cost, security, ops) with no record in round `cycle`
 * was left out of it, or null when it was not.
 *
 * The design gate runs only the lenses a change needs (`lenses-by-change`,
 * apps/api/src/change-requests/core/domain/review-lenses.ts), and every call a narrowed round
 * makes carries the lenses it left out and why (`inputData.parameters
 * .skippedLenses`). Read off the round's own records, like
 * `skippedBehindCheck` — never off an activity's type string.
 */
export function lensSkipReason(
  validators: readonly string[],
  activityType: string,
  cycle: number | null,
  input: StepRecordsInput,
): string | null {
  if (cycle === null) return null;
  const round = roundAt(validators, cycle, input);
  if (round.some((r) => r.activityType === activityType)) return null;
  for (const record of round) {
    const reason = skippedLensesOf(record).find((s) => s.activityType === activityType)?.reason;
    if (reason !== undefined) return reason;
  }
  return null;
}

function skippedLensesOf(record: ActivityRecordRow): { activityType: string; reason: string }[] {
  const parameters = record.inputData?.['parameters'];
  if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters)) {
    return [];
  }
  const skipped = (parameters as Record<string, unknown>)['skippedLenses'];
  if (!Array.isArray(skipped)) return [];
  return skipped.flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { activityType, reason } = entry as Record<string, unknown>;
    return typeof activityType === 'string' && typeof reason === 'string'
      ? [{ activityType, reason }]
      : [];
  });
}

/** What a concern lens the change did not need reads as, wherever it is shown. */
export const LENS_NOT_NEEDED = 'not needed';

/**
 * Whether the gate left a validator with no record in round `cycle` out on
 * purpose, and what that reads as: `not run — checks failed` behind a failed
 * check, `not needed — <why>` for a concern lens the change did not need.
 * Null when it was owed and is missing. Either way, a validator left out is
 * neither a pass nor a block.
 */
export function leftOutOfRound(
  validators: readonly string[],
  activityType: string,
  cycle: number | null,
  records: StepRecordsInput,
): string | null {
  if (skippedBehindCheck(validators, activityType, cycle, records)) return SKIPPED_BEHIND_CHECK;
  const reason = lensSkipReason(validators, activityType, cycle, records);
  return reason === null ? null : `${LENS_NOT_NEEDED} — ${reason}`;
}
