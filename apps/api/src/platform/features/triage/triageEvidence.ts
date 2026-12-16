// K1 — the typed EVIDENCE bundle for the on-call triage agent. On an "alert"
// (an operator or K4 handing over a CR id), this gathers everything known about
// one CR across the three telemetry spines through the SAME existing ports the
// rest of the platform uses — never freeform shell:
//   • Redis Streams event log  → IEventLogRepository.findByCrSince
//   • Temporal workflow         → B5 workflowStatus (getStatus + getProgress)
//   • Loki logs                 → best-effort HTTP slice by correlationId
//   • read models               → snapshot, J4 invariant oracle
//
// The bundle is DETERMINISTIC and pure-of-LLM: it is pre-fetched typed evidence,
// exactly the "typed retrieval surface keeps agents on-thread" the ideas doc
// calls for. The LLM verdict (triageVerdict.ts) reasons OVER this bundle; it does
// not drive the retrieval. Read-only throughout.

import { isTerminalCrStatus } from '@rogo/api-schemas';
import { workflowIdFor } from '../../../change-requests/core/domain/workflow-id.js';
import { getCrSnapshotService } from '../../../change-requests/core/ports/CrSnapshotService.port.js';
import {
  type WorkflowStatusResult,
  workflowStatus,
} from '../../../change-requests/features/control.js';
import { env } from '../../../env.js';
import { getEventLogRepository } from '../../../shared/core/ports/EventLogRepository.port.js';
import type { InvariantViolation } from '../../core/domain/invariants.js';
import { checkCrInvariantsForCr } from '../invariants/invariantOracle.js';

// The whole event log for one CR — a CR's lifetime event count is small
// (hundreds), so one read is fine (same bound the invariant oracle uses).
const EPOCH = new Date(0);
const MAX_EVENTS = 100_000;
const SAMPLE_ERROR_CAP = 20;

// Parked — legitimately waiting (on a human, or paused). NOT stuck.
const PARKED_STATUSES = new Set(['blocked', 'paused']);

// The log-spine slice. Logs are best-effort ENRICHMENT: the durable event log +
// workflow status are the core evidence, so an unreachable/unconfigured Loki
// yields `available:false` with a reason — never a silent empty default that
// reads as "no errors".
export interface TriageLogSlice {
  available: boolean;
  note?: string;
  correlationIds: string[];
  lineCount: number;
  errorLineCount: number;
  sampleErrors: string[];
}

// A log fetcher is injected so the gatherer is unit-testable without Loki. The
// default (defaultLogFetcher) reads env.LOKI_URL; tests pass a stub.
export type LogFetcher = (correlationIds: string[]) => Promise<TriageLogSlice>;

export interface TriageEvidence {
  crId: string;
  gatheredAt: string;
  snapshot: {
    present: boolean;
    status: string | null;
    crNumber: number | null;
    phaseCount: number;
    openTicketCount: number;
    workflowId: string | null;
  };
  workflow: WorkflowStatusResult;
  eventLog: {
    count: number;
    firstEventAt: string | null;
    lastEventAt: string | null;
    lastEventType: string | null;
    transitions: { from: string; to: string }[];
    terminalEvents: string[];
    correlationIds: string[];
  };
  invariants: { ok: boolean; violations: InvariantViolation[] };
  // Silent past the budget (no event for TRIAGE_STALE_THRESHOLD_MS) while
  // neither terminal nor parked.
  staleness: {
    stale: boolean;
    stalenessMs: number | null;
  };
  logs: TriageLogSlice;
}

const TERMINAL_EVENTS = new Set([
  'cr.workflow.completed',
  'cr.workflow.failed',
  'cr.workflow.cancelled',
]);

/**
 * Gather the full typed evidence bundle for one CR. `workflowStatus` performs the
 * existence check (throws a structured notFound for an unknown CR) so callers get
 * one authoritative 404 gate. Never enriches with a live LLM — that is the
 * verdict's job, over this bundle.
 */
