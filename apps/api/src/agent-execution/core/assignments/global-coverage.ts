// "Does every activity have somebody to work it, at the bottom of the scope
// chain?" — the rule behind the `assignments.global` readiness check
// (`_plans/system-processing-status.md` Phase 2).
//
// It lives with the assignments, not with the status feature: it is the same
// question `pickAtLevel` answers per level, asked of the whole roster at once.
// The ROW READ is an adapter's job; this is pure.

import { andMore } from '@rogo/api-schemas/primitives';
import { liveActivityTypes } from '../../../change-requests/core/activities/activity-types.js';
import type { ActivityAgent } from '../../../shared/core/domain/types.js';

// Covered means: an every-level row (`assuranceLevel === null`) exists at
// global scope. A level-keyed row is NOT coverage — `pickAtLevel` falls back to
// the every-level row for every other level, so an activity carrying only an
// L3 row has nobody at L1 and L2.
//
// A row whose `agentId` is null IS coverage: an explicit skip is a decision
// somebody made, and this check reports what nobody has decided.
export function unassignedGlobalActivityTypes(
  globalRows: readonly ActivityAgent[],
  types: readonly string[] = liveActivityTypes().map((def) => def.type),
): string[] {
  const covered = new Set(
    globalRows
      .filter((row) => row.scopeLevel === 'global' && row.assuranceLevel === null)
      .map((row) => row.activityType),
  );
  return types.filter((type) => !covered.has(type));
}

// What the check's `detail` says. Named rows, not a count — the operator has to
// know which ones without opening a second page. Long rosters are truncated
// because this renders in a banner.
export function describeUnassigned(types: readonly string[], limit = 8): string {
  const shown = andMore(types, limit).join(', ');
  return `${String(types.length)} ${types.length === 1 ? 'activity has' : 'activities have'} no global assignment: ${shown}`;
}
