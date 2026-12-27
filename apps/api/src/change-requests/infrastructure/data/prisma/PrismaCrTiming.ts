// CrTiming on this stack's database: the reads behind a change request's timing
// report, out of `activity_records`, `agent_turns`, `agent_sessions` and
// `model_requests`. Read-only. Every number made from the rows is
// `buildTimingReport`'s (core/timing/timing-report.ts); this file only reads.
//
// Takes a client so a caller already holding one (cr-test) does not open a
// second connection to the same database mid-run.

import type { PrismaClient } from '@prisma/client';

import { computeAgentName } from '../../../../agent-execution/core/domain/agent-name.js';
import {
  AGENT_ENTRY_SELECT,
  nameAttributes,
} from '../../../../agent-execution/infrastructure/data/prisma/agent-entry-label.js';
import { groupedByRun, runNumbersOf } from '../../../core/domain/run-numbers.js';
import { statusOfCrProjection } from '../../../core/ports/CrStateReader.port.js';
import {
  type CrNumberMatch,
  type CrNumberRow,
  type CrTiming,
  matchOfRows,
} from '../../../core/timing/CrTiming.port.js';
import {
  buildIntakeTiming,
  CR_INTAKE,
  type IntakeTiming,
  intakeIdOfMetadata,
} from '../../../core/timing/intake-timing.js';
import {
  buildTimingReport,
  lastRejectionsOf,
  panelAgentIdsOf,
  type RequestRow,
  type RouteRequest,
  requestWindowOf,
  seededRecordIds,
  type TimingReport,
  toolStatsOf,
} from '../../../core/timing/timing-report.js';
import type { CrTimingView } from '../../../core/timing/view.js';
import { timingAttemptsIn } from './PrismaCrStoreAttempts.js';
import { runPhaseViewOf } from './PrismaCrStoreRuns.js';
import { storedCrProjection, storedCrProjectionsOf } from './stored-cr-projections.js';

export class PrismaCrTiming implements CrTiming {
  constructor(private readonly prisma: PrismaClient) {}

  async view(changeRequestId: string): Promise<CrTimingView | null> {
    const report = await this.report(changeRequestId);
    if (report === null) return null;
    const intakeId = await this.intakeOfChangeRequest(changeRequestId);
    return { report, intake: intakeId === null ? null : await this.intake(intakeId) };
  }

  async findByNumber(crNumber: number): Promise<CrNumberMatch> {
    return matchOfRows(await this.listByNumber(crNumber));
  }

