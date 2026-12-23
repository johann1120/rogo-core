// How a prior activity's persisted output is surfaced to the activity that
// declared a `prior_output` directive (design-stage machinery §3.1).
//
// One implementation, used by BOTH gatherers (real + in-memory fake) so the
// fake cannot drift from what production hands an agent.

import { type CrViewPlanAmendment, flatLegacyView, readDoerDelivery } from '@rogo/api-schemas';

import type { PhaseOutput } from '../ports/PriorOutputReader.port.js';
import { getPriorOutputReader } from '../ports/PriorOutputReader.port.js';

// A structured activity's outputData carries persistence trivia (`shape`,
// `contractId`, `documents`) around the part a consumer actually reasons
// about. Surface the hoisted routing fields plus the validated `payload`, and
// drop the rest. Any other shape is surfaced verbatim — the consumer asked
// for that activity's output and gets exactly what was stored.
//
// A level record in the delivery layout (plan-review-on-the-shared-doer-reviewer-base 2.6) is
// surfaced in the flat legacy layout first (`flatLegacyView`, its contract's key order, read off
// its `contractId` before that is dropped): a prior output reads the same in either layout, so
// the prompt (`prior-output-prompt.ts`) stays byte for byte, and the code readers of prior outputs
// read it through the delivery reader like any legacy record.
const PERSISTENCE_KEYS = new Set(['shape', 'contractId', 'documents']);

export function unwrapPriorOutput(output: Record<string, unknown>): Record<string, unknown> {
  const flat = flatLegacyView(output);
  if (flat['shape'] !== 'structured') return flat;
  return Object.fromEntries(Object.entries(flat).filter(([key]) => !PERSISTENCE_KEYS.has(key)));
}

/**
 * How one prior output reads in the PROMPT of the activity that declared it
 * (pipeline-efficiency #11): the fields that activity works from, in the one
 * form it uses. It never decides whether the activity gets the record — the
 * gate context, the contract's prompt brief and every code reader still get
 * all of it. Only the `## Prior activity outputs` block shrinks.
 *
 * Declared per consumer on its activity definition (`priorOutputPrompt`),
 * because what a step needs from a record is a property of the step: a design
 * reviewer anchors to the rendered design and needs none of the architect's
 * payload, a planner needs the ids its gate checks `satisfies` against.
 */
export interface PriorOutputPromptView {
  // Fields of the submitted payload (`payload`, or `submitted` on the
  // interactive intake's shape) shown in the prompt. [] = none, 'all' = every
  // one (still minus the duplicates every prompt drops).
  payload: 'all' | readonly string[];
  // Fields Rogo hoisted beside the payload — a verdict, a routing fact, the
  // stamped `documentConformance` rows a reviewer attests. Same values.
  hoisted: 'all' | readonly string[];
}

// The error a missing REQUIRED prior output raises. Fail loud: the activity
// declared it depends on this, and running anyway produces a plausible
// document built on nothing.
export function missingPriorOutputError(
  activityType: string,
  requiredType: string,
  changeRequestId: string,
): Error {
  return new Error(
    `Activity "${activityType}" requires the prior output of "${requiredType}", ` +
      `but CR ${changeRequestId} has no successful ${requiredType} record.`,
  );
}

/**
 * A run's upstream read by id (plan-review-on-the-shared-doer-reviewer-base 3.2): the deliveries a
 * level activity is built on — its ancestors and, for a reviewer, its producer — each read from the
 * record CR state accepted, never by recency. Built once per run, its ownership checked, by
 * `review-protocol/upstream-reads.ts`; a directive and a prior-output map read it here.
 */
