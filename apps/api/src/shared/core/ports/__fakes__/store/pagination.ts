// Cursor pagination, shared by every fake that lists rows. Not an area's:
// it is the one shape every list port agrees on.

import type { Activity, ListOpts, Page } from '../../../domain/types.js';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

function compareIds(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function paginate<T extends { id: string }>(rows: T[], opts: ListOpts = {}): Page<T> {
  const sorted = rows.toSorted((a, b) => compareIds(a.id, b.id));
  const limit = Math.min(opts.limit ?? DEFAULT_LIMIT, MAX_LIMIT);

  let startIndex = 0;
  if (opts.cursor !== undefined) {
    const cursorIdx = sorted.findIndex((row) => row.id === opts.cursor);
    startIndex = cursorIdx === -1 ? sorted.length : cursorIdx + 1;
  }

  const slice = sorted.slice(startIndex, startIndex + limit + 1);
  const hasMore = slice.length > limit;
  const data = hasMore ? slice.slice(0, limit) : slice;
  const last = data.at(-1);
  return { data, nextCursor: hasMore && last !== undefined ? last.id : null };
}

// Activity uses `activityType` as its id-equivalent — separate helper.
export function paginateActivities(rows: Activity[], opts: ListOpts = {}): Page<Activity> {
  const sorted = rows.toSorted(
    (a, b) => a.sortOrder - b.sortOrder || a.activityType.localeCompare(b.activityType),
  );
  const limit = Math.min(opts.limit ?? DEFAULT_LIMIT, MAX_LIMIT);

  let startIndex = 0;
  if (opts.cursor !== undefined) {
    const cursorIdx = sorted.findIndex((row) => row.activityType === opts.cursor);
    startIndex = cursorIdx === -1 ? sorted.length : cursorIdx + 1;
  }

  const slice = sorted.slice(startIndex, startIndex + limit + 1);
  const hasMore = slice.length > limit;
  const data = hasMore ? slice.slice(0, limit) : slice;
  const last = data.at(-1);
  return { data, nextCursor: hasMore && last !== undefined ? last.activityType : null };
}