  async listByNumber(crNumber: number, repositoryIds?: readonly string[]): Promise<CrNumberRow[]> {
    const rows = await this.prisma.changeRequest.findMany({
      where: { crNumber, ...(repositoryIds && { repositoryId: { in: [...repositoryIds] } }) },
      select: {
        id: true,
        repositoryId: true,
        crNumber: true,
        title: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
    const progress = await storedCrProjectionsOf(
      this.prisma,
      rows.map(({ id }) => id),
    );
    return rows.map(({ id, ...row }) => ({
      changeRequestId: id,
      ...row,
      status: statusOfCrProjection(id, progress.get(id)),
    }));
  }

  async newestPerRepository(repositoryIds: readonly string[]): Promise<Map<string, number>> {
    if (repositoryIds.length === 0) return new Map();
    const rows = await this.prisma.changeRequest.groupBy({
      by: ['repositoryId'],
      where: { repositoryId: { in: [...repositoryIds] } },
      _max: { crNumber: true },
    });
    const out = new Map<string, number>();
    for (const row of rows) {
      if (row._max.crNumber !== null) out.set(row.repositoryId, row._max.crNumber);
    }
    return out;
  }

  // The intake a CR was made by, from its `metadata.origin`. Null for a CR made any other way.
  private async intakeOfChangeRequest(changeRequestId: string): Promise<string | null> {
    const cr = await this.prisma.changeRequest.findUnique({
      where: { id: changeRequestId },
      select: { metadata: true },
    });
    return intakeIdOfMetadata(cr?.metadata ?? null);
  }

  async intake(intakeId: string): Promise<IntakeTiming | null> {
    const prisma = this.prisma;
    const intake = await prisma.intake.findUnique({
      where: { id: intakeId },
      select: { number: true, workItemRef: true, status: true },
    });
    if (intake === null) return null;
    const owner = { ownerFeature: CR_INTAKE, ownerId: intakeId };
    const [created, sessions, turns, requests] = await Promise.all([
      prisma.intakeChangeRequest.findMany({
        where: { intakeId },
        orderBy: { position: 'asc' },
        select: { key: true, changeRequestId: true },
      }),
      prisma.agentSession.findMany({
        where: owner,
        select: { startedAt: true, endedAt: true, apiCostUsd: true },
      }),
      prisma.agentTurn.count({ where: owner }),
      prisma.modelRequest.findMany({
        where: owner,
        select: { tokensUncachedInput: true, tokensCachedInput: true, tokensOutput: true },
      }),
    ]);
    return buildIntakeTiming({
      intakeId,
      intake,
      changeRequests: created,
      sessions: sessions.map((s) => ({
        ...s,
        apiCostUsd: s.apiCostUsd === null ? null : Number(s.apiCostUsd),
      })),
      turns,
      requests,
    });
  }

  async report(changeRequestId: string): Promise<TimingReport | null> {
    const prisma = this.prisma;
    const crId = changeRequestId;
    const cr = await prisma.changeRequest.findUnique({
      where: { id: crId },
      select: {
        id: true,
        crNumber: true,
        title: true,
      },
    });
    if (!cr) return null;
    const status = statusOfCrProjection(crId, await storedCrProjection(prisma, crId));

    // Every run's records, grouped by run (activity-data-model 5.1): each run's in start order,
    // each labelled with its run's number, never merged into one sequence.
    const [read, runs, phases, turns, sessions, crRequests] = await Promise.all([
      // Through the CR store's adapter (one-cr-store 10.1).
      timingAttemptsIn(prisma, crId),
      // Its runs' numbers and every phase's number, from its CR store document (one-cr-store
      // 6.1, 6.2).
      runPhaseViewOf(prisma, crId).then((view) =>
        (view.runs ?? []).map((run) => ({ id: run.id, number: run.number })),
      ),
      runPhaseViewOf(prisma, crId).then((view) =>
        (view.phases ?? []).map((phase) => ({ id: phase.id, phaseNumber: phase.phaseNumber })),
      ),
      prisma.agentTurn
        .findMany({
          where: { changeRequestId: crId },
          select: {
            activityRecordId: true,
            tokensInput: true,
            tokensOutput: true,
            startedAt: true,
            endedAt: true,
          },
        })
        .then((rows) => rows.filter(hasActivity)),
      prisma.agentSession
        .findMany({
          where: { activityRecord: { changeRequestId: crId } },
          // Its cost and the route evidence the split reads (plan 5.5): the recorded auth mode,
          // else the legacy hints, and the tokens beside it.
          select: {
            id: true,
            activityRecordId: true,
            metadata: true,
            apiCostUsd: true,
            authMode: true,
            provider: true,
            model: true,
            answeredModel: true,
            tokensInput: true,
            tokensOutput: true,
            tokensCachedInput: true,
          },
        })
        .then((rows) => rows.filter(hasActivity)),
      loadRequests(prisma, crId),
    ]);

    const runOf = runNumbersOf(runs);
    const records = groupedByRun(
      read.map(({ runId, ...r }) => ({ ...r, run: runOf(runId) })),
      (r) => r.run,
    );

    // Seeded records carry no requests of their own (a seed copies records, not
    // sessions), but the rule is the same as every total's: out.
    const seededIds = seededRecordIds(records);
    const ownRequests = crRequests.filter((r) => !seededIds.has(r.activityRecordId));
    const routeRequests = await loadRouteRequests(prisma, crId, ownRequests);
    const panelAgents = await panelAgentNames(prisma, panelAgentIdsOf(records));

    // Aggregated in SQL on purpose: `tool_calls` carries every tool input and
    // result summary, which runs to tens of MB on a full CR. Only a count per
    // (activity, tool name) comes back; which names are submits is
    // `isAnySubmitCall`'s to say (`toolStatsOf`), never a list matched here — a
    // Codex `mcp.<server>.<tool>` call counts exactly as the executor counts it.
    const toolNameCounts = await prisma.$queryRaw<
      { activityRecordId: string; name: string | null; calls: bigint; rejected: bigint }[]
    >`
    SELECT t.activity_record_id AS "activityRecordId",
           call.value->>'name' AS "name",
           count(*) AS "calls",
           count(*) FILTER (WHERE call.value->>'isError' = 'true') AS "rejected"
    FROM agent_execution.agent_turns t
    CROSS JOIN LATERAL jsonb_array_elements(t.tool_calls) AS call(value)
    WHERE t.change_request_id = ${crId}::uuid
    GROUP BY t.activity_record_id, call.value->>'name'`;
    const byTools = toolStatsOf(
      toolNameCounts.map((r) => ({
        activityRecordId: r.activityRecordId,
        name: r.name,
        calls: Number(r.calls),
        rejected: Number(r.rejected),
      })),
    );

    // The refusal TEXT of the last rejected submit, per activity — the fallback
    // for rows written before `activity_records.last_rejection` existed. Never
    // the array: one string per (activity, refused tool name) comes back — the
    // last one, by the turn and then by the call's position inside it — and
    // `lastRejectionsOf` keeps the latest of those that `isAnySubmitCall`
    // matches.
    const rejectedCalls = await prisma.$queryRaw<
      {
        activityRecordId: string;
        name: string | null;
        turnIndex: number;
        callIndex: bigint;
        resultSummary: string;
      }[]
    >`
    SELECT DISTINCT ON (t.activity_record_id, call.value->>'name')
           t.activity_record_id AS "activityRecordId",
           call.value->>'name' AS "name",
           t.turn_index AS "turnIndex",
           call.idx AS "callIndex",
           call.value->>'resultSummary' AS "resultSummary"
    FROM agent_execution.agent_turns t
    CROSS JOIN LATERAL jsonb_array_elements(t.tool_calls) WITH ORDINALITY AS call(value, idx)
    WHERE t.change_request_id = ${crId}::uuid
      AND call.value->>'isError' = 'true'
      AND call.value->>'resultSummary' IS NOT NULL
    ORDER BY t.activity_record_id, call.value->>'name', t.turn_index DESC, call.idx DESC`;
    const lastRejections = lastRejectionsOf(
      rejectedCalls.map((r) => ({ ...r, callIndex: Number(r.callIndex) })),
    );

    return buildTimingReport({
      cr: { id: cr.id, crNumber: cr.crNumber, title: cr.title, status },
      records: records.map((r) => ({
        ...r,
        agent:
          r.agent === null
            ? null
            : {
                taskBudgetTokens: r.agent.taskBudgetTokens,
                maxBudgetUsd: r.agent.maxBudgetUsd === null ? null : Number(r.agent.maxBudgetUsd),
              },
      })),
      phases,
      turns,
      // Each record's sessions' `api_cost_usd`, NULL kept as null (#15).
      sessions: sessions.map((s) => ({
        ...s,
        apiCostUsd: s.apiCostUsd === null ? null : Number(s.apiCostUsd),
      })),
      ownRequests,
      routeRequests,
      panelAgents,
      toolStats: byTools,
      lastRejections,
    });
  }
}

// The computed names of the agents panel runs ran on, by id — one read, and
// none for a CR with no panel. Named the way the roster names them.
async function panelAgentNames(
  prisma: PrismaClient,
  ids: readonly string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const agents = await prisma.agent.findMany({
    where: { id: { in: [...ids] } },
    select: {
      id: true,
      type: true,
      harness: true,
      model: true,
      mode: true,
      effort: true,
      fast: true,
      subscriptionFallbacks: true,
      modelEntry: AGENT_ENTRY_SELECT,
    },
  });
  return new Map(agents.map((a) => [a.id, computeAgentName({ ...a, ...nameAttributes(a) })]));
}

// Every row this report reads is a change request's, and a CR's rows always
// name their activity: the tables' CHECKs tie `change_request_id` to
// `activity_record_id`. The columns are nullable only for a feature's runs,
// which have no CR, so this narrows the type and drops nothing a CR recorded.
function hasActivity<T extends { activityRecordId: string | null }>(
  row: T,
): row is T & { activityRecordId: string } {
  return row.activityRecordId !== null;
}

// This CR's `model_requests`. `tool_calls` is a short array of tool NAMES —
// nothing like `agent_turns.tool_calls`, which carries inputs and results.
async function loadRequests(prisma: PrismaClient, crId: string): Promise<RequestRow[]> {
  const rows = await prisma.modelRequest.findMany({
    where: { changeRequestId: crId },
    select: {
      agentSessionId: true,
      activityRecordId: true,
      changeRequestId: true,
      requestIndex: true,
      provider: true,
      tokensUncachedInput: true,
      tokensCachedInput: true,
      tokensOutput: true,
      toolCalls: true,
      retries: true,
      startedAt: true,
      firstTokenAt: true,
      endedAt: true,
      error: true,
      costUsd: true,
      costSource: true,
    },
  });
  return rows.filter(hasActivity).map((r) => ({
    ...r,
    changeRequestId: crId,
    toolCalls: Array.isArray(r.toolCalls)
      ? r.toolCalls.filter((name): name is string => typeof name === 'string')
      : [],
    costUsd: r.costUsd === null ? null : Number(r.costUsd),
  }));
}

// Every OTHER change request's requests on the providers `own` used, in the
// window `own` spans — the rows the same-route overlap and the eviction
// windows are checked against. `(provider, started_at)` is indexed for this.
// A request with no end, or no recorded start (CR-15), is left out: it has no
// interval to overlap with.
async function loadRouteRequests(
  prisma: PrismaClient,
  crId: string,
  own: readonly RequestRow[],
): Promise<RouteRequest[]> {
  const window = requestWindowOf(own);
  if (window === null) return [];
  const { providers, span } = window;
  const rows = await prisma.modelRequest.findMany({
    where: {
      changeRequestId: { not: crId },
      provider: { in: providers },
      startedAt: { not: null, lte: new Date(span.end) },
      endedAt: { gte: new Date(span.start) },
    },
    select: {
      agentSessionId: true,
      changeRequestId: true,
      provider: true,
      tokensCachedInput: true,
      startedAt: true,
      endedAt: true,
    },
  });
  // Other change requests' requests: a feature's run has no CR, and is not one.
  return rows.flatMap((r) =>
    r.changeRequestId === null ? [] : [{ ...r, changeRequestId: r.changeRequestId }],
  );
}