export interface UpstreamReads {
  // The activity types read by id: a directive on one of them reads its delivery below, and one
  // the run's upstream does not name is absent. Every level's doer on the patched path; on a legacy
  // input, the producers it names.
  readonly levelDoers: ReadonlySet<string>;
  // Each accepted delivery the run names, by the activity type its record is of.
  readonly deliveries: ReadonlyMap<string, UpstreamDelivery>;
  readonly stepSources?: ReadonlySet<string>;
  // An aggregating reviewer's (the final review, plan-review-on-the-shared-doer-reviewer-base 5.5,
  // `review-protocol/aggregate-review.ts`): the deliveries of the level it aggregates, each by its
  // exact id — never in `deliveries`. Absent: the run aggregates nothing.
  readonly aggregate?: UpstreamAggregate;
  // Accepted prior phase deliveries handed to a work-level run. Present, even empty, on the
  // completion-input path; absent on a definition recorded before that capability.
  readonly acceptedPhases?: UpstreamAggregate;
  // The validated transitive sources of the handed deliveries, by immutable record id. A phase
  // keeps the planner revision it was built on even when a later phase has a newer plan.
  readonly deliveriesById?: ReadonlyMap<string, UpstreamDelivery>;
  // The person-approved amendments of the accepted plan (_plans/plan-amend-step.md), oldest
  // first: `acceptedPlanOf` lays them over the planner delivery it reads. Absent: none.
  readonly planAmendments?: readonly CrViewPlanAmendment[];
}

/** One accepted delivery of a run's upstream: its record id and its output, as read. */
export interface UpstreamDelivery {
  readonly recordId: string;
  readonly output: Record<string, unknown>;
}

/** A source of the exact consumer, when one is given, otherwise the source handed to this run. */
export function referencedDeliveryOf(
  upstream: UpstreamReads,
  producer: { readonly level: string; readonly doer: string },
  consumer?: UpstreamDelivery,
): UpstreamDelivery | undefined {
  const handed = upstream.deliveries.get(producer.doer);
  if (consumer === undefined) return handed;
  const read = readDoerDelivery(consumer.output);
  if (read.read.problems.some((problem) => problem.part === 'upstream'))
    throw new Error(`consumer record ${consumer.recordId} has unreadable source references`);
  const ref = read.upstream.find((candidate) => candidate.level === producer.level);
  if (ref === undefined) {
    // A record before exact upstream references keeps the handed-source compatibility path.
    return upstream.deliveriesById === undefined && read.upstream.length === 0 ? handed : undefined;
  }
  const selected =
    upstream.deliveriesById?.get(ref.recordId) ??
    (handed?.recordId === ref.recordId ? handed : undefined);
  if (selected === undefined)
    throw new Error(
      `consumer record ${consumer.recordId} references missing ${producer.level} delivery ${ref.recordId}`,
    );
  return selected;
}

/**
 * The deliveries an aggregating reviewer judges (5.5): every phase's accepted delivery of the
 * level's doer, each by its exact id, and — from its second round — the change-request-scope fix.
 */
export interface UpstreamAggregate {
  // The level it aggregates, and that level's doer (the records' activity type).
  readonly level: string;
  readonly producer: string;
  // Each phase's delivery, one per phase, in the order the run was handed them.
  readonly phases: readonly (UpstreamDelivery & { readonly phaseId: string })[];
  // The change-request-scope delivery (no phase); null on the first round — none exists yet.
  readonly fix: UpstreamDelivery | null;
}

// Whether a directive is read by id: an unscoped one (not per phase, not the CR-level record) on a
// level's doer, in a run whose upstream is known. Every other directive reads by recency.
function byIdDirective(
  directive: {
    activity_type: string;
    per_phase?: boolean | undefined;
    cr_level?: boolean | undefined;
  },
  upstream: UpstreamReads | undefined,
): upstream is UpstreamReads {
  return (
    upstream !== undefined &&
    directive.per_phase !== true &&
    directive.cr_level !== true &&
    upstream.levelDoers.has(directive.activity_type)
  );
}

/**
 * The prior outputs a host already holds with every level doer's entry read by id: the accepted
 * delivery the run's upstream names, and none where it names none (a level that did not run, or
 * is not this run's upstream). Phase- and CR-scoped keys and every other activity's are kept.
 */
export function priorOutputsByUpstream(
  priorOutputs: Readonly<Record<string, Record<string, unknown>>>,
  upstream: UpstreamReads,
): Record<string, Record<string, unknown>> {
  const kept = Object.entries(priorOutputs).filter(([key]) => !upstream.levelDoers.has(key));
  const exact = [...upstream.deliveries].map(
    ([activityType, delivery]) => [activityType, unwrapPriorOutput(delivery.output)] as const,
  );
  return Object.fromEntries([...kept, ...exact]);
}

