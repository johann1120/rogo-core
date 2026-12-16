import type { DispatchChangeRequest } from '../facts/facts.js';
import type { OverlapDetails } from '../overlap-score/evidence.js';

export interface OverlapEvidenceOptions {
  readonly signal?: AbortSignal;
}

export interface IOverlapEvidence {
  of(
    cr: DispatchChangeRequest,
    now: Date,
    options?: OverlapEvidenceOptions,
  ): Promise<OverlapDetails | null>;
}

// A finite support boundary, distinct from a transient repository read failure.
export class UnsupportedOverlapEvidenceError extends Error {
  readonly failureClass = 'evidence_capacity';
  constructor(message = 'The selected evidence exceeds the supported capacity.') {
    super(message);
    this.name = 'UnsupportedOverlapEvidenceError';
  }
}
