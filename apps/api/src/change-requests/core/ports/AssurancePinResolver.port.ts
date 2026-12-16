// The operator's assurance-level pin (review-levels Phase 2, §"Escape hatch").
//
// One escape hatch, not a rules engine: when the automatic rule is wrong, an
// operator pins the level where the AGENT is overridden — repository or
// change-request scope, most specific wins, exactly like `activity_agents`.
//
// Its own port for the same reason `IEffectiveAgentResolver` is: the walk is
// a read with its own cache profile, and the consumer (design triage's gate
// context) wants an answer, not two lookups and a precedence rule of its own.
//
// Resolution happens inside an activity handler, once, and the answer is
// hoisted onto the triage's durable output. The workflow never looks it up —
// a live lookup mid-gate would make replay non-deterministic.

import type { AssuranceLevel } from '../domain/assurance-level.js';

export interface IAssurancePinResolver {
  // change_request → repository → none. Null means nothing is pinned and the
  // derived rule decides.
  resolve(changeRequestId: string): Promise<AssuranceLevel | null>;
}

let _impl: IAssurancePinResolver | undefined;

export function registerAssurancePinResolver(impl: IAssurancePinResolver): void {
  _impl = impl;
}

export function getAssurancePinResolver(): IAssurancePinResolver {
  if (!_impl) {
    throw new Error('IAssurancePinResolver not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetAssurancePinResolver(): void {
  _impl = undefined;
}
