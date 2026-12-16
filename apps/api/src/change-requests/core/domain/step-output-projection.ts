// What of a step's output the CR workflow keeps (_plans/raise-temporal-limits.md, Phase 4), and
// the workflow's one reader of the routing facts in it
// (_plans/design-review-rework/plan-review-on-the-shared-doer-reviewer-base.md, 2.4).
//
// The workflow reloads earlier steps' outputs on every run (`StateRuntime.hydrate`), and one
// activity result carrying all of them grew with the CR's history until it crossed Temporal's
// blob limit (CR-12, "Complete result exceeds size limit."). The workflow reads only these
// fields of an earlier step's output — the assurance it hoists (`resolveAssurance`,
// `hoistOutput`), the one-way door (`oneWayDoorSeen`), a triage `depth` (`stepDepthOf`, the
// legacy `depth_overrides` source of `resolveEffectiveGateConfig`) and the planner's phase count
// (`retainResult`) — so only these cross into it. A consumer that needs a whole output loads it
// inside its own activity by record id (`synthesizePhasesFn`). The planner's `phases` themselves
// and `prUrl` stay out: the projection is the size guard (`projectEvidence`, `loadStepOutputsFn`).
//
// A level record holds these facts in its `forWorkflow` part; a record written before that part
// existed — and every recorded history — holds them at the top level. Each field reads
// `forWorkflow.<field>` first and falls back to the top-level key, and the answer is flat, so an
// old record projects exactly as it always did. `plannerPhaseCount` falls back further, to the
// length of a `phases` array (what `retainResult` read before the count existed). The hosted path
// carries `forWorkflow` nested in the signal's routing (`hoistedRouting`, `mapVerdict`); a history
// whose routing is flat reads through the same fallback. Projecting a projection changes nothing.
//
// Pure: imported by the workflow bundle and by the activity that loads outputs.

export const STEP_OUTPUT_FIELDS = [
  'assuranceLevel',
  'assuranceLevelPinned',
  'oneWayDoor',
  'depth',
  'plannerPhaseCount',
] as const;

type StepOutputField = (typeof STEP_OUTPUT_FIELDS)[number];

export type StepOutputProjection = Partial<
  Record<Exclude<StepOutputField, 'plannerPhaseCount'>, unknown>
> & { plannerPhaseCount?: number };

// The record's part that holds the routing facts.
const FOR_WORKFLOW_KEY = 'forWorkflow';

// The fields read as they are, whatever their value (a reader judges it): every field but the count.
const PASSED_FIELDS: ReadonlySet<string> = new Set(
  STEP_OUTPUT_FIELDS.filter((field) => field !== 'plannerPhaseCount'),
);

function partOf(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

// A field is there when its key is: `false` and `null` are answers, as they always were.
function fieldOf(
  part: Readonly<Record<string, unknown>> | null,
  field: string,
): { value: unknown } | null {
  return part !== null && Object.keys(part).includes(field)
    ? { value: Reflect.get(part, field) }
    : null;
}

// `CrProgressState`'s `plannerPhaseCount` is a count: anything else is no count.
function countOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function phaseCountOf(part: Readonly<Record<string, unknown>> | null): number | undefined {
  const phases = fieldOf(part, 'phases')?.value;
  return Array.isArray(phases) ? phases.length : undefined;
}

// The count, from the first source that states one: the part, the top level, then a legacy
// `phases` array's length (the top level's, as `retainResult` read it, then the part's).
function plannerPhaseCountOf(
  output: Readonly<Record<string, unknown>>,
  forWorkflow: Readonly<Record<string, unknown>> | null,
): number | undefined {
  return (
    countOf(fieldOf(forWorkflow, 'plannerPhaseCount')?.value) ??
    countOf(fieldOf(output, 'plannerPhaseCount')?.value) ??
    phaseCountOf(output) ??
    phaseCountOf(forWorkflow)
  );
}

export function projectStepOutput(
  output: Readonly<Record<string, unknown>> | null | undefined,
): StepOutputProjection | null {
  if (output === null || output === undefined) return null;
  const forWorkflow = partOf(fieldOf(output, FOR_WORKFLOW_KEY)?.value);
  // The part's fields first, then the top level's the part does not hold — each in the order its
  // record holds them, so a flat record projects key for key as it always did.
  const fields = [
    ...Object.entries(forWorkflow ?? {}),
    ...Object.entries(output).filter(([field]) => fieldOf(forWorkflow, field) === null),
  ].filter(([field]) => PASSED_FIELDS.has(field));
  const count = plannerPhaseCountOf(output, forWorkflow);
  return {
    ...(Object.fromEntries(fields) as StepOutputProjection),
    ...(count !== undefined && { plannerPhaseCount: count }),
  };
}

// A gate's revise outputs as the workflow keeps them: the latest whole, every earlier one projected.
// The workflow reads only the projected fields of each (`resolveGateAssurance`, `oneWayDoorSeen`,
// `hoistOutput`), but the API's projected designs read the accepted revision — the latest —
// whole from the gate's saved `failed_list` (`projected-designs.ts`), which the workflow rewrites
// on every gate write. Earlier rounds no longer ride along with every write and every reload.
export function projectReviseOutputs(
  outputs: readonly (Record<string, unknown> | null)[],
): (Record<string, unknown> | null)[] {
  return outputs.map((output, index) =>
    index === outputs.length - 1 ? output : projectStepOutput(output),
  );
}

// The workflow's view of saved evidence (_plans/raise-temporal-limits.md, 4.2). A `record_bundle`
// that holds a step's result (a step with a person's result or more than 16 records,
// `StateRuntime.retainResult`) carries that result's output projected; a `failed_list` carries its
// revise outputs as `projectReviseOutputs` keeps them; every other field, and every other payload,
// as saved. The stored step result stays whole: `synthesizePhasesFn` and the API's projected
// designs read it from the store, never through the workflow.
export function projectEvidence(payload: Record<string, unknown>): Record<string, unknown> {
  const result = payload['result'];
  if (typeof result === 'object' && result !== null && 'outputData' in result) {
    const output = result.outputData;
    return {
      ...payload,
      result: {
        ...result,
        outputData:
          typeof output === 'object' && output !== null && !Array.isArray(output)
            ? projectStepOutput(output as Record<string, unknown>)
            : null,
      },
    };
  }
  const memory = payload['memory'];
  if (typeof memory === 'object' && memory !== null && 'reviseOutputs' in memory) {
    const outputs = memory.reviseOutputs;
    if (!Array.isArray(outputs)) return payload;
    return {
      ...payload,
      memory: {
        ...memory,
        reviseOutputs: projectReviseOutputs(outputs as (Record<string, unknown> | null)[]),
      },
    };
  }
  return payload;
}

// One step's output, asked by where its accepted attempt sits (one-cr-store 8.4): the step key
// (its phase instance, `phase:<id>/…`), the run its progress is for and its accepted-attempt
// reference — read only if the store placed that attempt there (`loadStepOutputsFn`).
export interface StepOutputQuery {
  key: string;
  run: number;
  acceptedRecordId: string;
  // The rounds the accepted attempt may sit in, as the run's progress names them: the step's own
  // round path at its latest round, and — for a gate's producer — the gate's at its latest round
  // (an in-gate revise's parent round is the gate's). Empty for a progress from before run history:
  // the round is then not checked.
  places?: { stepKey: string; round: number }[];
}
