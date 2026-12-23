// A gate's retired validators, put back into the definition a change request is
// READ with wherever its own records show the gate ran them
// (_plans/obligation-list-review-and-scoped-revision.md, 1.4).
//
// The design gate's concern lenses (security, ops, cost) left the step table
// when one reviewer per level replaced them, and the final reviewer left the
// merge gate when it became the checks alone (`RETIRED_GATE_VALIDATORS`,
// `step-tables.ts`). A CR started before that froze them in its own definition
// and reads them back from it. Not every CR shown is read with the definition
// it ran on, though: a draft is shown with today's tables, a seeded CR's steps
// before its boundary are today's (`rehydrateSlice`), and a definition frozen
// from today's tables can sit beside lens rounds recorded on another. Each of
// those would drop a lens round its records hold — the gate's cycle counts,
// the rail and the cycle picker all read the validators off the definition.
//
// So a retired validator comes back into its gate, at the levels it ran at and
// after that level's own validators (the order it always ran in), exactly when
// a record of the CR names it: a run of it, or a round that left it out by name
// (`skippedLenses` — "not needed — <why>" is part of the round's story too). A
// CR whose records never name one reads today's gate unchanged. Read-side only:
// the workflow runs what its frozen definition says, and nothing here is
// written back or hashed.

import type {
  GateCycleStepConfig,
  GateCycleValidatorsByLevel,
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../domain/workflow.js';
import { retiredGateValidators } from './step-tables.js';

export interface RecordNamingValidators {
  activityType: string;
  inputData: Record<string, unknown> | null;
}

const LEVELS = [1, 2, 3] as const;

// Every activity type the records name: the ones that ran, and the ones a
// round left out by name.
function namedBy(records: readonly RecordNamingValidators[]): Set<string> {
  const named = new Set<string>();
  for (const record of records) {
    named.add(record.activityType);
    const parameters = record.inputData?.['parameters'];
    if (parameters === null || typeof parameters !== 'object' || Array.isArray(parameters)) {
      continue;
    }
    for (const skipped of skippedByName(parameters as Record<string, unknown>)) {
      named.add(skipped);
    }
  }
  return named;
}

// The validators a past round left out by name: `stepParameters.skippedLenses`,
// `{ activityType, reason }` per lens the design gate skipped. No round writes it
// now; read defensively — it is plain JSON off a record.
function skippedByName(parameters: Readonly<Record<string, unknown>>): string[] {
  const told = parameters['skippedLenses'];
  if (!Array.isArray(told)) return [];
  return (told as unknown[]).flatMap((entry) => {
    if (entry === null || typeof entry !== 'object') return [];
    const { activityType } = entry as Record<string, unknown>;
    return typeof activityType === 'string' ? [activityType] : [];
  });
}

// `list` with `more` after it, each once; never shorter, never empty.
function appendTo(
  list: readonly [string, ...string[]],
  more: readonly string[],
): [string, ...string[]] {
  const [head, ...tail] = list;
  const out: [string, ...string[]] = [head, ...tail];
  for (const t of more) if (!out.includes(t)) out.push(t);
  return out;
}

function withRetired(cfg: GateCycleStepConfig, named: ReadonlySet<string>): GateCycleStepConfig {
  const ran = (level: 1 | 2 | 3): string[] =>
    retiredGateValidators(cfg, level).filter((t) => named.has(t));
  const flat = appendTo(
    cfg.validatorActivityTypes,
    LEVELS.flatMap((level) => ran(level)),
  );
  const byLevel = cfg.validatorsByLevel;
  if (byLevel === undefined) {
    return flat.length === cfg.validatorActivityTypes.length
      ? cfg
      : { ...cfg, validatorActivityTypes: flat };
  }
  const levels: GateCycleValidatorsByLevel = {
    1: appendTo(byLevel[1], ran(1)),
    2: appendTo(byLevel[2], ran(2)),
    3: appendTo(byLevel[3], ran(3)),
  };
  const grew =
    flat.length > cfg.validatorActivityTypes.length ||
    levels[1].length > byLevel[1].length ||
    levels[2].length > byLevel[2].length ||
    levels[3].length > byLevel[3].length;
  return grew ? { ...cfg, validatorActivityTypes: flat, validatorsByLevel: levels } : cfg;
}

// `definition` with every gate's retired validators that `records` name put
// back; the same object when there are none. `records` are the scope the
// definition's gates run in — the CR's own for the CR definition, the phases'
// for the phase definition.
export function withRetiredValidatorsRun(
  definition: WorkflowDefinitionRow,
  records: readonly RecordNamingValidators[],
): WorkflowDefinitionRow {
  const named = namedBy(records);
  const steps = definition.steps.map((step) => ({ step, read: withRetiredIn(step, named) }));
  if (steps.every(({ step, read }) => read === step)) return definition;
  return { ...definition, steps: steps.map(({ read }) => read) };
}

function withRetiredIn(step: WorkflowStepRow, named: ReadonlySet<string>): WorkflowStepRow {
  if (step.kind !== 'gate_cycle') return step;
  const config = withRetired(step.config, named);
  return config === step.config ? step : { ...step, config };
}
