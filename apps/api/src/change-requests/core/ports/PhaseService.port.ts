import type { CreatePhaseInput } from '../domain/inputs.js';
import type { PhaseRow, PhaseStatus } from '../domain/workflow.js';
import type { RedoRequest } from './RedoRequests.port.js';

export interface RedoPhaseEffects {
  supersededPhaseIds: readonly string[];
  resetPhaseIds: readonly string[];
  owner: {
    requestId: string;
    generation: number;
    executionEpoch: number;
    seq: number;
    targetStepKey: string;
  };
}

export interface IPhaseService {
  // Active (not superseded) phases, by number.
  findByCrId(crId: string): Promise<PhaseRow[]>;
  // Phase 7 — archive every active phase of the CR (`superseded_at`), so a
  // redo can synthesize a fresh generation without losing the record.
  supersedeAll(crId: string): Promise<void>;
  // Automatic design correction archives only the old identities captured in its immutable batch.
  // Validate the entire CR-owned set before writing; repeated calls preserve the original stamp.
  supersedeExact(crId: string, phaseIds: readonly string[]): Promise<void>;
  // Apply the canonical redo's immutable old identities only. Validate every row's CR
  // ownership before writing; supersession wins over reset. Never select replacement rows.
  applyRedoEffects(crId: string, effects: RedoPhaseEffects): Promise<RedoRequest>;
  findById(id: string): Promise<PhaseRow | null>;
  create(input: CreatePhaseInput): Promise<PhaseRow>;
  updateStatus(id: string, status: PhaseStatus): Promise<PhaseRow>;
  recordCommit(id: string, sha: string, message: string): Promise<PhaseRow>;
}

let _impl: IPhaseService | undefined;

export function registerPhaseService(impl: IPhaseService): void {
  _impl = impl;
}

export function getPhaseService(): IPhaseService {
  if (!_impl) {
    throw new Error('IPhaseService not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetPhaseService(): void {
  _impl = undefined;
}
