// J4 — the ONLINE mode of invariants-as-monitors. A periodic sweep that runs the
// SAME predicates as the on-demand oracle over every live CR and, the instant one
// breaks, emits a structured correlationId-stamped pino line. Those lines are the
// dev-appropriate "metric": queryable in Loki/Grafana by the stable `invariant`
// field (same posture as `pnpm logs anomalies` / D3 — no Prometheus, which is the
// E-series prod concern). "Formal-ish observability": assert invariants in prod,
// not just collect telemetry.
//
// Phase 10 (architecture-review) — the sweep walks the change_requests table,
// the source of truth, not a read model it is checking. On by
// default in dev (docker-compose sets INVARIANT_MONITOR_INTERVAL_MS=60000);
// the zod default 0 keeps it off where nothing set it explicitly.

import { CR_ACTIVE_STATUSES, type CrStatus } from '@rogo/api-schemas';
import { getChangeRequestService } from '../../../change-requests/core/ports/ChangeRequestService.port.js';
import { crLogger, getLogger } from '../../../logger.js';
import { noteSweepFailure, startSweep } from '../../../run-context.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';

import type { InvariantViolation } from '../../core/domain/invariants.js';
import { checkCrInvariantsForCr } from './invariantOracle.js';
import { sweepWorkflowTasks } from './workflowTaskSweep.js';

export interface InvariantSweepResult {
  scanned: number;
  crsWithViolations: number;
  violations: number;
  // Of `violations`, how many this sweep logged: the ones no earlier sweep in this process had.
  reported: number;
  // Workflows asked whether their task replays, and how many cannot (`workflow.task.failing`,
  // ./workflowTaskSweep.ts).
  workflowsProbed: number;
  workflowsStuck: number;
}

// ── Report once ─────────────────────────────────────────────────────────────
// Each sweep replays a CR's whole log, so a historic violation is found again every tick. What
// was logged is remembered here, per CR, keyed by invariant and the edge itself (from, to,
// occurredAt) — never its index, which shifts with the oracle's generation filter. A violation
// is logged once; a CR logs again only when its set changes (a new key appears). A key that stops
// being found is forgotten, so it logs again if it comes back. In memory: one report per process
// start is accepted.
const reportedByCr = new Map<string, Set<string>>();

function str(value: unknown): string | undefined {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
}

// The edge a violation names, as a stable string. `occurredAt` when the oracle gave it; else the
// generation and sequence a projection event carries; else the rest of its detail without the
// positional `index`; else its message.
function violationKey(v: InvariantViolation): string {
  const detail = v.detail ?? {};
  const from = str(detail['from']) ?? str(detail['prevTo']);
  const to = str(detail['to']) ?? str(detail['nextFrom']);
  const occurredAt = str(detail['occurredAt']);
  const generation = str(detail['generation']);
  const seq = str(detail['seq']);
  let edge: string;
  if (from !== undefined && to !== undefined && occurredAt !== undefined)
    edge = `${from}>${to}@${occurredAt}`;
  else if (from !== undefined && to !== undefined && generation !== undefined && seq !== undefined)
    edge = `${from}>${to}#${generation}.${seq}`;
  else {
    const rest = Object.fromEntries(
      Object.entries(detail)
        .filter(([key]) => key !== 'index')
        .toSorted(([a], [b]) => a.localeCompare(b)),
    );
    edge = v.detail === undefined ? v.message : JSON.stringify(rest);
  }
  return `${v.invariant}|${edge}`;
}

// The violations of one CR not logged before; remembers the CR's current set.
function unreported(crId: string, found: readonly InvariantViolation[]): InvariantViolation[] {
  const before = reportedByCr.get(crId) ?? new Set<string>();
  const now = new Set<string>();
  const fresh: InvariantViolation[] = [];
  for (const v of found) {
    const key = violationKey(v);
    if (!before.has(key) && !now.has(key)) fresh.push(v);
    now.add(key);
  }
  if (now.size === 0) reportedByCr.delete(crId);
  else reportedByCr.set(crId, now);
  return fresh;
}

/** Forget every reported violation (tests; a process start does the same). */
export function resetInvariantReports(): void {
  reportedByCr.clear();
}

// The list port pages by cursor with a hard cap per page; every page is read
// so the sweep never silently stops at the first hundred rows.
const PAGE_SIZE = 100;

