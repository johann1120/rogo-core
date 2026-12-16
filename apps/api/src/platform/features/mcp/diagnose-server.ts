// B1 — the Rogo Diagnose MCP server. A small stdio Model Context Protocol server
// an AI assistant registers (e.g. `claude mcp add rogo-diagnose -- pnpm --filter
// @rogo/api exec tsx src/platform/features/mcp/diagnose-server.ts`) so it can answer "why is CR-X
// stuck?" in ONE tool call instead of stitching `pnpm logs corr`, /snapshot, the
// Temporal UI, and the bridge state by hand.
//
// This is a SIBLING process, not part of the API runtime — so it is an HTTP +
// Loki CLIENT of the very endpoints Phase 2 just built (snapshot, B4 session
// read model, B5 workflow-status, D4 diagnostics), never an importer of the
// in-process registries. Every tool returns STRUCTURED JSON, not prose, so the
// AI gets data it can act on.
//
// Config is read directly from env (NOT ../env.js — that validates a full server
// env this sidecar doesn't have): ROGO_API_URL, LOKI_URL, optional ROGO_API_TOKEN.
// Read-only. The API it calls is gated by the standard /api auth (AUTH_BYPASS in
// dev); E1 will add healthAuth + redaction before any customer-facing use.

// The SDK's `./*` export maps the .js subpath to dist/esm/*; the node-plugin
// resolver mis-probes it as .ts (resolves fine for TS typecheck + at runtime).
// eslint-disable-next-line n/no-missing-import
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
// eslint-disable-next-line n/no-missing-import
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { isTerminalCrStatus } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

const API = process.env['ROGO_API_URL'] ?? 'http://localhost:4500';
const LOKI = process.env['LOKI_URL'] ?? 'http://localhost:3501';
const API_TOKEN = process.env['ROGO_API_TOKEN'];

function authHeaders(): Record<string, string> {
  return API_TOKEN ? { authorization: `Bearer ${API_TOKEN}` } : {};
}

// GET an API endpoint, returning parsed JSON or a structured error (never throws
// — a half-up system should still yield a partial bundle, not a dead tool call).
async function apiGet(path: string): Promise<unknown> {
  try {
    const res = await fetch(`${API}${path}`, { headers: authHeaders() });
    if (!res.ok) return { error: `${String(res.status)} ${res.statusText}`, path };
    return await res.json();
  } catch (error) {
    return { error: errorMessage(error), path };
  }
}

// Milliseconds in one unit of a Loki duration suffix.
function unitMs(unit: string): number {
  if (unit === 's') return 1000;
  if (unit === 'm') return 60_000;
  if (unit === 'h') return 3_600_000;
  return 86_400_000; // 'd'
}

// Parse a Loki duration (30s/15m/1h/24h/2d) to ms.
function durationMs(raw: string): number {
  const m = /^(\d+)([smhd])$/.exec(raw);
  if (!m) return 3_600_000;
  return Number(m[1]) * unitMs(m[2] ?? 'h');
}

interface LokiLine {
  ts: string;
  service: string;
  level: string;
  line: string;
}

// Ascending compare for nanosecond bigint timestamps.
function byTsAsc(a: { tsNs: bigint }, b: { tsNs: bigint }): number {
  if (a.tsNs < b.tsNs) return -1;
  if (a.tsNs > b.tsNs) return 1;
  return 0;
}

// Wrap the same Loki query_range `pnpm logs` uses — every line carrying a
// correlationId label, oldest first.
async function lokiCorrelated(correlationId: string, since: string): Promise<LokiLine[]> {
  try {
    const startNs = String((Date.now() - durationMs(since)) * 1_000_000);
    const url = new URL(`${LOKI}/loki/api/v1/query_range`);
    url.searchParams.set('query', `{stack="rogo",correlationId="${correlationId}"}`);
    url.searchParams.set('start', startNs);
    url.searchParams.set('limit', '500');
    url.searchParams.set('direction', 'FORWARD');
    const res = await fetch(url);
    if (!res.ok) return [];
    const body = (await res.json()) as {
      data?: { result?: { stream: Record<string, string>; values: [string, string][] }[] };
    };
    const lines: { tsNs: bigint; entry: LokiLine }[] = [];
    for (const s of body.data?.result ?? []) {
      const service = s.stream['service'] ?? s.stream['container'] ?? '?';
      const level = s.stream['level'] ?? '';
      for (const [tsNs, line] of s.values) {
        lines.push({
          tsNs: BigInt(tsNs),
          entry: {
            ts: new Date(Number(BigInt(tsNs) / 1_000_000n)).toISOString(),
            service,
            level,
            line,
          },
        });
      }
    }
    lines.sort(byTsAsc);
    return lines.map((l) => l.entry);
  } catch (error) {
    // stdout is the MCP channel: the failure goes to stderr, and the answer has no lines.
    process.stderr.write(`rogo-diagnose: Loki read failed: ${String(error)}\n`);
    return [];
  }
}

// Recursively collect every `correlationId` string in an arbitrary JSON value —
// the read-time fan-out key (same approach as `logs.sh diagnose`).
function collectCorrelationIds(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const v of value) collectCorrelationIds(v, into);
  } else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (k === 'correlationId' && typeof v === 'string' && v !== '') into.add(v);
      else collectCorrelationIds(v, into);
    }
  }
}

// ── tool implementations ────────────────────────────────────────────────────

