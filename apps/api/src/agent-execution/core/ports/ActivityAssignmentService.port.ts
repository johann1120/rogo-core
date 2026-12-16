import type { UpsertActivityAssignmentInput } from '../../../change-requests/core/domain/inputs.js';
import type { ActivityAgent, ScopeLevel } from '../../../shared/core/domain/types.js';

// One exact scope key — a level and the id at that level (null for global).
// The unit `chainForScope` (core/assignments/resolve-effective-for-scope.ts)
// builds these; `listByScopeRefs` fetches every row (any activity type)
// sitting at any of them, in one query.
export interface ScopeRef {
  scopeLevel: ScopeLevel;
  scopeId: string | null;
}

// listForRepository returns every assignment along the scope chain (global +
// client + customer + repository [+ change_request if provided]). Bounded by
// activity count (~33) × scope depth (~5) — hard cap < 200 rows by design.
// Therefore no pagination envelope.
export interface IActivityAssignmentService {
  listForRepository(repositoryId: string): Promise<ActivityAgent[]>;
  // Every row (any activity type) at any of the given exact scope refs —
  // the building block for "/effective" (admin-ui-execution-and-defaults
  // Phase 0): unlike `listForRepository`, this makes no assumption about
  // which levels are in play, so it also answers a bare global/client/
  // customer scope view that has no repository at all.
  listByScopeRefs(refs: readonly ScopeRef[]): Promise<ActivityAgent[]>;
  upsert(input: UpsertActivityAssignmentInput): Promise<ActivityAgent>;
  delete(id: string): Promise<void>;
}

let _impl: IActivityAssignmentService | undefined;

export function registerActivityAssignmentService(impl: IActivityAssignmentService): void {
  _impl = impl;
}

export function getActivityAssignmentService(): IActivityAssignmentService {
  if (!_impl) {
    throw new Error('IActivityAssignmentService not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetActivityAssignmentService(): void {
  _impl = undefined;
}