/** The side of a run's gate a role-relative `prior_output` directive reads (`of`, 5.2). */
export type PriorOutputRole = 'reviewed' | 'upstream';

/**
 * A run's gate as a role-relative directive reads it (plan-review-on-the-shared-doer-reviewer-base
 * 5.2): the producer whose delivery it judges, and the doers the gate's level builds on, root first
 * — off the run's frozen gate row (`review-protocol/roster.ts` `gateDoersOf`).
 */
export interface GateDoers {
  readonly reviewed: string;
  readonly upstream: readonly string[];
}

/** A declared `prior_output` directive: an activity type's, or a side of the run's gate's (`of`). */
export interface PriorOutputDirective {
  activity_type?: string | undefined;
  of?: PriorOutputRole | undefined;
  required: boolean;
  per_phase?: boolean | undefined;
  cr_level?: boolean | undefined;
  fields?: readonly string[] | undefined;
}

/** A directive naming its activity type, as `collectPriorOutput` reads one. */
export type NamedPriorOutputDirective = Omit<PriorOutputDirective, 'activity_type' | 'of'> & {
  activity_type: string;
};

/**
 * The named directives a declared one stands for: itself, when it names an activity type; for one
 * that names a side of the run's gate (`of`), one per activity type `gate` puts on that side, in its
 * order — none when the run is at no gate. Throws on a directive that names neither, or both.
 */
export function namedPriorOutputDirectives(
  directive: PriorOutputDirective,
  gate: GateDoers | null,
): NamedPriorOutputDirective[] {
  const { activity_type: activityType, of, ...rest } = directive;
  if ((activityType === undefined) === (of === undefined))
    throw new Error('A prior_output directive names an activity type or a side of its gate (`of`)');
  if (activityType !== undefined) return [{ ...rest, activity_type: activityType }];
  if (gate === null) return [];
  const types = of === 'reviewed' ? [gate.reviewed] : gate.upstream;
  return types.map((type) => ({ ...rest, activity_type: type }));
}

