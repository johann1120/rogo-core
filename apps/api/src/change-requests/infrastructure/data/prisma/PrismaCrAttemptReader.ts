// CrAttemptReader on this stack's database: one activity record's attempt — its status, cause
// chain and submit counts from `activity_records`, its `agent_sessions` rows and its
// `agent_turns` (_plans/cr-diagnosis-finds-the-cause.md 2.2-2.3). Read-only; `attempt.ts` makes
// every number. Tool calls are counted per name in SQL, as `PrismaCrTiming` counts them, so the
// arrays never leave the database.

import type { PrismaClient } from '@prisma/client';

import type {
  CrAttemptRead,
  CrAttemptReader,
} from '../../../core/agent-interface/CrAttemptReader.port.js';
import { diagnosedAttemptIn } from './PrismaCrStoreAttempts.js';

export class PrismaCrAttemptReader implements CrAttemptReader {
  constructor(private readonly prisma: PrismaClient) {}

  async read(activityRecordId: string): Promise<CrAttemptRead | null> {
    const prisma = this.prisma;
    // The attempt through the CR store's adapter (one-cr-store 10.1).
    const record = await diagnosedAttemptIn(prisma, activityRecordId);
    if (record === null) return null;
    const [sessions, turnsRecorded, toolCalls] = await Promise.all([
      prisma.agentSession.findMany({
        where: { activityRecordId },
        orderBy: { startedAt: 'asc' },
        select: {
          harness: true,
          model: true,
          answeredModel: true,
          stopReason: true,
          numTurns: true,
          apiCostUsd: true,
          startedAt: true,
        },
      }),
      prisma.agentTurn.count({ where: { activityRecordId } }),
      prisma.$queryRaw<{ name: string | null; calls: bigint; rejected: bigint }[]>`
        SELECT call.value->>'name' AS "name",
               count(*) AS "calls",
               count(*) FILTER (WHERE call.value->>'isError' = 'true') AS "rejected"
        FROM agent_execution.agent_turns t
        CROSS JOIN LATERAL jsonb_array_elements(t.tool_calls) AS call(value)
        WHERE t.activity_record_id = ${activityRecordId}::uuid
        GROUP BY call.value->>'name'`,
    ]);
    return {
      activityRecordId: record.id,
      status: record.status,
      errorDetail: record.errorDetail,
      submitAttempts: record.submitAttempts,
      submitRejections: Array.isArray(record.submitRejections)
        ? record.submitRejections.length
        : null,
      sessions: sessions.map((s) => ({
        harness: s.harness,
        model: s.answeredModel ?? s.model,
        stopReason: s.stopReason,
        numTurns: s.numTurns,
        costUsd: s.apiCostUsd === null ? null : Number(s.apiCostUsd),
        startedAt: s.startedAt,
      })),
      turnsRecorded,
      toolCalls: toolCalls.map((row) => ({
        activityRecordId,
        name: row.name,
        calls: Number(row.calls),
        rejected: Number(row.rejected),
      })),
    };
  }
}
