// What a level activity is handed of its upstream, by id (plan-review-on-the-shared-doer-reviewer-base
// 3.1): the accepted delivery of every ancestor level that ran on this change request — the frozen
// gate rows' `levelParent` chain, `levelParentWhenSkipped` where a parent's row was skipped at the
// triage's depth — root first, and for a reviewer the delivery under review (`reviewed`, its
// producer's current delivery). Read from CR state alone: a step's `deliveryRecordRef` (set by its
// opening, moved to the last revise by the gate, `state-gate.ts` `hoistGate`; dropped by a redo and
// by a design correction's reopen).
//
//   a doer (opening, revise, any panel seat)  its level's ancestors
//   a level's reviewer                        its producer level's ancestors, plus `reviewed`
//   the developer (a phase's, the final fix)  the CR's architect, detailed design and planner
//   code review                               the same, plus the phase developer's delivery
//   the final review (an aggregate, 5.5)      the developer's ancestors, then every phase's
//                                             accepted developer delivery in phase order and,
//                                             from its second round, the CR-scope fix — all at
//                                             the developer's level; no `reviewed`
//
// The final review is told apart by its row, never its name: a reviewer at a change-request-scope
// gate that is no level's own gate (no `levelId`) whose producer is the doer of a level that runs
// per phase — it judges that level's deliveries as one (`core/review-protocol/aggregate-review.ts`).
//
// PURE: no command, no state change (a `runtime.change` would add a checkpoint command), no zod, no
// level declaration — the frozen rows only (`core/domain/frozen-levels.ts`). Undefined when the
// call is no level's, or the definition was frozen before its rows carried their level: the caller
// then keeps the legacy sequence (`v9-workflow.ts` `prepareExecutionInput`).

import type {
  CompletionDeclaration,
  CrProgressState,
  StepSourceRef,
  UpstreamRef,
} from '@rogo/api-schemas';
import type {
  CompletionInput,
  PhaseDeliveryReferences,
} from '../../../core/domain/completion-input.js';
import {
  type FrozenDefinitions,
  type FrozenLevel,
  frozenLevelOfDoer,
  frozenLevelsOf,
} from '../../../core/domain/frozen-levels.js';
import { validatorRoleOf } from '../../../core/domain/gate-validator-role.js';

// The marker of upstream by id (3.1, 3.3). A history that takes it hands every level activity its
// upstream ids instead of the plan review's captured bundle, and reads a design correction's
// evidence off the round's reviewer records (`designCorrectionEvidenceFn`). Asked only where
// `upstreamOf` is defined, and — in `state-design-correction.ts` — only where no bundle holds the
// cycle, so a history recorded before it never meets it. Asked with `wf.patched`, never `v9Patch`
// (which answers true and records nothing).
export const DOER_REVIEWER_UPSTREAM_PATCH = 'doer-reviewer-upstream';
export const COMPLETION_INPUTS_PATCH = 'completion-system-upstream';

export interface HandedUpstream {
  upstream: UpstreamRef[];
  reviewed?: UpstreamRef;
}

export interface HandedCompletionInput extends HandedUpstream {
  completionInput?: CompletionInput;
  completionPolicy?: CompletionDeclaration;
  aggregateLevel?: string;
  phaseDeliveries?: PhaseDeliveryReferences;
}

export interface UpstreamQuery {
  // `phases` is read by the final review's aggregate alone (absent: none).
  readonly state: Pick<CrProgressState, 'steps' | 'position'> &
    Partial<Pick<CrProgressState, 'phases'>>;
  readonly definitions: FrozenDefinitions;
  // The step the call runs at (`runtime.key`).
  readonly stepKey: string;
  readonly activityType: string;
  // A gate's last accepted revise (the run's gate records, 8.4: never in the progress); read by
  // the final review's aggregate alone (absent: none).
  readonly lastRevise?: (gateKey: string) => string | undefined;
}

export function upstreamOf(query: UpstreamQuery): HandedUpstream | undefined {
  const levels = frozenLevelsOf(query.definitions);
  if (levels === null) return undefined;
  const phaseId = query.state.position.phaseId;
  const rows = phaseId === null ? query.definitions.cr : query.definitions.phase;
  const row = rows.find((candidate) => keyOf(candidate.id, phaseId) === query.stepKey);
  if (row === undefined || row.kind === 'child_workflow') return undefined;
  const walk = { state: query.state, levels, phaseId };
  if (row.kind === 'gate_cycle' && row.config.producerActivityType !== query.activityType) {
    if (row.config.levelId === undefined) return aggregateOf(walk, row, query);
    const level = levels.get(row.config.levelId);
    if (level === undefined || validatorRoleOf(row.config, query.activityType) !== 'reviewer')
      return undefined;
    const delivered = deliveryOf(walk, level, false);
    return {
      upstream: ancestorsOf(walk, level),
      ...(delivered !== undefined && { reviewed: { level: level.id, recordId: delivered } }),
    };
  }
  if (row.kind === 'activity' && row.config.upstreamThroughLevel !== undefined)
    return throughLevelOf(walk, levels.get(row.config.upstreamThroughLevel));
  const level =
    row.kind === 'gate_cycle' && row.config.levelId !== undefined
      ? levels.get(row.config.levelId)
      : frozenLevelOfDoer(levels, query.activityType);
  return level === undefined ? undefined : { upstream: ancestorsOf(walk, level) };
}

