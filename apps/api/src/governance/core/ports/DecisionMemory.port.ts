// The decision store, read side (design-stage req §24).
//
// A port rather than a direct read: production reads the CR store's
// repository-scoped decisions as the change request's branch sees them at its
// base (one-cr-store 9.6, `WorktreeDecisionMemory`), tests hand over an
// in-memory list, and the gates that check "does this decision actually
// exist" stay pure and fake-testable either way (conventions D).
//
// It is deliberately NOT an activity: decisions outlive the CR that proposed
// them, so the store is cross-CR infrastructure the activities read through.

import type { DecisionIndex, DecisionRecord, DecisionStatus } from '@rogo/api-schemas';

// Whose view: the change request (its repository, its branch's base, its own writes) and the
// worktree it runs in.
export interface DecisionScope {
  readonly changeRequestId: string;
  readonly worktreePath: string;
}

export interface DecisionQuery {
  // The CR's functional areas — the strongest relevance signal.
  areas?: string[];
  // Keywords from the CR title + requirement statements.
  keywords?: string[];
  // Defaults to ['accepted'] — a proposed decision is not yet precedent.
  status?: DecisionStatus[];
  limit?: number;
}

export interface IDecisionMemory {
  // Mechanically scored, never LLM-ranked: retrieval must be deterministic
  // and reproducible in a fake.
  relevant(scope: DecisionScope, query: DecisionQuery): Promise<DecisionRecord[]>;
  byId(scope: DecisionScope, id: string): Promise<DecisionRecord | null>;
  // Ids the gates and tool handlers validate references against.
  allIds(scope: DecisionScope, status?: DecisionStatus[]): Promise<string[]>;
  // Every decision the scope sees, any status, with the compiler's warnings: what the promotion
  // on approval folds.
  index(scope: DecisionScope): Promise<DecisionIndex>;
}

let _impl: IDecisionMemory | undefined;

export function registerDecisionMemory(impl: IDecisionMemory): void {
  _impl = impl;
}

export function getDecisionMemory(): IDecisionMemory {
  if (!_impl) {
    throw new Error('IDecisionMemory not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetDecisionMemory(): void {
  _impl = undefined;
}
