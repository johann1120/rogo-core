// The assurance level: 1, 2 or 3 — how far the reviewer sits from the author
// and what evidence it must bring (review-levels §"Choosing the level").
//
// Three properties this module exists to keep true:
//
//  1. **L2 is the floor.** An absent level is 2, never 1. Unlabelled code —
//     which is all code in a repo with no `_rogo/` map — lands on L2. L1 is
//     an earned discount, so nothing gets it by default or by accident.
//  2. **Monotonic.** `raiseAssurance` is `max`. A level never falls, which is
//     what keeps a gate's resolution deterministic under replay: the same
//     durable step results always produce the same level, and a later result
//     can only push it up.
//  3. **Pure.** No ports, no clock, no zod of its own. The workflow interpreter
//     imports this directly (same as `false-success-guard`), so it must stay
//     free of anything a Temporal workflow may not touch. A record's parts are
//     read through the contract reader (`@rogo/api-schemas`, which the bundle
//     already loads), never by key (plan-review-on-the-shared-doer-reviewer-base
//     6.2).
//
// A PINNED level is the one exception to (2): an operator override that
// anything can raise is not an override. `pinned` travels alongside the level
// and suppresses the raise.

import { DEVELOPER_DELIVERY, readDeliveryExtensionParts } from '@rogo/api-schemas';

import { projectStepOutput } from './step-output-projection.js';

export const ASSURANCE_LEVELS = [1, 2, 3] as const;
export type AssuranceLevel = (typeof ASSURANCE_LEVELS)[number];

// The floor. Everything unlabelled, unknown or unhoisted is L2.
export const DEFAULT_ASSURANCE_LEVEL: AssuranceLevel = 2;

// The top-level keys a step result hoists. Named here because the workflow
// reads them out of plain JSON, where a typo is silent.
export const ASSURANCE_LEVEL_KEY = 'assuranceLevel';
export const ASSURANCE_PINNED_KEY = 'assuranceLevelPinned';
export const TOUCHED_AREAS_KEY = 'touchedAreas';

export function isAssuranceLevel(value: unknown): value is AssuranceLevel {
  return value === 1 || value === 2 || value === 3;
}

// `max`, and nothing else. Spelled out as its own function because every
// caller must go through the same monotonic rule.
export function raiseAssurance(current: AssuranceLevel, candidate: AssuranceLevel): AssuranceLevel {
  return current >= candidate ? current : candidate;
}

// The readers below that index by a MODULE CONSTANT, not by anything that
// came off the wire, carry the `security/detect-object-injection` disable
// and the reason: the rule cannot see the difference.

// The level a single step result hoisted, or null when it hoisted none. Read through the
// workflow's projection of the routing facts: a level record's `forWorkflow` part first, a flat
// record's top level after (`projectStepOutput`).
export function hoistedAssuranceLevel(
  outputData: Readonly<Record<string, unknown>> | null,
): AssuranceLevel | null {
  const value = projectStepOutput(outputData)?.assuranceLevel;
  return isAssuranceLevel(value) ? value : null;
}

export function hoistedAssurancePinned(
  outputData: Readonly<Record<string, unknown>> | null,
): boolean {
  return projectStepOutput(outputData)?.assuranceLevelPinned === true;
}

// The area ids a step result hoisted: the developer's `touchedAreas` part, read through the
// contract reader by the developer's own declaration on whichever record it is (only the
// developer writes it) — what the record stores under it in either layout. Unknown shapes
// contribute nothing: a malformed hoist must not widen or narrow a level by accident.
export function hoistedTouchedAreas(outputData: Record<string, unknown> | null): string[] {
  // As stored: the reader gives the part unvalidated, so its entries are checked here.
  const value: unknown = readDeliveryExtensionParts(outputData, 'doer', {
    extension: DEVELOPER_DELIVERY,
  }).touchedAreas;
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

/**
 * The level the GATE told this activity it is running at
 * (`stepParameters.assuranceLevel`). Told, never sniffed: a review contract
 * must not infer its own level from its activity type string — the gate
 * resolved it, so the gate states it.
 *
 * `null` means NOT TOLD, and that is a real answer rather than a default. A
 * lone review, and a verdict a person posts through the review surface, are
 * not running at a level at all — so the level-conditional rules (design's
 * "yes, if", plan review's widened verdict set, code review's evidence bar)
 * simply do not apply to them. Substituting the floor here would quietly
 * impose L2's obligations on a human filling in a form that has no field for
 * them.
 */
export function toldAssuranceLevel(
  stepParameters: Readonly<Record<string, unknown>>,
): AssuranceLevel | null {
  // eslint-disable-next-line security/detect-object-injection -- module-constant key
  const told = stepParameters[ASSURANCE_LEVEL_KEY];
  return isAssuranceLevel(told) ? told : null;
}

export interface ResolvedAssurance {
  level: AssuranceLevel;
  // True when an operator pinned it. A pinned level is reported as-is and
  // never raised — the whole point of the escape hatch.
  pinned: boolean;
}

/**
 * The effective level for a gate: the max over every level any durable step
 * result hoisted, unless one of them is PINNED — in which case the pin wins
 * outright.
 *
 * `outputs` is every source the gate may read: the workflow's durable step
 * results plus the producer's in-gate revise outputs (a revise is exactly
 * where the first one-way decision tends to appear). Both are history, never
 * a live lookup.
 */
export function resolveAssurance(
  outputs: Iterable<Record<string, unknown> | null>,
): ResolvedAssurance {
  let level: AssuranceLevel = DEFAULT_ASSURANCE_LEVEL;
  let sawAny = false;
  for (const output of outputs) {
    const hoisted = hoistedAssuranceLevel(output);
    if (hoisted === null) continue;
    if (hoistedAssurancePinned(output)) return { level: hoisted, pinned: true };
    level = sawAny ? raiseAssurance(level, hoisted) : hoisted;
    sawAny = true;
  }
  return { level, pinned: false };
}