function throughLevelOf(walk: Walk, level: FrozenLevel | undefined): HandedUpstream | undefined {
  if (level === undefined) return undefined;
  const delivered = deliveryOf(walk, level, true);
  return {
    upstream: [
      ...ancestorsOf(walk, level),
      ...(delivered === undefined ? [] : [{ level: level.id, recordId: delivered }]),
    ],
  };
}

export function stepSourcesOf(query: UpstreamQuery): StepSourceRef[] | undefined {
  const phaseId = query.state.position.phaseId;
  const rows = phaseId === null ? query.definitions.cr : query.definitions.phase;
  const row = rows.find((candidate) => keyOf(candidate.id, phaseId) === query.stepKey);
  if (row === undefined || row.kind === 'child_workflow') return undefined;
  const named = row.config.stepSources;
  if (named === undefined || named.length === 0) return undefined;
  return named.map((activityType) => stepSourceOf(query, activityType));
}

function stepSourceOf(query: UpstreamQuery, activityType: string): StepSourceRef {
  const source = query.definitions.cr.find(
    (candidate) => candidate.kind === 'activity' && candidate.activityType === activityType,
  );
  const step =
    source === undefined
      ? undefined
      : (Object.getOwnPropertyDescriptor(query.state.steps, keyOf(source.id, null))?.value as
          | CrProgressState['steps'][string]
          | undefined);
  if (step?.status === 'skipped') return { activityType, recordId: null, skipped: true };
  const ref = step?.status === 'success' ? step.deliveryRecordRef : undefined;
  return { activityType, recordId: ref?.kind === 'activity_record' ? ref.id : null };
}

/** Current capability path; the original upstreamOf remains the named old-history boundary. */
export function completionUpstreamOf(query: UpstreamQuery): HandedCompletionInput | undefined {
  const levels = frozenLevelsOf(query.definitions);
  if (levels === null) return undefined;
  const phaseId = query.state.position.phaseId;
  const rows = phaseId === null ? query.definitions.cr : query.definitions.phase;
  const row = rows.find((candidate) => keyOf(candidate.id, phaseId) === query.stepKey);
  if (row === undefined || row.kind === 'child_workflow') return undefined;
  const capability = row.config.completionInput;
  const policy = row.config.completionPolicy;
  if (capability === undefined && policy === undefined) return undefined;
  const walk = { state: query.state, levels, phaseId };
  const base = completionBaseOf(query, walk, row);
  if (base === undefined) return undefined;
  const level = capability === undefined ? undefined : levels.get(capability.level);
  const phaseDeliveries = level?.scope === 'phase' ? acceptedPhaseRefs(walk, level) : undefined;
  return {
    ...base,
    ...(capability !== undefined && { completionInput: capability }),
    ...(policy !== undefined && { completionPolicy: policy }),
    ...(phaseDeliveries !== undefined && { phaseDeliveries }),
  };
}

function completionBaseOf(
  query: UpstreamQuery,
  walk: Walk,
  row: Exclude<FrozenDefinitions['cr'][number], { kind: 'child_workflow' }>,
): HandedCompletionInput | undefined {
  const capability = row.config.completionInput;
  const level = capability === undefined ? undefined : walk.levels.get(capability.level);
  if (capability !== undefined && level === undefined)
    throw new Error(`completion input names undeclared level ${capability.level}`);
  const system =
    capability !== undefined &&
    ((row.kind === 'activity' && query.activityType !== level?.producer) ||
      capability.consumers?.includes(query.activityType) === true);
  if (!system) return upstreamOf(query);
  if (level === undefined) return undefined;
  if (capability.aggregate) {
    if (walk.phaseId !== null || level.scope !== 'phase')
      throw new Error('aggregate completion input requires a CR-scoped consumer of a phase level');
    const phases = acceptedPhaseRefs(walk, level);
    const fix = query.lastRevise?.(query.stepKey);
    return {
      upstream: [
        ...ancestorsOf(walk, level),
        ...phases.references,
        ...(fix === undefined ? [] : [{ level: level.id, recordId: fix }]),
      ],
      aggregateLevel: level.id,
    };
  }
  const delivered = deliveryOf(walk, level, row.kind === 'activity');
  return {
    upstream: ancestorsOf(walk, level),
    ...(delivered !== undefined && { reviewed: { level: level.id, recordId: delivered } }),
  };
}

