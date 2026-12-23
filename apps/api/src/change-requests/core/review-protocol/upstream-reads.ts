// A level activity's upstream, read by id (plan-review-on-the-shared-doer-reviewer-base 3.2, 3.3):
// the one place that turns what a run was told — its `upstream` and `reviewed` ids, or a legacy
// `reviewedDeliveries` input — into the deliveries it reads (`UpstreamReads`), its ownership
// checked. The headless gatherer, the engine, the hosted session and the committed-file finalizer
// all read through it, so no preparation of a run reads its upstream by recency or reads it
// differently from another.
//
// The patched path (the run was told `upstream` / `reviewed`): each id through
// `upstreamDeliveryOf`, and a level the upstream does not name is absent. The legacy path (an
// unpatched workflow's `reviewedDeliveries`): the one converter, `legacyUpstreamOf`, and only the
// producers it names read by id. Neither: no reads — every directive reads by recency, as before.
//
// Which activities are a level's doer is read off the registered contracts (a doer-side review
// protocol), never named here.

import type { CrViewPlanAmendment, StepSourceRef, UpstreamRef } from '@rogo/api-schemas';
import { readDoerDelivery } from '../doer-reviewer/delivery.js';
import type { ActivityRecordRow } from '../domain/activity-record.js';
import type { CompletionExecutionFacts } from '../domain/completion-input.js';
import type { DefinitionSnapshot } from '../domain/definition-snapshot.js';
import type { CorrectionDelivery } from '../domain/design-correction.js';
import { frozenLevelsOf } from '../domain/frozen-levels.js';
import type { UpstreamAggregate, UpstreamDelivery, UpstreamReads } from '../domain/prior-output.js';
import { listStructuredContracts } from '../structured-contract/registry.js';
import { aggregatedLevelOf, aggregateUpstreamOf } from './aggregate-review.js';
import {
  legacyUpstreamOf,
  stepSourceDeliveryOf,
  UpstreamRefusedError,
  upstreamDeliveryOf,
} from './exact-design-delivery.js';

/** What a run was told of its upstream, as its execute input or its persisted record holds it. */
export interface RunUpstreamInput extends CompletionExecutionFacts {
  readonly upstream?: readonly UpstreamRef[] | undefined;
  readonly reviewed?: UpstreamRef | undefined;
  readonly reviewedDeliveries?: readonly CorrectionDelivery[] | undefined;
  readonly stepSources?: readonly StepSourceRef[] | undefined;
}

/** The records the reads are checked against: the change request's current run, its definition. */
export interface RunUpstreamRecords {
  readonly changeRequestId: string;
  readonly records: readonly ActivityRecordRow[];
  readonly definition: DefinitionSnapshot | null;
  // The run's activity type: an aggregating reviewer's refs at the level its contract aggregates
  // are its aggregate (5.5, `aggregate-review.ts`), never `deliveries`. Absent: none aggregates.
  readonly activityType?: string;
  // The change request's plan amendments (`planAmendmentsOf`), carried on the reads. Absent: none.
  readonly planAmendments?: readonly CrViewPlanAmendment[];
}

/** A run's upstream as read, and the ancestors its delivery records. */
export interface RunUpstream {
  readonly reads: UpstreamReads;
  // The ancestors, by id, as the delivery records them (a doer's `upstream`, a reviewer's
  // `reviewed.upstream`): as told on the patched path; on the legacy path, every converted
  // reference whose record states its level.
  readonly recorded: readonly UpstreamRef[];
}

/** Whether a run was told anything of its upstream by id. */
export function toldUpstream(input: RunUpstreamInput): boolean {
  return (
    input.upstream !== undefined ||
    input.reviewed !== undefined ||
    input.phaseDeliveries !== undefined ||
    input.aggregateLevel !== undefined ||
    input.reviewedDeliveries !== undefined ||
    input.stepSources !== undefined
  );
}

