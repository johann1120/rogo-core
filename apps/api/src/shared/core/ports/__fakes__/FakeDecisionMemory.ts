// In-memory IDecisionMemory. Tests seed decision records per worktree path
// with `set()`; the gates and context specs then exercise retrieval,
// supersede validation and id lookup without a checked-out repo.
//
// Scoring is NOT reimplemented here — it calls the same `selectRelevant` the
// production adapter calls, so a test can never pass against a fake that
// ranks differently from the real store (conventions L).

import type { DecisionIndex, DecisionRecord, DecisionStatus } from '@rogo/api-schemas';

import {
  DEFAULT_DECISION_STATUS,
  filterByStatus,
  selectRelevant,
} from '../../../../governance/core/design-decision-driven-governance/relevance.js';
import type {
  DecisionQuery,
  DecisionScope,
  IDecisionMemory,
} from '../../../../governance/core/ports/DecisionMemory.port.js';

export class FakeDecisionMemory implements IDecisionMemory {
  private readonly byWorktree = new Map<string, DecisionRecord[]>();

  set(worktreePath: string, records: DecisionRecord[]): void {
    this.byWorktree.set(worktreePath, records);
  }

  clear(): void {
    this.byWorktree.clear();
  }

  // Keyed by the scope's worktree, as the specs seed it.
  relevant(scope: DecisionScope, query: DecisionQuery): Promise<DecisionRecord[]> {
    return Promise.resolve(selectRelevant(this.recordsFor(scope.worktreePath), query));
  }

  byId(scope: DecisionScope, id: string): Promise<DecisionRecord | null> {
    return Promise.resolve(
      this.recordsFor(scope.worktreePath).find((decision) => decision.id === id) ?? null,
    );
  }

  allIds(scope: DecisionScope, status?: DecisionStatus[]): Promise<string[]> {
    return Promise.resolve(
      filterByStatus(this.recordsFor(scope.worktreePath), status ?? DEFAULT_DECISION_STATUS).map(
        (decision) => decision.id,
      ),
    );
  }

  index(scope: DecisionScope): Promise<DecisionIndex> {
    return Promise.resolve({ decisions: [...this.recordsFor(scope.worktreePath)], warnings: [] });
  }

  private recordsFor(worktreePath: string): DecisionRecord[] {
    return this.byWorktree.get(worktreePath) ?? [];
  }
}