function acceptedPhaseRefs(walk: Walk, level: FrozenLevel): PhaseDeliveryReferences {
  const phases = [...(walk.state.phases ?? [])].toSorted((a, b) => a.number - b.number);
  return {
    level: level.id,
    references: phases.flatMap((phase) => {
      const recordId = deliveryOf({ ...walk, phaseId: phase.id }, level, true);
      return recordId === undefined ? [] : [{ level: level.id, recordId }];
    }),
  };
}

interface Walk {
  readonly state: UpstreamQuery['state'];
  readonly levels: ReadonlyMap<string, FrozenLevel>;
  readonly phaseId: string | null;
}

type GateRow = Extract<FrozenDefinitions['cr'][number], { kind: 'gate_cycle' }>;

// The final review's upstream (5.5): at a change-request-scope gate that is no level's own, whose
// producer is the doer of a level run per phase, a reviewer is handed that level's ancestors, then
// each phase's accepted delivery by its exact id, in phase order, and — once the gate has sent one
// back — the producer's change-request-scope fix (the gate's last revise). Undefined for any other
// gate without a level.
function aggregateOf(walk: Walk, row: GateRow, query: UpstreamQuery): HandedUpstream | undefined {
  if (walk.phaseId !== null) return undefined;
  const level = frozenLevelOfDoer(walk.levels, row.config.producerActivityType);
  if (level?.scope !== 'phase' || validatorRoleOf(row.config, query.activityType) !== 'reviewer')
    return undefined;
  const phases = [...(walk.state.phases ?? [])].toSorted((a, b) => a.number - b.number);
  const delivered = phases.flatMap((phase) => {
    const recordId = deliveryOf({ ...walk, phaseId: phase.id }, level, true);
    return recordId === undefined ? [] : [{ level: level.id, recordId }];
  });
  const fix = query.lastRevise?.(query.stepKey);
  return {
    upstream: [
      ...ancestorsOf(walk, level),
      ...delivered,
      ...(fix === undefined ? [] : [{ level: level.id, recordId: fix }]),
    ],
  };
}

// The ancestor levels that ran, root first, each with its accepted delivery. A parent that did not
// run — its row skipped at the triage's depth, or absent from this definition — gives way to the
// level's `parentWhenSkipped` (as `doer-reviewer/registry.ts` `effectiveParentOf`). An ancestor
// with no accepted delivery is not handed.
function ancestorsOf(walk: Walk, level: FrozenLevel): UpstreamRef[] {
  const out: UpstreamRef[] = [];
  const seen = new Set([level.id]);
  let current = level;
  while (current.parent !== null) {
    const parent = walk.levels.get(current.parent);
    const nextId =
      parent !== undefined && ran(walk, parent)
        ? current.parent
        : (current.parentWhenSkipped ?? current.parent);
    const next = walk.levels.get(nextId);
    if (next === undefined || seen.has(nextId)) break;
    seen.add(nextId);
    const recordId = deliveryOf(walk, next, true);
    if (recordId !== undefined) out.unshift({ level: nextId, recordId });
    current = next;
  }
  return out;
}

// Whether the level's opening ran: not skipped by a row that names a skip at the triage's depth
// (the rule of the plan gate's capture, `state-design-correction.ts` `acceptedOpening`).
function ran(walk: Walk, level: FrozenLevel): boolean {
  const opening = level.opening;
  if (opening === undefined) return false;
  const step = stepOf(walk, level);
  return !(step?.status === 'skipped' && opening.config.skipAtDepth !== undefined);
}

// The level's current delivery: its opening step's `deliveryRecordRef`; an ancestor's only once
// its opening is accepted.
function deliveryOf(walk: Walk, level: FrozenLevel, accepted: boolean): string | undefined {
  const step = stepOf(walk, level);
  if (step === undefined || (accepted && step.status !== 'success')) return undefined;
  const ref = step.deliveryRecordRef;
  return ref?.kind === 'activity_record' ? ref.id : undefined;
}

function stepOf(walk: Walk, level: FrozenLevel): CrProgressState['steps'][string] | undefined {
  if (level.opening === undefined) return undefined;
  if (level.scope === 'phase' && walk.phaseId === null) return undefined;
  const key = keyOf(level.opening.id, level.scope === 'cr' ? null : walk.phaseId);
  return Object.getOwnPropertyDescriptor(walk.state.steps, key)?.value as
    | CrProgressState['steps'][string]
    | undefined;
}

// `state-runtime.ts` `crStepKey`, spelled here so this module needs no runtime.
function keyOf(stepId: string, phaseId: string | null): string {
  return phaseId === null ? `cr/${stepId}` : `phase:${phaseId}/${stepId}`;
}
