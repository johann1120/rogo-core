import { errorMessage } from '@rogo/api-schemas/primitives';
import { correlationStore, getLogger } from '../../../logger.js';
import { withTimeout } from '../../../shared/core/domain/timeout.js';
import {
  aggregateSystemStatus,
  type ReadinessCheckResult,
  type SystemStatusReport,
} from '../domain/system-status.js';
import { type IReadinessCheck, listReadinessChecks } from '../ports/ReadinessCheck.port.js';

// A check that hangs must not hang the report. The banner renders in the
// authed shell, so this budget is a page's worth of patience, not a probe's.
const CHECK_TIMEOUT_MS = 2000;

const bootTime = Date.now();

// One check's answer, and the error behind a failure when there was one — the thrown error, or the
// `cause` a check kept from a catch of its own. The error is logged, never served.
interface CheckRun {
  readonly result: ReadinessCheckResult;
  readonly error?: unknown;
}

async function runOne(check: IReadinessCheck): Promise<CheckRun> {
  const started = Date.now();
  try {
    const { cause, ...outcome } = await withTimeout(check.run(), CHECK_TIMEOUT_MS, {
      makeError: () => new Error(`timeout after ${String(CHECK_TIMEOUT_MS)}ms`),
    });
    return {
      result: {
        id: check.id,
        title: check.title,
        blocking: check.blocking,
        latencyMs: Date.now() - started,
        ...outcome,
      },
      ...(cause !== undefined && { error: cause }),
    };
  } catch (error) {
    // A check never throws by contract; one that does is a failure, not a 500.
    return {
      result: {
        id: check.id,
        title: check.title,
        blocking: check.blocking,
        latencyMs: Date.now() - started,
        passed: false,
        detail: errorMessage(error, 'unknown error'),
      },
      error,
    };
  }
}

// Each check's last state in this process, and how many reports in a row it has failed: a
// transition is logged once — pass→fail `readiness.check.failing` (warn), fail→pass
// `readiness.check.recovered` (info) — never once per probe (run-logging 14.2, "Repeats").
const lastState = new Map<string, { passed: boolean; failedReports: number; since: number }>();

function noteTransitions(runs: readonly CheckRun[]): void {
  for (const { result, error } of runs) {
    const last = lastState.get(result.id);
    if (result.passed) {
      if (last !== undefined && !last.passed) {
        logReadiness('info', 'readiness.check.recovered', {
          id: result.id,
          title: result.title,
          blocking: result.blocking,
          failedReports: last.failedReports,
          failingMs: Date.now() - last.since,
        });
      }
      lastState.set(result.id, { passed: true, failedReports: 0, since: Date.now() });
      continue;
    }
    if (last === undefined || last.passed) {
      logReadiness('warn', 'readiness.check.failing', {
        id: result.id,
        title: result.title,
        blocking: result.blocking,
        ...(result.detail !== undefined && { detail: result.detail }),
        ...(error !== undefined && { err: error }),
      });
      lastState.set(result.id, { passed: false, failedReports: 1, since: Date.now() });
      continue;
    }
    lastState.set(result.id, { ...last, failedReports: last.failedReports + 1 });
  }
}

// A readiness line is about the system, not about whichever request happened to probe it: it is
// written in its own frame, so a change request's frame never claims it.
function logReadiness(level: 'info' | 'warn', msg: string, fields: Record<string, unknown>): void {
  correlationStore.run({ correlationId: 'readiness', requestId: 'readiness' }, () => {
    if (level === 'info') getLogger().info(fields, msg);
    else getLogger().warn(fields, msg);
  });
}

// Forgets every check's last state (a test's reset).
export function resetReadinessTransitions(): void {
  lastState.clear();
}

// The one report. Every transport — `GET /health`, the status endpoint, the
// enforcement seam — reads this and nothing else.
export async function buildSystemStatusReport(version: string): Promise<SystemStatusReport> {
  const runs = await Promise.all(listReadinessChecks().map((c) => runOne(c)));
  noteTransitions(runs);
  const checks = runs.map((run) => run.result);
  return {
    status: aggregateSystemStatus(checks),
    version,
    uptimeSeconds: Math.floor((Date.now() - bootTime) / 1000),
    checks,
  };
}

// Freshness (a plan Decision): a short TTL, AND explicit invalidation on an
// assignment write.
//
// The banner renders in the authed shell, which every page goes through, so
// per-request would mean a query set per navigation. TTL alone would make a
// correction look ignored for seconds — the operator fixes the thing the banner
// named and the banner stays up — so the assignment adapter calls
// `invalidateSystemStatus()` on every write.
const CACHE_TTL_MS = 5000;

let cached: { at: number; version: string; report: SystemStatusReport } | null = null;
let inFlight: Promise<SystemStatusReport> | null = null;
// Bumped by every invalidation. A probe that started BEFORE an assignment write
// read the old rows, so its answer must not be cached after it — otherwise the
// operator fixes what the banner named, the write invalidates, and a report
// already in flight puts the stale answer straight back for another TTL. That
// is exactly the "a correction looks ignored" failure the invalidation exists
// to prevent, so the epoch is what makes the Decision actually hold.
let epoch = 0;

export function invalidateSystemStatus(): void {
  cached = null;
  epoch += 1;
}

// The cached read. `buildSystemStatusReport` stays available for the caller
// that must see this instant's answer (a test, a deliberate re-probe).
export async function systemStatus(version: string, now = Date.now()): Promise<SystemStatusReport> {
  if (cached?.version === version && now - cached.at < CACHE_TTL_MS) return cached.report;
  // One probe round at a time: the shell renders the banner on every page, so a
  // burst of navigations must not become a burst of database round-trips.
  const startedAt = epoch;
  inFlight ??= buildSystemStatusReport(version)
    .then((report) => {
      if (epoch === startedAt) cached = { at: Date.now(), version, report };
      return report;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}