// Resolve one declared `prior_output` directive into the accumulating map.
// Both gatherers call THIS — the required/optional rule and the unwrapping
// live in one place, so the fake cannot answer differently from production.
// With the run's upstream (`upstream`), a level doer's directive reads the accepted delivery by id
// — absent when the upstream names none — and every other directive reads as before.
export async function collectPriorOutput(
  into: Record<string, Record<string, unknown>>,
  directive: {
    activity_type: string;
    required: boolean;
    per_phase?: boolean | undefined;
    cr_level?: boolean | undefined;
    fields?: readonly string[] | undefined;
  },
  declaringActivityType: string,
  changeRequestId: string,
  upstream?: UpstreamReads,
): Promise<void> {
  const aggregate =
    upstream?.aggregate?.producer === directive.activity_type ? upstream.aggregate : undefined;
  if (directive.per_phase === true) {
    await collectPerPhase(into, directive, declaringActivityType, changeRequestId, aggregate);
    return;
  }
  // An aggregate's change-request-scope directive reads the fix it was handed by id — none on its
  // first round (5.5) — never the newest CR-scope record.
  const read =
    aggregate !== undefined && directive.cr_level === true
      ? (aggregate.fix?.output ?? null)
      : await unscopedRead(directive, changeRequestId, upstream);
  // `fields` names keys of the flat layout (`unwrapPriorOutput`), whichever layout was stored.
  const output = read === null ? null : onlyFields(flatLegacyView(read), directive.fields);
  if (output === null) {
    if (directive.required) {
      throw missingPriorOutputError(
        declaringActivityType,
        directive.activity_type,
        changeRequestId,
      );
    }
    return;
  }
  const key =
    directive.cr_level === true ? crScopedKey(directive.activity_type) : directive.activity_type;
  Object.defineProperty(into, key, {
    value: unwrapPriorOutput(output),
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

// A directive's record outside an aggregate: the accepted delivery by id where it is a level doer's
// in a run whose upstream is known, else the newest.
async function unscopedRead(
  directive: {
    activity_type: string;
    per_phase?: boolean | undefined;
    cr_level?: boolean | undefined;
  },
  changeRequestId: string,
  upstream: UpstreamReads | undefined,
): Promise<Record<string, unknown> | null> {
  return byIdDirective(directive, upstream)
    ? (upstream.deliveries.get(directive.activity_type)?.output ?? null)
    : await recencyRead(directive, changeRequestId);
}

// The newest successful record of the directive's type, or of its CR-level run.
async function recencyRead(
  directive: { activity_type: string; cr_level?: boolean | undefined },
  changeRequestId: string,
): Promise<Record<string, unknown> | null> {
  const reader = getPriorOutputReader();
  return directive.cr_level === true
    ? await reader.latestCrLevelOutput(changeRequestId, directive.activity_type)
    : await reader.latestOutput(changeRequestId, directive.activity_type);
}

// The output with only `fields` kept; all of it when none are named. Null when none of them is
// there: nothing was recorded that the reader asked for.
function onlyFields(
  output: Record<string, unknown>,
  fields: readonly string[] | undefined,
): Record<string, unknown> | null {
  if (fields === undefined) return output;
  const kept = Object.fromEntries(Object.entries(output).filter(([key]) => fields.includes(key)));
  return Object.keys(kept).length === 0 ? null : kept;
}

// The key a CR-level record of a type is collected under: `developer@cr`.
export function crScopedKey(activityType: string): string {
  return `${activityType}${CR_KEY_SUFFIX}`;
}

const CR_KEY_SUFFIX = '@cr';

// Every phase's latest record of the type, each under `<type>@phase-<n>`: one producer per
// phase, so a reviewer of the whole CR attests each phase's work unambiguously
// (design-review-convergence 7.6). A required directive needs at least one.
async function collectPerPhase(
  into: Record<string, Record<string, unknown>>,
  directive: { activity_type: string; required: boolean },
  declaringActivityType: string,
  changeRequestId: string,
  aggregate: UpstreamAggregate | undefined,
): Promise<void> {
  const latest = await getPriorOutputReader().latestOutputsPerPhase(
    changeRequestId,
    directive.activity_type,
  );
  const phases = aggregate === undefined ? latest : exactPhaseOutputs(aggregate, latest);
  if (phases.length === 0 && directive.required) {
    throw missingPriorOutputError(declaringActivityType, directive.activity_type, changeRequestId);
  }
  for (const phase of phases) {
    into[phaseScopedKey(directive.activity_type, phase.phaseNumber)] = unwrapPriorOutput(
      phase.output,
    );
  }
}

// An aggregate's phase deliveries (5.5), each the record it was handed by its exact id — never the
// phase's newest — keyed by the number its phase has (`latestOutputsPerPhase`, the current
// generation's phases), in phase order. A handed delivery of a phase the change request no longer
// has (superseded by a redo) is refused, naming it: the reviewer would attest a list nobody delivers.
export function exactPhaseOutputs(
  aggregate: UpstreamAggregate,
  metadata: readonly Pick<PhaseOutput, 'phaseId' | 'phaseNumber'>[],
): PhaseOutput[] {
  const numbers = new Map(metadata.map((phase) => [phase.phaseId, phase.phaseNumber]));
  return aggregate.phases
    .map((delivery) => {
      const phaseNumber = numbers.get(delivery.phaseId);
      if (phaseNumber === undefined)
        throw new Error(
          `upstream ${aggregate.level} delivery record ${delivery.recordId} is of phase ` +
            `${delivery.phaseId}, which is no current phase of the change request`,
        );
      return {
        phaseId: delivery.phaseId,
        phaseNumber,
        recordId: delivery.recordId,
        output: delivery.output,
      };
    })
    .toSorted((a, b) => a.phaseNumber - b.phaseNumber);
}

// The key a phase's record of a type is collected under: `developer@phase-2`.
export function phaseScopedKey(activityType: string, phaseNumber: number): string {
  return `${activityType}${PHASE_KEY_SEPARATOR}${String(phaseNumber)}`;
}

// The activity type a prior-output key names: the key itself, or the type of a phase-scoped one.
export function priorOutputTypeOf(key: string): string {
  if (key.endsWith(CR_KEY_SUFFIX)) return key.slice(0, -CR_KEY_SUFFIX.length);
  const at = key.indexOf(PHASE_KEY_SEPARATOR);
  return at === -1 ? key : key.slice(0, at);
}

const PHASE_KEY_SEPARATOR = '@phase-';
