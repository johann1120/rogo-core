// The current run's records, legacy-tolerant (_plans/activity-data-model.md 5.1) — the ONE rule
// every "current run" reader applies, through Prisma (the CR store's `PrismaCrStoreRunScope.ts`,
// which mirrors it as a where clause and as SQL) or in memory (here):
//
// - a CR that never had a run (before its first start, a database the run migration has not
//   reached) keeps every record — today's behaviour;
// - a CR with runs but no current one (a draft after a stranded reset: `endRun('stranded_reset')`
//   clears the current run) keeps only the records with no run — every run it had is over, so
//   none of their records answers a current-run question;
// - a record with no run (`run_id` NULL: the intake, which sits outside runs, and a record from
//   before run history that the backfill has not placed yet) is kept;
// - a record placed in another run is never the answer to a current-run question.
//
// Scoping only constrains: a reader's own acceptance rule (accepted records, captured-state ids,
// its order) still picks the answer among what is kept.

import {
  getActivityRecordRepository,
  type IActivityRecordRepository,
} from '../ports/ActivityRecordRepository.port.js';
import { findRunHistory, type IRunHistory } from '../ports/RunHistory.port.js';

import type { ActivityRecordRow } from './activity-record.js';

// `hasRuns`: the change request has had at least one run (`cr_runs`). Implied by a current run.
export function inCurrentRun(
  recordRunId: string | null | undefined,
  currentRunId: string | null,
  hasRuns: boolean,
): boolean {
  if (recordRunId == null) return true;
  if (currentRunId === null) return !hasRuns;
  return recordRunId === currentRunId;
}

// The rule as a record filter in the shape Prisma's `ActivityRecordWhereInput` takes (structural,
// so core stays free of the client): nothing for a CR that never had a run, run NULL only for one
// whose runs are all over, else run NULL or the current run. It only ever adds an `AND`, so it
// spreads beside a reader's own `OR`. For the layers that query records with their own client
// (the executor); the data adapters use the CR store's `PrismaCrStoreRunScope.ts`, which is this.
export function currentRunRecordWhere(
  currentRunId: string | null,
  hasRuns: boolean,
): {
  AND?: [{ runId: null } | { OR: [{ runId: null }, { runId: string }] }];
} {
  if (currentRunId === null) return hasRuns ? { AND: [{ runId: null }] } : {};
  return { AND: [{ OR: [{ runId: null }, { runId: currentRunId }] }] };
}

export interface RunScope {
  // The current run (the CR store document's `currentRunId`); null with `hasRuns` false keeps
  // every record, null with
  // `hasRuns` true keeps only the records with no run.
  currentRunId: string | null;
  // The change request has had a run (`cr_runs`); true whenever `currentRunId` is set.
  hasRuns: boolean;
  includes(record: { runId?: string | null }): boolean;
}

export function runScopeOf(currentRunId: string | null, hasRuns: boolean): RunScope {
  const had = hasRuns || currentRunId !== null;
  return {
    currentRunId,
    hasRuns: had,
    includes: (record) => inCurrentRun(record.runId, currentRunId, had),
  };
}

// Every record: a change request that never had a run, or no run history wired.
export const EVERY_RECORD: RunScope = runScopeOf(null, false);

// The scope of the change request's current run, read from run history: one read while it has a
// current run (it implies runs); `runs` only when it has none, to tell a CR that never had a run
// from one whose runs are all over.
export async function currentRunScope(
  history: Pick<IRunHistory, 'currentRun' | 'runs'>,
  changeRequestId: string,
): Promise<RunScope & { startedAt: Date | null }> {
  const run = await history.currentRun(changeRequestId);
  if (run !== null) return { ...runScopeOf(run.id, true), startedAt: run.startedAt };
  const runs = await history.runs(changeRequestId);
  return { ...runScopeOf(null, runs.length > 0), startedAt: null };
}

// The change request's current-run scope through the wired run history; every record when none
// is wired (a unit spec that wires only the record repository).
export async function currentRunScopeFromHistory(
  changeRequestId: string,
  history: Pick<IRunHistory, 'currentRun' | 'runs'> | undefined = findRunHistory(),
): Promise<RunScope> {
  if (history === undefined) return EVERY_RECORD;
  return currentRunScope(history, changeRequestId);
}

export function filterCurrentRun<T extends { runId?: string | null }>(
  rows: readonly T[],
  scope: RunScope,
): T[] {
  return rows.filter((row) => scope.includes(row));
}

// The change request's records in its current run, `createdAt` order — `listForChangeRequest`
// scoped by the rule above. The port readers' one entry (context gathering, the gate history, a
// submit's protocol state): what they did with every record, they now do with these.
export async function currentRunRecordsOf(
  changeRequestId: string,
  deps: {
    records?: Pick<IActivityRecordRepository, 'listForChangeRequest'>;
    history?: Pick<IRunHistory, 'currentRun' | 'runs'> | undefined;
  } = {},
): Promise<ActivityRecordRow[]> {
  const records = deps.records ?? getActivityRecordRepository();
  const history = 'history' in deps ? deps.history : findRunHistory();
  const [rows, scope] = await Promise.all([
    records.listForChangeRequest(changeRequestId),
    currentRunScopeFromHistory(changeRequestId, history),
  ]);
  return filterCurrentRun(rows, scope);
}
