// The ONE derivation of an ActivityRecord id from Temporal identity
// (audit-pipeline Phase 2). Two readers, one definition: the executor
// wrapper (`execute-activity.ts`) persists the record under it, and the audit
// interceptor emits `activity.started/finished` against it — so the two agree
// by construction, across retries (same `activityId`, incremented `attempt`)
// and across processes. `args[0]` never carries the record id; it is minted
// here.

import { nameBasedUuid } from '../../../shared/core/domain/name-based-uuid.js';
import { generationOf, generationScope } from '../../core/domain/workflow-generation.js';

// The slice of `@temporalio/activity`'s `Info` this needs. `workflowExecution`
// is optional in Temporal's typing; a real activity always has one.
export interface ActivityIdentity {
  activityId: string;
  workflowExecution?: { workflowId: string; runId?: string } | undefined;
}

// A stable UUID (v5-style: SHA-1 of a fixed namespace + name) so the same
// (workflowId, activityId) always maps to the same ActivityRecord id across
// Temporal retries. Not a security digest.
export function deterministicUuid(name: string): string {
  return nameBasedUuid('rogo:activity-record\0', name);
}

/** The record id for this activity attempt, or null when there is no workflow
 *  identity to derive it from (unit callers outside a Temporal context).
 *  `generation`: a restarted run's (`domain/workflow-generation.ts`), from the
 *  activity's first argument; absent, the id is exactly what it always was. */
export function activityRecordIdFor(
  info: ActivityIdentity,
  generation?: number,
  executionEpoch?: number,
): string | null {
  const workflowId = info.workflowExecution?.workflowId;
  if (workflowId === undefined || workflowId === '') return null;
  const scope = generationScope(workflowId, generation);
  const epoch = generationOf(executionEpoch);
  const epochScope = epoch === undefined ? scope : `${scope}~e${String(epoch)}`;
  return deterministicUuid(`${epochScope}/${info.activityId}`);
}

// v9 allocates the record before scheduling so its running projection can name it.
// Only workflow-owned UUIDs cross this boundary; legacy activities still use Temporal identity.
export function allocatedActivityRecordId(arg: unknown): string | undefined {
  if (arg === null || typeof arg !== 'object') return undefined;
  const id: unknown = Reflect.get(arg, 'recordId');
  return typeof id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
    ? id
    : undefined;
}