async function diagnoseCr(crId: string, since: string): Promise<unknown> {
  const [snapshot, workflowStatus, diagnostics, invariants] = await Promise.all([
    apiGet(`/api/change-requests/${crId}/snapshot`),
    apiGet(`/api/change-requests/${crId}/workflow-status`),
    apiGet('/api/diagnostics'),
    // J4 — read-model consistency check for this CR.
    apiGet(`/api/debug/invariants/${crId}`),
  ]);

  const cids = new Set<string>();
  collectCorrelationIds(snapshot, cids);
  // Array (not a keyed object) so an untrusted correlationId can't be an object-
  // injection sink, and the AI gets a stable ordered list.
  const logs: { correlationId: string; lines: LokiLine[] }[] = [];
  for (const cid of cids) {
    logs.push({ correlationId: cid, lines: await lokiCorrelated(cid, since) });
  }

  return {
    crId,
    snapshot,
    workflowStatus,
    diagnostics,
    invariants,
    correlationIds: [...cids],
    logs,
  };
}

async function listStuckCrs(staleMinutes: number): Promise<unknown> {
  const list = (await apiGet('/api/change-requests?limit=100')) as {
    data?: { id: string; status: string }[];
  };
  const crs = list.data ?? [];
  const cutoff = Date.now() - staleMinutes * 60_000;
  const stuck: {
    id: string;
    status: string;
    lastEventAt: string | null;
    ageMinutes: number | null;
  }[] = [];

  for (const cr of crs) {
    // Closed, or never started: nothing can be stuck.
    if (isTerminalCrStatus(cr.status) || cr.status === 'draft') continue;
    // Pull the most recent event for this CR over a generous window.
    const sinceIso = new Date(Date.now() - 24 * 3_600_000).toISOString();
    const events = (await apiGet(
      `/api/change-requests/${cr.id}/events?since=${encodeURIComponent(sinceIso)}`,
    )) as { data?: { occurredAt: string }[] };
    const rows = events.data ?? [];
    const last = rows.length > 0 ? rows.at(-1) : undefined;
    const lastAt = last ? Date.parse(last.occurredAt) : Number.NaN;
    if (Number.isNaN(lastAt) || lastAt < cutoff) {
      stuck.push({
        id: cr.id,
        status: cr.status,
        lastEventAt: Number.isNaN(lastAt) ? null : new Date(lastAt).toISOString(),
        ageMinutes: Number.isNaN(lastAt) ? null : Math.round((Date.now() - lastAt) / 60_000),
      });
    }
  }
  return { staleMinutes, stuckCount: stuck.length, stuck };
}

function jsonResult(value: unknown): { content: { type: 'text'; text: string }[] } {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
}

function buildServer(): McpServer {
  const server = new McpServer({ name: 'rogo-diagnose', version: '0.1.0' });

  server.registerTool(
    'diagnose_cr',
    {
      description:
        "Full incident bundle for a change request: its snapshot read model, the live Temporal workflow status (getStatus + getProgress), the system diagnostics (open sessions, attached relays, cap headroom), and the correlated Loki logs for every correlationId the CR touches. The one-call 'why is CR-X stuck?' tool.",
      inputSchema: {
        crId: z.string().describe('the change request id (uuid)'),
        since: z
          .string()
          .optional()
          .describe('Loki lookback window, e.g. 15m, 1h, 24h (default 1h)'),
      },
    },
    async ({ crId, since }) => jsonResult(await diagnoseCr(crId, since ?? '1h')),
  );

  server.registerTool(
    'get_correlated_logs',
    {
      description:
        'Every Loki log line carrying a given correlationId, interleaved oldest-first. The raw end-to-end trace for one request/session.',
      inputSchema: {
        correlationId: z.string().describe('the correlationId to trace'),
        since: z.string().optional().describe('lookback window, e.g. 15m, 1h (default 1h)'),
      },
    },
    async ({ correlationId, since }) =>
      jsonResult({ correlationId, lines: await lokiCorrelated(correlationId, since ?? '1h') }),
  );

  server.registerTool(
    'tail_session',
    {
      description:
        "An interactive agent session's read model (folded state + buffered events) for a ticket on a CR, without a live socket — what the agent is doing and any pending permission requests.",
      inputSchema: {
        crId: z.string().describe('the change request id the ticket belongs to'),
        ticketId: z.string().describe('the interactive ticket id'),
      },
    },
    async ({ crId, ticketId }) =>
      jsonResult(await apiGet(`/api/change-requests/${crId}/tickets/${ticketId}/session/snapshot`)),
  );

  server.registerTool(
    'triage_cr',
    {
      description:
        "K1 on-call triage: the read-only VERDICT for a change request — severity, suspected component, and advice — plus the typed evidence bundle it reasoned over (event log, workflow status, invariants, staleness, error-log counts). Use this to get an opinion ('why is CR-X stuck, how bad is it?'), where diagnose_cr gives you the raw bundle. Triage never acts.",
      inputSchema: {
        crId: z.string().describe('the change request id (uuid)'),
      },
    },
    async ({ crId }) => jsonResult(await apiGet(`/api/debug/triage/${crId}`)),
  );

  server.registerTool(
    'list_stuck_crs',
    {
      description:
        'Non-terminal change requests whose most recent event is older than `staleMinutes` (or which have no recent events) — the likely-stuck workflows to look at first.',
      inputSchema: {
        staleMinutes: z
          .number()
          .optional()
          .describe('flag CRs with no event newer than this many minutes (default 30)'),
      },
    },
    async ({ staleMinutes }) => jsonResult(await listStuckCrs(staleMinutes ?? 30)),
  );

  return server;
}

try {
  const server = buildServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stdout is the MCP channel — log readiness to stderr only.
  process.stderr.write(`rogo-diagnose MCP server ready (API=${API}, LOKI=${LOKI})\n`);
} catch (error) {
  process.stderr.write(`rogo-diagnose failed to start: ${String(error)}\n`);
  process.exit(1);
}
