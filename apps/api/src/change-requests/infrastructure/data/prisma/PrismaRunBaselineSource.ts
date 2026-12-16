// The run baselines' window read (`IRunBaselineSource`, _plans/activity-view-rework/
// implementation-plan.md 5.1) over the CR store documents' runs (`cr.doc->'runs'`, one-cr-store
// 6.1: each run with its steps and rounds), the placement columns of `activity_records`,
// `agent_sessions` and `model_requests`: four queries whatever the window holds — the runs with
// their trees, then their records, then their sessions and requests side by side, keyed by the
// records' ids — never one per record. The CR tables are read through the CR store's adapter.

import type { PrismaClient } from '@prisma/client';
import { crViewRunSchema } from '@rogo/api-schemas';

import type { IRunBaselineSource } from '../../../core/ports/RunBaselineSource.port.js';
import type { RunBaselineWindow } from '../../../core/run-history/baselines.js';
import { attemptsOfRunsIn } from './PrismaCrStoreAttempts.js';
import { runsStartedBetweenIn } from './PrismaCrStoreRuns.js';

function usdOf(value: { toNumber(): number } | number | null): number | null {
  if (value === null) return null;
  return typeof value === 'number' ? value : value.toNumber();
}

export class PrismaRunBaselineSource implements IRunBaselineSource {
  constructor(private readonly prisma: PrismaClient) {}

  async runsStartedBetween(from: Date, to: Date): Promise<RunBaselineWindow> {
    // A run started in the window, ended or of a completed change request.
    const rows = await runsStartedBetweenIn(this.prisma, from, to);
    const trees = rows.map((row) => ({
      changeRequestId: row.changeRequestId,
      run: crViewRunSchema.parse(row.run),
    }));
    const runs = trees.map(({ changeRequestId, run }) => ({
      id: run.id,
      changeRequestId,
      number: run.number,
      startedAt: new Date(run.startedAt),
      endedAt: run.endedAt === null ? null : new Date(run.endedAt),
    }));
    if (runs.length === 0) {
      return { runs: [], steps: [], rounds: [], records: [], sessions: [], requests: [] };
    }
    const runIds = runs.map((run) => run.id);
    const steps = trees.flatMap(({ run }) =>
      run.steps.map((step) => ({
        id: step.id,
        runId: run.id,
        parentRoundId: step.parentRoundId,
        stepKey: step.stepKey,
        stepIndex: step.stepIndex,
        kind: step.kind,
      })),
    );
    const rounds = trees.flatMap(({ run }) =>
      run.steps.flatMap((step) =>
        step.rounds.map((round) => ({ id: round.id, runStepId: step.id, runId: run.id })),
      ),
    );
    // The runs' attempts through the CR store's adapter (one-cr-store 10.1), then their sessions
    // and requests by attempt id.
    const records = await attemptsOfRunsIn(this.prisma, runIds);
    const recordIds = records.map((record) => record.id);
    const [sessions, requests] = await Promise.all([
      this.prisma.agentSession.findMany({
        where: { activityRecordId: { in: recordIds } },
        // What each session's charged/estimated split is read from (CR-17).
        select: {
          id: true,
          activityRecordId: true,
          apiCostUsd: true,
          authMode: true,
          metadata: true,
          provider: true,
          model: true,
          answeredModel: true,
          tokensInput: true,
          tokensOutput: true,
          tokensCachedInput: true,
        },
      }),
      this.prisma.modelRequest.findMany({
        where: { activityRecordId: { in: recordIds } },
        select: {
          activityRecordId: true,
          agentSessionId: true,
          costUsd: true,
          costSource: true,
          tokensCachedInput: true,
        },
      }),
    ]);
    return {
      runs,
      steps,
      rounds,
      records,
      // Nulls stay null: no auth mode is a legacy row, no cached count is unknown.
      sessions: sessions.map((row) => ({ ...row, apiCostUsd: usdOf(row.apiCostUsd) })),
      requests: requests.map((row) => ({
        activityRecordId: row.activityRecordId,
        agentSessionId: row.agentSessionId,
        costUsd: usdOf(row.costUsd),
        costSource: row.costSource,
        tokensCachedInput: row.tokensCachedInput,
      })),
    };
  }
}