export async function gatherTriageEvidence(
  crId: string,
  logFetcher: LogFetcher = defaultLogFetcher,
): Promise<TriageEvidence> {
  // Existence gate + the Temporal spine in one call (throws notFound if absent).
  const workflow = await workflowStatus(crId);

  const [snapshot, rows, invariantViolations] = await Promise.all([
    getCrSnapshotService().getSnapshot(
      crId,
      null /* no viewer — a machine read, not somebody's browser */,
    ),
    getEventLogRepository().findByCrSince(crId, EPOCH, MAX_EVENTS),
    checkCrInvariantsForCr(crId),
  ]);

  const sorted = rows.toSorted((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  const transitions: { from: string; to: string }[] = [];
  const correlationIds = new Set<string>();
  const terminalEvents: string[] = [];
  for (const r of sorted) {
    if (r.correlationId) correlationIds.add(r.correlationId);
    if (TERMINAL_EVENTS.has(r.eventType)) terminalEvents.push(r.eventType);
    if (r.eventType === 'cr.state.changed') {
      const from = r.eventData['fromStatus'];
      const to = r.eventData['toStatus'];
      if (typeof from === 'string' && typeof to === 'string') transitions.push({ from, to });
    }
  }
  const first = sorted[0];
  const last = sorted.at(-1);

  const nowMs = Date.now();
  const status = snapshot?.changeRequest.status ?? null;
  const stalenessMs = last ? Math.max(0, nowMs - last.occurredAt.getTime()) : null;
  const stale =
    stalenessMs !== null &&
    status !== null &&
    !isTerminalCrStatus(status) &&
    !PARKED_STATUSES.has(status) &&
    stalenessMs > env.TRIAGE_STALE_THRESHOLD_MS;

  return {
    crId,
    gatheredAt: new Date(nowMs).toISOString(),
    snapshot: {
      present: snapshot !== null,
      status,
      crNumber: snapshot?.changeRequest.crNumber ?? null,
      phaseCount: snapshot?.phases.length ?? 0,
      openTicketCount: snapshot?.openTickets.length ?? 0,
      workflowId:
        snapshot === null || snapshot.changeRequest.status === 'draft'
          ? null
          : workflowIdFor(snapshot.changeRequest.id),
    },
    workflow,
    eventLog: {
      count: sorted.length,
      firstEventAt: first?.occurredAt.toISOString() ?? null,
      lastEventAt: last?.occurredAt.toISOString() ?? null,
      lastEventType: last?.eventType ?? null,
      transitions,
      terminalEvents,
      correlationIds: [...correlationIds],
    },
    invariants: { ok: invariantViolations.length === 0, violations: invariantViolations },
    staleness: { stale, stalenessMs },
    logs: await logFetcher([...correlationIds]),
  };
}

// The "no logs" slice, with a reason. Keeps the three early-outs (unset URL,
// empty ids, query failure) to one shape so defaultLogFetcher stays flat.
function unavailableLogs(correlationIds: string[], note: string): TriageLogSlice {
  return {
    available: false,
    note,
    correlationIds,
    lineCount: 0,
    errorLineCount: 0,
    sampleErrors: [],
  };
}

interface LokiBody {
  data?: { result?: { stream: Record<string, string>; values: [string, string][] }[] };
}

// Count the lines + error-level lines in a Loki query_range response body, with a
// capped sample of the error lines. Extracted so the fetcher stays simple.
function summarizeLokiBody(body: LokiBody): {
  lineCount: number;
  errorLineCount: number;
  sampleErrors: string[];
} {
  let lineCount = 0;
  let errorLineCount = 0;
  const sampleErrors: string[] = [];
  for (const s of body.data?.result ?? []) {
    const isError = s.stream['level'] === 'error' || s.stream['level'] === 'fatal';
    for (const [, line] of s.values) {
      lineCount += 1;
      if (!isError) continue;
      errorLineCount += 1;
      if (sampleErrors.length < SAMPLE_ERROR_CAP) sampleErrors.push(line);
    }
  }
  return { lineCount, errorLineCount, sampleErrors };
}

// Default Loki fetcher. Best-effort: an unset LOKI_URL or any query failure
// returns `available:false` with the reason, never throws (a half-up telemetry
// stack must still yield the rest of the bundle). Pulls every line carrying one
// of the CR's correlationIds and counts the error-level ones.
async function defaultLogFetcher(correlationIds: string[]): Promise<TriageLogSlice> {
  if (!env.LOKI_URL) {
    return unavailableLogs(correlationIds, 'LOKI_URL not configured — log-spine evidence skipped');
  }
  if (correlationIds.length === 0) {
    return { available: true, correlationIds, lineCount: 0, errorLineCount: 0, sampleErrors: [] };
  }
  try {
    // One query for all of the CR's correlationIds (LogQL regex alternation).
    const startNs = String((Date.now() - 24 * 3_600_000) * 1_000_000);
    const idAlternation = correlationIds.map((id) => escapeLogQL(id)).join('|');
    const url = new URL(`${env.LOKI_URL}/loki/api/v1/query_range`);
    url.searchParams.set('query', `{stack="rogo"} | correlationId=~\`${idAlternation}\``);
    url.searchParams.set('start', startNs);
    url.searchParams.set('limit', '2000');
    url.searchParams.set('direction', 'BACKWARD');
    const res = await fetch(url);
    if (!res.ok) {
      return unavailableLogs(
        correlationIds,
        `Loki query failed: ${String(res.status)} ${res.statusText}`,
      );
    }
    const summary = summarizeLokiBody((await res.json()) as LokiBody);
    return { available: true, correlationIds, ...summary };
  } catch (error) {
    return unavailableLogs(
      correlationIds,
      `Loki unreachable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

// A correlationId is a minted uuid/token, but escape LogQL regex metachars
// defensively so an untrusted value can never break out of the alternation.
function escapeLogQL(id: string): string {
  return id.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}
