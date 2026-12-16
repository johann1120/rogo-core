// One record's complete cost for the snapshot's run tree (_plans/activity-data-model.md, 5.4):
// every agent session of every attempt the record filed and every model request they made. Each
// session is split into charged and estimated by its own route (`sessionCostOf`, CR-17 D1) — the
// rule the run baselines and run.numbers@2 call too — and its requests join it by their session
// id, never by the record. Kept apart from `snapshot.ts` because the timing report reads that
// file; the shared Prisma and in-memory snapshot services both call it. The timing report's
// per-activity rule (`activityCostOf`) splits each session through the same `sessionCostOf`
// (tokens-and-cost-everywhere 5.5), reading its sessions with `costSessionOf` below.

import { asOneRecord } from '@rogo/api-schemas';

import { roundUsd } from '../../../models/core/domain/request-cost.js';
import {
  type CostedRequest,
  type CostedSession,
  type SessionCost,
  sessionCostOf,
} from '../../../models/core/domain/session-cost.js';
import { usageSummaryOf } from '../../../models/core/domain/usage-summary.js';
import {
  type ActivitySessionStats,
  isOpenRecordStatus,
  type RecordCost,
  type SessionProvenance,
} from './snapshot.js';

export interface CostSession extends CostedSession {
  id: string;
}

export interface CostRequest {
  // The session the request belongs to; null when the row names none (incomplete evidence: it
  // counts in its record's requests and adds to no session's split).
  agentSessionId: string | null;
  costUsd: number | null;
  costSource: string | null;
  tokensCachedInput: number | null;
}

// What a session row holds that its cost is read from — an `agent_sessions` row as Prisma or the
// in-memory store returns it.
export interface SessionCostRow {
  id: string;
  apiCostUsd: number | null;
  authMode?: string | null;
  metadata: unknown;
  provider?: string | null;
  model: string | null;
  answeredModel?: string | null;
  tokensInput: number;
  tokensOutput: number;
  tokensCachedInput?: number | null;
}

// The session's cost inputs from its row: the recorded auth mode, and the legacy route hints
// (`metadata.subscription`, the provider, the model that answered) a row from before it falls
// back on — the same hints the run audit's reads take.
export function costSessionOf(row: SessionCostRow): CostSession {
  return {
    id: row.id,
    apiCostUsd: row.apiCostUsd,
    authMode: row.authMode ?? null,
    hasSubscriptionLink: hasSubscriptionLink(row.metadata),
    provider: row.provider ?? null,
    model: row.answeredModel ?? row.model,
    tokensInput: row.tokensInput,
    tokensOutput: row.tokensOutput,
    tokensCachedInput: row.tokensCachedInput ?? null,
  };
}

function hasSubscriptionLink(metadata: unknown): boolean {
  if (typeof metadata !== 'object' || metadata === null) return false;
  const link: unknown = new Map(Object.entries(metadata)).get('subscription');
  return typeof link === 'object' && link !== null;
}

// How a session's amount was arrived at, for the footer that shows it.
export function provenanceOf(cost: SessionCost): SessionProvenance {
  if (cost.usd === null) return 'unpriced';
  if (cost.usd === 0) return 'free';
  if (cost.chargedUsd > 0 && cost.estimatedUsd > 0) return 'mixed';
  return cost.estimatedUsd > 0 ? 'estimated' : 'charged';
}

// What the footer shows beside the one session it already picked: its cached tokens, how its
// amount was arrived at, and its one-session usage — all from one `sessionCostOf` over that session
// and its own requests, so the tokens and the split are the amount's. The Prisma and in-memory
// snapshot services both call it.
export function footerStatsOf(
  session: CostSession,
  requests: readonly CostedRequest[],
  running: boolean,
): Pick<ActivitySessionStats, 'tokensCachedInput' | 'provenance' | 'usage'> {
  const cost = sessionCostOf(session, requests);
  return {
    tokensCachedInput: cost.tokens.cached,
    provenance: provenanceOf(cost),
    usage: usageSummaryOf([cost], running),
  };
}

// Each session's own requests, by its id.
export function requestsBySession<T extends { agentSessionId: string | null }>(
  requests: readonly T[],
): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const request of requests) {
    if (request.agentSessionId === null) continue;
    const list = out.get(request.agentSessionId);
    if (list === undefined) out.set(request.agentSessionId, [request]);
    else list.push(request);
  }
  return out;
}

// Null when the record filed no session (a system step, a seeded record).
function recordCostOf(
  record: { status: string },
  sessions: readonly CostSession[],
  requests: readonly CostRequest[],
): RecordCost | null {
  if (sessions.length === 0) return null;
  const bySession = requestsBySession(requests);
  let usd: number | null = 0;
  let chargedUsd = 0;
  let estimatedUsd = 0;
  let knownUsd = 0;
  const tokens = { in: 0, cached: 0, out: 0 };
  let unknownCachedSessions = 0;
  const costs: SessionCost[] = [];
  for (const session of sessions) {
    const cost = sessionCostOf(session, bySession.get(session.id) ?? []);
    costs.push(cost);
    usd = cost.usd === null || usd === null ? null : usd + cost.usd;
    // The split of what is known: a priced session's whole total, an unpriced one's priced
    // requests, each by its route.
    knownUsd += cost.knownUsd;
    estimatedUsd += cost.knownEstimatedUsd;
    chargedUsd += cost.knownUsd - cost.knownEstimatedUsd;
    tokens.in += cost.tokens.in;
    tokens.out += cost.tokens.out;
    if (cost.tokens.cached === null) unknownCachedSessions += 1;
    else tokens.cached += cost.tokens.cached;
  }
  return {
    usd: usd === null ? null : roundUsd(usd),
    unpriced: usd === null,
    chargedUsd: roundUsd(chargedUsd),
    estimatedUsd: roundUsd(estimatedUsd),
    knownUsd: roundUsd(knownUsd),
    sessions: sessions.length,
    unpricedSessions: sessions.filter((s) => s.apiCostUsd === null).length,
    // Every request the record names, its session known or not.
    requests: requests.length,
    unpricedRequests: requests.filter((r) => r.costUsd === null).length,
    partial: isOpenRecordStatus(record.status),
    tokens,
    unknownCachedSessions,
    usage: asOneRecord(usageSummaryOf(costs, isOpenRecordStatus(record.status))),
  };
}

// Every record's cost by its id, from the change request's sessions and requests (each naming
// its record). Records with no session are left out.
export function recordCostsOf(
  records: readonly { id: string; status: string }[],
  sessions: readonly (CostSession & { activityRecordId: string | null })[],
  requests: readonly (CostRequest & { activityRecordId: string | null })[],
): Map<string, RecordCost> {
  const sessionsOf = byRecord(sessions);
  const requestsOf = byRecord(requests);
  const out = new Map<string, RecordCost>();
  for (const record of records) {
    const cost = recordCostOf(
      record,
      sessionsOf.get(record.id) ?? [],
      requestsOf.get(record.id) ?? [],
    );
    if (cost !== null) out.set(record.id, cost);
  }
  return out;
}

function byRecord<T extends { activityRecordId: string | null }>(
  rows: readonly T[],
): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    if (row.activityRecordId === null) continue;
    const list = out.get(row.activityRecordId);
    if (list === undefined) out.set(row.activityRecordId, [row]);
    else list.push(row);
  }
  return out;
}
