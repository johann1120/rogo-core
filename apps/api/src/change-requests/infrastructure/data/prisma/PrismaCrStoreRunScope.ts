// The current run's records as Prisma and SQL see them (_plans/activity-data-model.md 5.1): the
// rule of `core/domain/run-history-scope.ts` (`inCurrentRun`), written once per query language.
// Part of the CR store's adapter (_plans/one-cr-store.md 10.1; was `current-run-filter.ts`): it
// reads the store's documents, and the clauses it builds are spread into the store's attempt reads.
// A CR that never had a run keeps every record; one whose runs are all over (a draft after a
// stranded reset) keeps only the records with no run; a record with no run (the intake, a legacy
// record) is kept; a record placed in another run is dropped.
//
// The run history is the CR store's (one-cr-store 6.1): a change request's current run and whether
// it had any are read from its document (`cr.doc`: `currentRunId`, `runs`) — only those two
// fields, never the whole document.

import { Prisma, type PrismaClient } from '@prisma/client';

import { currentRunRecordWhere } from '../../../core/domain/run-history-scope.js';

type Reader = Pick<PrismaClient, '$queryRaw'> | Pick<Prisma.TransactionClient, '$queryRaw'>;

// What the rule needs of one change request, in one read: its current run (null when it has none,
// or does not exist) and whether it has had any run.
export interface CurrentRunOf {
  currentRunId: string | null;
  hasRuns: boolean;
}

interface RunsRow {
  crId: string;
  currentRunId: string | null;
  runs: number;
}

async function runsOf(db: Reader, ids: readonly string[]): Promise<RunsRow[]> {
  if (ids.length === 0) return [];
  return await db.$queryRaw<RunsRow[]>`
    SELECT cr_id::text AS "crId", doc->>'currentRunId' AS "currentRunId",
           jsonb_array_length(COALESCE(doc->'runs', '[]'::jsonb))::int AS runs
      FROM change_requests.cr WHERE cr_id = ANY(${[...ids]}::uuid[])`;
}

export async function currentRunOf(db: Reader, changeRequestId: string): Promise<CurrentRunOf> {
  const [row] = await runsOf(db, [changeRequestId]);
  return {
    currentRunId: row?.currentRunId ?? null,
    hasRuns: row?.currentRunId != null || (row?.runs ?? 0) > 0,
  };
}

// The where clause for one change request whose current run is known. Spread it beside the
// reader's own clauses; it only ever adds an `AND`, so it never collides with a reader's `OR`.
export function currentRunWhere(of: CurrentRunOf): Prisma.ActivityRecordWhereInput {
  return currentRunRecordWhere(of.currentRunId, of.hasRuns);
}

// The same rule for a query over many change requests, each record against its own CR's current
// run. Prisma cannot compare a record's column with a value inside another table's document, so
// the CRs' current runs are read first — one bounded read of the given change requests, on the
// caller's client (in admission, its transaction) — and the clause names them: run NULL, or a CR
// that never had a run, or one of the current runs. A run id is only ever current of its own CR,
// and a record's run is only ever its own CR's (`attempts.start` refuses another's), so "run in
// the current runs" is "run is its CR's current run". A CR with runs and none current lands in
// neither list and keeps run NULL only; a CR that does not exist keeps nothing but run NULL,
// which no record of it can have. The clause only ever adds an `AND`, so it spreads beside a
// reader's own `OR`; it fits every where input that carries `runId` and `changeRequestId`.
export interface InItsCrCurrentRun {
  AND: [
    {
      OR: [{ runId: null }, { changeRequestId: { in: string[] } }, { runId: { in: string[] } }];
    },
  ];
}

export async function inItsCrCurrentRun(
  db: Reader,
  changeRequestIds: readonly string[],
): Promise<InItsCrCurrentRun> {
  const ids = [...new Set(changeRequestIds)];
  const rows = await runsOf(db, ids);
  const byId = new Map(rows.map((row) => [row.crId, row]));
  const neverRan: string[] = [];
  const currentRuns: string[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (row?.currentRunId != null) currentRuns.push(row.currentRunId);
    // A change request with no document row is one the store has no run of.
    else if ((row?.runs ?? 0) === 0) neverRan.push(id);
  }
  return {
    AND: [
      {
        OR: [
          { runId: null },
          { changeRequestId: { in: neverRan } },
          { runId: { in: currentRuns } },
        ],
      },
    ],
  };
}

// Raw SQL: `record` is the activity_records alias, `cr` the change_requests alias the query
// joins on the record's change request. A record is dropped only when its change request has had
// a run and the record's run is not its current one.
export function currentRunSql(record: string, cr: string): Prisma.Sql {
  const r = Prisma.raw(record);
  const c = Prisma.raw(cr);
  return Prisma.sql`(${r}.run_id IS NULL OR NOT EXISTS (SELECT 1 FROM change_requests.cr run_doc WHERE run_doc.cr_id = ${c}.id AND jsonb_array_length(COALESCE(run_doc.doc->'runs', '[]'::jsonb)) > 0 AND (run_doc.doc->>'currentRunId') IS DISTINCT FROM ${r}.run_id::text))`;
}
