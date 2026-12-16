import type { ListOpts, Page } from '../../../core/domain/types.js';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export function resolveLimit(opts: ListOpts): number {
  return Math.min(opts.limit ?? DEFAULT_LIMIT, MAX_LIMIT);
}

/**
 * Trim the peek-one row and build the Page<T> envelope.
 *
 * Used after a `prisma.X.findMany({ take: limit + 1, ... })` call. Pass the
 * raw rows, the limit you asked for, the cursor field name, and a row→domain
 * mapper.
 */
export function materialise<TRow extends Record<string, unknown>, TOut>(
  rows: TRow[],
  limit: number,
  idField: 'id' | 'activityType',
  map: (row: TRow) => TOut,
): Page<TOut> {
  const hasMore = rows.length > limit;
  const trimmed = hasMore ? rows.slice(0, limit) : rows;
  const data = trimmed.map((row) => map(row));
  const lastRow = trimmed.at(-1);
  // eslint-disable-next-line security/detect-object-injection -- idField is a typed literal union ('id' | 'activityType'), never user input
  const nextCursor = hasMore && lastRow !== undefined ? (lastRow[idField] as string) : null;
  return { data, nextCursor };
}
