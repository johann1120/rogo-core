// An in-memory `IRunBaselineSource` for specs: a spec adds runs (with their change request's
// status), steps, rounds, records, sessions and requests; `runsStartedBetween` keeps the runs the
// Prisma adapter would — started in the window, and ended or of a completed change request — and
// the rows below them.

import type {
  BaselineRecord,
  BaselineRequest,
  BaselineRound,
  BaselineRun,
  BaselineSession,
  BaselineStep,
  RunBaselineWindow,
} from '../../run-history/baselines.js';
import type { IRunBaselineSource } from '../RunBaselineSource.port.js';

export class FakeRunBaselineSource implements IRunBaselineSource {
  readonly runs: BaselineRun[] = [];
  readonly steps: BaselineStep[] = [];
  readonly rounds: BaselineRound[] = [];
  readonly records: BaselineRecord[] = [];
  readonly sessions: BaselineSession[] = [];
  readonly requests: BaselineRequest[] = [];
  // `change_requests.status`, by change request.
  readonly crStatus = new Map<string, string>();
  // How many times it was read.
  reads = 0;

  runsStartedBetween(from: Date, to: Date): Promise<RunBaselineWindow> {
    this.reads += 1;
    const runs = this.runs.filter(
      (run) =>
        run.startedAt.getTime() >= from.getTime() &&
        run.startedAt.getTime() <= to.getTime() &&
        (run.endedAt !== null || this.crStatus.get(run.changeRequestId) === 'completed'),
    );
    const runIds = new Set(runs.map((run) => run.id));
    const records = this.records.filter((r) => r.runId !== null && runIds.has(r.runId));
    const recordIds = new Set(records.map((r) => r.id));
    const ofRecords = <T extends { activityRecordId: string | null }>(rows: readonly T[]): T[] =>
      rows
        .filter((row) => row.activityRecordId !== null && recordIds.has(row.activityRecordId))
        .map((row) => ({ ...row }));
    return Promise.resolve({
      runs: runs.map((run) => ({ ...run })),
      steps: this.steps.filter((s) => runIds.has(s.runId)).map((s) => ({ ...s })),
      rounds: this.rounds.filter((r) => runIds.has(r.runId)).map((r) => ({ ...r })),
      records: records.map((r) => ({ ...r })),
      sessions: ofRecords(this.sessions),
      requests: ofRecords(this.requests),
    });
  }
}