/** The activity types that are a level's doer: those a registered doer-side contract serves. */
export function levelDoerTypes(): ReadonlySet<string> {
  return new Set(
    listStructuredContracts()
      .filter((contract) => contract.reviewProtocol?.side === 'doer')
      .flatMap((contract) => [contract.activityType, ...(contract.alsoServes ?? [])]),
  );
}

/**
 * A run's upstream read by id; undefined when it was told none (it reads by recency). Throws
 * `UpstreamRefusedError` (a `DesignCorrectionRefusedError`) naming the record when an id does not
 * name an accepted delivery of this change request's current run, or names two of one producer; a
 * legacy reference refuses as `exactDesignDelivery` does.
 */
export function runUpstreamOf(
  input: RunUpstreamInput,
  records: RunUpstreamRecords,
): RunUpstream | undefined {
  if (hasExactInput(input)) return currentUpstreamOf(input, records);
  if (input.reviewedDeliveries === undefined) return undefined;
  const legacy = legacyUpstreamOf(input.reviewedDeliveries, records);
  // A legacy input names the producers it captured and nothing of the rest, so only those are
  // read by id — every other directive reads as it did before (today's rule for old inputs).
  return {
    reads: {
      levelDoers: new Set(legacy.map((entry) => entry.activityType)),
      deliveries: new Map(legacy.map((entry) => [entry.activityType, entry.delivery])),
      ...amendmentsOf(records),
    },
    recorded: legacy.flatMap((entry) =>
      entry.level === null ? [] : [{ level: entry.level, recordId: entry.delivery.recordId }],
    ),
  };
}

// The plan amendments the reads carry: only when there are any, so reads without them are as before.
function amendmentsOf(records: RunUpstreamRecords): Pick<UpstreamReads, 'planAmendments'> {
  return records.planAmendments === undefined || records.planAmendments.length === 0
    ? {}
    : { planAmendments: records.planAmendments };
}

function hasExactInput(input: RunUpstreamInput): boolean {
  return (
    input.upstream !== undefined ||
    input.reviewed !== undefined ||
    input.phaseDeliveries !== undefined ||
    input.aggregateLevel !== undefined ||
    input.stepSources !== undefined
  );
}

function currentUpstreamOf(input: RunUpstreamInput, records: RunUpstreamRecords): RunUpstream {
  const told = [
    ...(input.upstream ?? []),
    ...(input.reviewed === undefined ? [] : [input.reviewed]),
  ];
  // An aggregating reviewer's refs at its level (the final review's every phase delivery and fix,
  // 5.5): read by id into its aggregate, each phase once — never one delivery per type.
  const aggregated = input.aggregateLevel ?? aggregatedLevelOf(records.activityType);
  const aggregate = selectedAggregate(input, aggregated, told, records);
  const acceptedPhases =
    input.phaseDeliveries === undefined
      ? undefined
      : acceptedPhasesOf(input.phaseDeliveries, records);
  const deliveriesById =
    input.completionInput === undefined &&
    input.phaseDeliveries === undefined &&
    input.aggregateLevel === undefined
      ? undefined
      : referencedDeliveriesOf([...told, ...(input.phaseDeliveries?.references ?? [])], records);
  const refs = aggregate === null ? told : told.filter((ref) => ref.level !== aggregated);
  const deliveries = new Map<string, UpstreamDelivery>();
  for (const ref of refs) {
    const record = upstreamDeliveryOf(ref, records.records, records.changeRequestId);
    if (deliveries.has(record.activityType))
      throw new UpstreamRefusedError(
        `upstream names two ${record.activityType} deliveries (record ${ref.recordId})`,
      );
    deliveries.set(record.activityType, {
      recordId: record.id,
      output: record.outputData ?? {},
    });
  }
  const stepSources = readStepSources(input.stepSources ?? [], deliveries, records);
  return {
    reads: {
      levelDoers: new Set([...levelDoerTypes(), ...stepSources]),
      deliveries,
      ...(input.stepSources !== undefined && { stepSources }),
      ...(aggregate !== null && { aggregate }),
      ...(acceptedPhases !== undefined && { acceptedPhases }),
      ...(deliveriesById !== undefined && { deliveriesById }),
      ...amendmentsOf(records),
    },
    recorded: [...(input.upstream ?? [])],
  };
}

