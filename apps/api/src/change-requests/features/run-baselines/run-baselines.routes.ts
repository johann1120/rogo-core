// `GET /api/run-baselines?since=` (_plans/activity-view-rework/implementation-plan.md, 5.1): what
// each workflow step usually costs, takes and how many rounds it runs, per run that ran it, and the
// average run — over the runs started since `since` (default: the last 30 days) that have ended or
// whose change request completed, counted by `runBaselinesOf` from the stored run tree.
//
// A person's read only: it counts across every customer, so it declares no `allowsSystems()` and
// `guardSystems` refuses a System `SYSTEM_NOT_ALLOWED` (403). Each `since`'s answer is kept in
// process for 10 minutes; a request without one shares one entry, its window counted back from
// when it was read.

import {
  type RunBaselinesQuery,
  type RunBaselinesWire,
  runBaselinesQuerySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';

import { validate } from '../../../platform/features/middleware/validate.js';
import { getRunBaselineSource } from '../../core/ports/RunBaselineSource.port.js';
import { runBaselinesOf } from '../../core/run-history/baselines.js';

export const runBaselinesRouter: ExpressRouter = Router();

const DEFAULT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const CACHE_MS = 10 * 60 * 1000;
// Distinct `since` values kept at once; the oldest goes first.
const CACHE_ENTRIES = 50;

interface CacheEntry {
  at: number;
  value: Promise<RunBaselinesWire>;
}
const cache = new Map<string, CacheEntry>();

async function countBaselines(since: string | undefined, now: Date): Promise<RunBaselinesWire> {
  const from = since === undefined ? new Date(now.getTime() - DEFAULT_WINDOW_MS) : new Date(since);
  const window = await getRunBaselineSource().runsStartedBetween(from, now);
  return { from: from.toISOString(), to: now.toISOString(), ...runBaselinesOf(window) };
}

// The kept answer for `since` while it is fresh, else a new count (kept once it succeeds; a
// failed count is not kept). Concurrent requests for one `since` share one count.
export function baselinesFor(since: string | undefined): Promise<RunBaselinesWire> {
  const key = since ?? '';
  const now = Date.now();
  const kept = cache.get(key);
  if (kept !== undefined && now - kept.at < CACHE_MS) return kept.value;
  for (const [k, entry] of cache) if (now - entry.at >= CACHE_MS) cache.delete(k);
  while (cache.size >= CACHE_ENTRIES) {
    const oldest = cache.keys().next();
    if (oldest.done === true) break;
    cache.delete(oldest.value);
  }
  const value = countBaselines(since, new Date(now));
  cache.set(key, { at: now, value });
  // silent-catch-ok: the request awaiting it gets the error; this only stops keeping it.
  value.catch(() => {
    if (cache.get(key)?.value === value) cache.delete(key);
  });
  return value;
}

runBaselinesRouter.get('/', validate({ query: runBaselinesQuerySchema }), async (req, res) => {
  const { since } = req.query as RunBaselinesQuery;
  res.json({ data: await baselinesFor(since) });
});
