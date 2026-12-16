import type { PhaseRow } from '../domain/workflow.js';

export interface IPhaseSynthesizer {
  // Returns phases for the CR, sorted by phaseNumber. Idempotent per phase:
  // spec index i owns phaseNumber i + 1 — an existing row is reused, a
  // missing one created, never a duplicate (P5-D9, architecture-review
  // Phase 5). Falls back to one 'default' phase when producerOutput lacks a
  // `phases` array.
  // `reset` (Phase 7): supersede the phases already on the CR and create a
  // fresh set — re-entry after a redo. Without it the call is idempotent:
  // existing rows are reused by phase number.
  synthesize(
    crId: string,
    producerOutput: Record<string, unknown> | null,
    opts?: { reset?: boolean },
  ): Promise<PhaseRow[]>;
}

let _impl: IPhaseSynthesizer | undefined;

export function registerPhaseSynthesizer(impl: IPhaseSynthesizer): void {
  _impl = impl;
}

export function getPhaseSynthesizer(): IPhaseSynthesizer {
  if (!_impl) {
    throw new Error('IPhaseSynthesizer not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetPhaseSynthesizer(): void {
  _impl = undefined;
}