function readStepSources(
  sources: readonly StepSourceRef[],
  deliveries: Map<string, UpstreamDelivery>,
  records: RunUpstreamRecords,
): Set<string> {
  const named = new Set<string>();
  for (const source of sources) {
    if (named.has(source.activityType) || deliveries.has(source.activityType))
      throw new UpstreamRefusedError(`upstream names two ${source.activityType} deliveries`);
    named.add(source.activityType);
    const { recordId } = source;
    if (recordId === null && source.skipped === true) continue;
    if (recordId === null)
      throw new UpstreamRefusedError(`${source.activityType} step source has no accepted delivery`);
    const record = stepSourceDeliveryOf(
      { ...source, recordId },
      records.records,
      records.changeRequestId,
    );
    deliveries.set(source.activityType, { recordId: record.id, output: record.outputData ?? {} });
  }
  return named;
}

function selectedAggregate(
  input: RunUpstreamInput,
  level: string | undefined,
  told: readonly UpstreamRef[],
  records: RunUpstreamRecords,
): UpstreamAggregate | null {
  if (level === undefined) return null;
  if (input.aggregateLevel === undefined)
    return aggregateUpstreamOf(level, told, records.records, records.changeRequestId);
  return phaseAggregateOf(level, told, records);
}

function referencedDeliveriesOf(
  roots: readonly UpstreamRef[],
  records: RunUpstreamRecords,
): ReadonlyMap<string, UpstreamDelivery> {
  const deliveries = new Map<string, UpstreamDelivery>();
  const pending = [...roots];
  // Array iteration includes appended ancestors; the seen map bounds traversal by record id.
  for (const ref of pending) {
    const record = upstreamDeliveryOf(ref, records.records, records.changeRequestId);
    if (deliveries.has(record.id)) continue;
    const output = record.outputData ?? {};
    const delivery = readDoerDelivery(output);
    if (delivery.read.problems.some((problem) => problem.part === 'upstream'))
      throw new UpstreamRefusedError(`saved upstream of record ${record.id} is malformed`);
    deliveries.set(record.id, { recordId: record.id, output });
    pending.push(...delivery.upstream);
  }
  return deliveries;
}

function phaseAggregateOf(
  level: string,
  refs: readonly UpstreamRef[],
  input: RunUpstreamRecords,
): UpstreamAggregate {
  const definition = input.definition;
  const declared =
    definition === null
      ? undefined
      : frozenLevelsOf({ cr: definition.cr.steps, phase: definition.phase.steps })?.get(level);
  if (declared?.scope !== 'phase')
    throw new UpstreamRefusedError(`completion input ${level} has no frozen phase-level owner`);
  const aggregate = aggregateUpstreamOf(level, refs, input.records, input.changeRequestId);
  if (aggregate !== null && aggregate.producer !== declared.producer)
    throw new UpstreamRefusedError(`completion input ${level} contradicts its frozen producer`);
  return aggregate ?? { level, producer: declared.producer, phases: [], fix: null };
}

function acceptedPhasesOf(
  input: NonNullable<RunUpstreamInput['phaseDeliveries']>,
  records: RunUpstreamRecords,
): UpstreamAggregate {
  if (input.references.some((ref) => ref.level !== input.level))
    throw new UpstreamRefusedError('accepted phase references name a different level');
  const aggregate = phaseAggregateOf(input.level, input.references, records);
  if (aggregate.fix !== null)
    throw new UpstreamRefusedError('accepted phase references name a change-request-scope fix');
  return aggregate;
}