// A `failed` row can still have an open workflow (prod CR-12: the row read `failed` while its
// workflow ran on and later wedged), so the workflow sweep asks those too — the ones that failed
// within this window, so years of closed history are not asked every tick.
const FAILED_PROBE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

async function listSweptChangeRequests(): Promise<{
  active: ChangeRequest[];
  recentlyFailed: ChangeRequest[];
}> {
  const service = getChangeRequestService();
  const active: ChangeRequest[] = [];
  const recentlyFailed: ChangeRequest[] = [];
  const failedSince = Date.now() - FAILED_PROBE_WINDOW_MS;
  let cursor: string | undefined;
  do {
    const page = await service.list({ limit: PAGE_SIZE, ...(cursor !== undefined && { cursor }) });
    for (const cr of page.data) {
      // A draft has no workflow yet and a terminal CR's invariants are frozen —
      // re-checking either each tick is noise.
      if (CR_ACTIVE_STATUSES.has(cr.status as CrStatus)) active.push(cr);
      else if (cr.status === 'failed' && cr.updatedAt.getTime() >= failedSince)
        recentlyFailed.push(cr);
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return { active, recentlyFailed };
}

/**
 * Check every active (started, not closed) change request once, and ask each one's workflow
 * whether its task replays (`sweepWorkflowTasks`). Logs each
 * violation not logged before (the report-once latch above) as `invariant.violation`
 * and returns aggregate counts — every violation found, and how many were logged. The CR row
 * carries no correlation id, so the line is stamped with the CR id only — the
 * oracle's detail names the events. Never throws — a per-CR failure is logged
 * and the sweep continues, so one wedged CR can't blind the monitor to the rest.
 */
export async function sweepInvariants(): Promise<InvariantSweepResult> {
  const { active, recentlyFailed } = await listSweptChangeRequests();

  // A CR no longer active is no longer swept: forget what it reported.
  const activeIds = new Set(active.map((cr) => cr.id));
  for (const crId of reportedByCr.keys()) if (!activeIds.has(crId)) reportedByCr.delete(crId);

  let crsWithViolations = 0;
  let violations = 0;
  let reported = 0;
  for (const cr of active) {
    try {
      const found = await checkCrInvariantsForCr(cr.id);
      const fresh = unreported(cr.id, found);
      if (found.length === 0) continue;
      crsWithViolations += 1;
      violations += found.length;
      reported += fresh.length;
      for (const v of fresh) {
        getLogger().error(
          { changeRequestId: cr.id, invariant: v.invariant, detail: v.detail },
          `invariant.violation: ${v.message}`,
        );
      }
    } catch (error) {
      crLogger(cr.id).warn({ err: error }, 'invariant.monitor.cr_failed');
    }
  }
  // Every in-flight CR's workflow — and a recently failed one's, which may still be open — asked
  // whether its task replays (plan developer-loop-speed-and-judge-convergence 7.1). After the
  // invariants, apart from them: one CR's failed check never keeps its workflow from being asked.
  const workflows = await sweepWorkflowTasks([...active, ...recentlyFailed]);
  return {
    scanned: active.length,
    crsWithViolations,
    violations,
    reported,
    workflowsProbed: workflows.probed,
    workflowsStuck: workflows.stuck.length,
  };
}

/**
 * Start the periodic sweep. `intervalMs <= 0` disables it (no-op stop). The timer
 * is unref'd so it never keeps the process alive on shutdown. Mirrors the GitHub
 * reconciler / trace-retention sweep wiring.
 */
export function startInvariantMonitor(intervalMs: number): () => void {
  if (intervalMs <= 0) {
    getLogger().info('invariant.monitor.disabled');
    return () => {
      /* no-op */
    };
  }
  const sweep = startSweep({
    name: 'invariant_monitor',
    intervalMs,
    initial: false,
    overlap: 'allow',
    shutdown: 'drain',
    work: async () => {
      try {
        const r = await sweepInvariants();
        // The summary follows the latch: an error line only when this sweep logged a new one.
        if (r.reported > 0) getLogger().error(r, 'invariant.monitor.violations');
        else if (r.violations > 0) getLogger().debug(r, 'invariant.monitor.known_violations');
        else getLogger().debug(r, 'invariant.monitor.clean');
      } catch (error) {
        noteSweepFailure();
        getLogger().warn({ error }, 'invariant.monitor.failed');
      }
    },
  });
  getLogger().info({ intervalMs }, 'invariant.monitor.started');
  return () => {
    sweep.stop();
  };
}
