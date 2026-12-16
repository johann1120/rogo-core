// The in-memory side of the CR store's attempt reads and conditional writes (one-cr-store 10.1), as
// `PrismaCrStoreAttempts.ts` keeps them: the rows in the store's `activityRecords`, each one's
// round and seat its placement in `attemptPlacements`.

import type { ActivityRecordRow } from '../../../../change-requests/core/domain/activity-record.js';
import type {
  AttemptOrder,
  AttemptPatch,
  AttemptQuery,
} from '../../../../change-requests/core/domain/cr-store/attempt.js';
import { runScopeOf } from '../../../../change-requests/core/domain/run-history-scope.js';
import type { InMemoryStore } from './store.js';

function panelRole(row: ActivityRecordRow): unknown {
  const panel = row.inputData?.['panel'];
  return typeof panel === 'object' && panel !== null && !Array.isArray(panel)
    ? (panel as Record<string, unknown>)['role']
    : undefined;
}

// The query's own conditions on the row's columns.
function columnsMatch(row: ActivityRecordRow, query: AttemptQuery): boolean {
  return [
    query.crId === undefined || row.changeRequestId === query.crId,
    query.ids === undefined || query.ids.includes(row.id),
    query.phaseId === undefined || row.phaseId === query.phaseId,
    query.phaseIds === undefined || (row.phaseId !== null && query.phaseIds.includes(row.phaseId)),
    query.activityType === undefined || row.activityType === query.activityType,
    query.status === undefined || row.status === query.status,
    query.notPanelMember !== true || panelRole(row) !== 'member',
  ].every(Boolean);
}

// Its conditions on the row's place: its round, seat and run.
function placeMatches(store: InMemoryStore, row: ActivityRecordRow, query: AttemptQuery): boolean {
  const placement = store.attemptPlacements.get(row.id);
  const seat = query.seat;
  const scope = query.runScope;
  return [
    query.roundId === undefined || placement?.roundId === query.roundId,
    seat === undefined || (placement?.seatKind === seat.kind && placement.seatKey === seat.key),
    scope === undefined ||
      runScopeOf(scope.currentRunId, scope.hasRuns).includes({
        runId: placement?.runId ?? row.runId ?? null,
      }),
  ].every(Boolean);
}

function timeOf(row: ActivityRecordRow, by: Exclude<AttemptOrder['by'], 'id'>): number | null {
  let value: Date | null | undefined;
  if (by === 'createdAt') value = row.createdAt;
  else if (by === 'startedAt') value = row.startedAt;
  else value = row.completedAt;
  return value?.getTime() ?? null;
}

function keyOf(row: ActivityRecordRow, by: AttemptOrder['by']): string | null {
  if (by === 'id') return row.id;
  const time = timeOf(row, by);
  // Zero-padded, so the text order is the time order.
  return time === null ? null : String(time).padStart(16, '0');
}

// One key's order, as Postgres orders it: NULL last ascending, first descending.
function compareBy(a: ActivityRecordRow, b: ActivityRecordRow, order: AttemptOrder): number {
  const left = keyOf(a, order.by);
  const right = keyOf(b, order.by);
  if (left === right) return 0;
  const sign = order.desc === true ? -1 : 1;
  if (left === null) return sign;
  if (right === null) return -sign;
  return (left < right ? -1 : 1) * sign;
}

function compare(a: ActivityRecordRow, b: ActivityRecordRow, orders: readonly AttemptOrder[]) {
  for (const order of orders) {
    const by = compareBy(a, b, order);
    if (by !== 0) return by;
  }
  return 0;
}

export function fakeFindAttempts(store: InMemoryStore, query: AttemptQuery): ActivityRecordRow[] {
  const found = [...store.activityRecords.values()]
    .filter((row) => columnsMatch(row, query) && placeMatches(store, row, query))
    .toSorted((a, b) => compare(a, b, query.orderBy ?? []))
    .map((row) => ({ ...row }));
  return query.limit === undefined ? found : found.slice(0, query.limit);
}

export function fakeUpdateAttemptsWhile(
  store: InMemoryStore,
  ids: readonly string[],
  statuses: readonly string[],
  patch: AttemptPatch,
): number {
  const set = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  let changed = 0;
  for (const id of new Set(ids)) {
    const row = store.activityRecords.get(id);
    if (row === undefined || !statuses.includes(row.status)) continue;
    store.activityRecords.set(id, {
      ...row,
      ...(set as Partial<ActivityRecordRow>),
      updatedAt: new Date(),
    });
    changed += 1;
  }
  return changed;
}
