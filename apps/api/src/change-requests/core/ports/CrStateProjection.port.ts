import type { CrProgressState } from '@rogo/api-schemas';
import type { CrChange } from '../domain/cr-store/changes.js';
import type { WorkflowEvent } from '../domain/workflow.js';
import type { CrProgressProjection } from './CrStateReader.port.js';
import type { CrApplied, CrFence } from './CrStore.port.js';

// The workflow's changes of one decision applied (one-cr-store 8.3): what the store returned, the
// change request's title (for the audit) and the durable events to fan out after the commit.
export interface CrChangesWrite {
  readonly outcome: 'applied' | 'repeated';
  readonly applied: CrApplied;
  readonly title: string;
  readonly events: readonly WorkflowEvent[];
}

export interface CrProjectionWrite {
  readonly outcome: 'applied' | 'idempotent' | 'stale';
  // The progress as the store holds it after the write (no record ids: a reader of the snapshot
  // reads it through `ICrStateReader`).
  readonly projection: CrProgressProjection;
  // Metadata read under the projection transaction lock, for post-commit audit only.
  readonly title: string;
  // Existing event on an idempotent retry, so a post-commit notification can be retried.
  readonly event?: WorkflowEvent;
}

// Every write takes the progress (a snapshot read from `ICrStateReader` is written as its progress:
// its record ids are never stored, `progressOfState`).
export interface ICrStateProjection {
  project(
    state: CrProgressState,
    correlationId: string,
    reason?: string,
  ): Promise<CrProjectionWrite>;
  // Cancel only a still-unclaimed draft, checked under the projector/start-admission row lock.
  cancelDraft(
    state: CrProgressState,
    correlationId: string,
    reason?: string,
  ): Promise<CrProjectionWrite>;
  // The CR's progress through the CR store (one-cr-store 8.2, `CrStoreStateProjection`).
  // Only recovery may authorize a generation switch, after terminating the old execution.
  reserveRestart(
    expectedGeneration: number,
    state: CrProgressState,
    correlationId: string,
  ): Promise<CrProjectionWrite>;
  // The workflow's checkpoint (8.3): its changes of one decision, at the fence it holds.
  applyChanges(crId: string, fence: CrFence, changes: readonly CrChange[]): Promise<CrChangesWrite>;
}

export { CrProjectionConflictError } from '../domain/cr-projection-error.js';

let impl: ICrStateProjection | undefined;
export function registerCrStateProjection(value: ICrStateProjection): void {
  impl = value;
}
export function getCrStateProjection(): ICrStateProjection {
  if (impl === undefined) throw new Error('ICrStateProjection not wired.');
  return impl;
}
export function resetCrStateProjection(): void {
  impl = undefined;
}
