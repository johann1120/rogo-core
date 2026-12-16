// The run history's and the phases' writes inside a caller's transaction (one-cr-store 6.1, 6.2):
// part of the CR store's adapter, beside `PrismaCrStore.ts`. Each is one change on the locked
// document (`applyDecidedIn`) — the run history and the phases live in `cr.doc`, written by the
// rules of `core/domain/cr-store/runs-phases.ts` and nowhere else:
//
//   restoreRunsIn                  a cr:test seed's run history, before its records are inserted
//   supersedeEarlierRunPhasesIn    a restart archiving the phases its earlier runs made
//   PrismaRedoPhaseEffects         a redo's phase effects, in one transaction with the redo's
//                                  `phasesSupersededAt` stamp (`stampRedoIn`)
//
// and `runPhaseViewsOf`, the one read of those two sections for the adapters that read them beside
// their own SQL.
//
// The ports' own writes (`IRecordPlacement`, `IRunHistory`, `IPhaseService`) are
// `CrStoreRecordPlacement` / `CrStoreRunHistory` (`core/run-history/cr-store-runs.ts`) and
// `CrStorePhases` (`core/pipeline/cr-store-phases.ts`) over `ICrStore`.

import type { Prisma, PrismaClient } from '@prisma/client';
import type { CrView } from '@rogo/api-schemas';

import type { CrChange } from '../../../core/domain/cr-store/changes.js';
import { parseCrView } from '../../../core/domain/cr-store/view.js';
import type { IRedoPhaseEffectsWriter } from '../../../core/pipeline/cr-store-phases.js';
import { redoPhaseEffectsPending } from '../../../core/pipeline/redo/phase-effects.js';
import type { RestoredRunHistory } from '../../../core/ports/ActivityRecordRepository.port.js';
import type { RedoPhaseEffects } from '../../../core/ports/PhaseService.port.js';
import type { RedoRequest } from '../../../core/ports/RedoRequests.port.js';
import { viewRunsOf } from '../../../core/run-history/cr-store-runs.js';
import { applyDecidedIn, progressStateIn } from './PrismaCrStore.js';
import { readRedoIn, stampRedoIn } from './PrismaCrStoreRecords.js';

type Tx = Prisma.TransactionClient;
type Raw = Pick<PrismaClient, '$queryRaw'> | Pick<Tx, '$queryRaw'>;

// The run history and phase sections of the change requests' documents, by id, for the adapters
// that read them beside their own SQL (the snapshot, timing, run insights, the CR list, start
// admission): only those sections are read, parsed as the store parses them. A change request
// with no document row reads as one with no run and no phase.
export async function runPhaseViewsOf(
  db: Raw,
  crIds: readonly string[],
): Promise<Map<string, CrView>> {
  const ids = [...new Set(crIds)];
  if (ids.length === 0) return new Map();
  const rows = await db.$queryRaw<
    { crId: string; runs: unknown; currentRunId: unknown; phases: unknown }[]
  >`
    SELECT cr_id::text AS "crId", doc->'runs' AS runs, doc->'currentRunId' AS "currentRunId",
           doc->'phases' AS phases
      FROM change_requests.cr WHERE cr_id = ANY(${ids}::uuid[])`;
  const views = new Map<string, CrView>(ids.map((id) => [id, {}]));
  for (const row of rows) {
    views.set(
      row.crId,
      parseCrView({
        ...(row.runs != null && { runs: row.runs }),
        ...(row.currentRunId != null && { currentRunId: row.currentRunId }),
        ...(row.phases != null && { phases: row.phases }),
      }),
    );
  }
  return views;
}

export async function runPhaseViewOf(db: Raw, crId: string): Promise<CrView> {
  const views = await runPhaseViewsOf(db, [crId]);
  return views.get(crId) ?? {};
}

// Every run started between `from` and `to` (inclusive) that ended, or is of a completed change
// request, with its change request — each its document's run, unparsed (the run baselines'
// window, `PrismaRunBaselineSource`).
export async function runsStartedBetweenIn(
  db: Raw,
  from: Date,
  to: Date,
): Promise<{ changeRequestId: string; run: unknown }[]> {
  return await db.$queryRaw<{ changeRequestId: string; run: unknown }[]>`
      SELECT d.cr_id::text AS "changeRequestId", run.value AS run
        FROM change_requests.cr d
        JOIN change_requests.change_requests c ON c.id = d.cr_id
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(d.doc->'runs', '[]'::jsonb)) AS run(value)
       WHERE (run.value->>'startedAt')::timestamptz BETWEEN ${from} AND ${to}
         AND (run.value->>'endedAt' IS NOT NULL OR c.status = 'completed')`;
}

// The change requests whose current run ended (the progress's lifecycle is terminal; with no
// progress, or the row ended after its last write, the row's status) with no final run record of
// its generation, oldest ended first, of those started at or after the run recording's
// `recording_since` — and a deleted one with no final record at all (the run record's sweeper,
// _plans/one-redo-always-available.md 1.8).
export async function runsToSealIn(db: Raw, limit: number): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
      SELECT id FROM (
        SELECT cr.id, COALESCE(cr.completed_at, cr.updated_at) AS ended_at,
               COALESCE((s.doc -> 'progress' -> 'state' ->> 'generation')::int, 0) AS generation
        FROM change_requests.change_requests cr
        JOIN shared.sweep_cursors recording ON recording.key = 'run_insights.run_record_settings:recording_since'
        -- Its progress, in its CR store document (one-cr-store 8.6).
        LEFT JOIN change_requests.cr s ON s.cr_id = cr.id AND s.doc ? 'progress'
        WHERE cr.status IN ('completed', 'failed', 'cancelled')
          AND cr.started_at >= recording.value::timestamptz
          AND (s.cr_id IS NULL
               OR s.doc -> 'progress' -> 'state' -> 'lifecycle' ->> 'kind' = 'terminal'
               OR COALESCE(cr.completed_at, cr.updated_at)
                  > (s.doc -> 'progress' ->> 'updatedAt')::timestamptz)
        UNION ALL
        SELECT i.change_request_id, i.deleted_at, NULL
        FROM run_insights.cr_identities i
        WHERE i.deleted_at IS NOT NULL
      ) ended
      WHERE NOT EXISTS (
        SELECT 1 FROM run_insights.records r
        WHERE r.change_request_id = ended.id AND r.kind = 'final'
          AND (ended.generation IS NULL OR r.generation = ended.generation))
      ORDER BY ended_at ASC
      LIMIT ${limit}`;
  return rows.map((row) => row.id);
}

// A seed's runs, steps and rounds under the new change request's ids, its current run the new
// one's (`runsRestored`: only into a change request with no run).
export async function restoreRunsIn(
  tx: Tx,
  crId: string,
  history: RestoredRunHistory,
): Promise<void> {
  if (history.runs.length === 0) return;
  await applyDecidedIn(tx, crId, () => ({
    opId: `runs:restored:${history.runs.map((run) => run.id).join(',')}`,
    change: {
      kind: 'runsRestored',
      runs: viewRunsOf(history),
      currentRunId: history.currentRunId,
    },
  }));
}

// A restart's close (`closeEarlierRunsIn`): the live phases made before `before` archived; readers
// scope by run. How many.
export async function supersedeEarlierRunPhasesIn(
  tx: Tx,
  crId: string,
  before: Date,
): Promise<number> {
  let count = 0;
  await applyDecidedIn(tx, crId, (view) => {
    const phaseIds = (view.phases ?? [])
      .filter((phase) => phase.supersededAt === null && new Date(phase.createdAt) < before)
      .map((phase) => phase.id);
    count = phaseIds.length;
    if (phaseIds.length === 0) return null;
    return {
      opId: `phases:restart-closed:${before.toISOString()}`,
      change: { kind: 'phasesSuperseded', phaseIds, at: new Date().toISOString() },
    };
  });
  return count;
}

// A redo's phase effects (`IPhaseService.applyRedoEffects`), in one transaction: the redo read
// through the CR store under the change request's lock (the projector and every CR mutation take
// it; one-cr-store 6.3), the redo and the state checked (`redoPhaseEffectsPending`), the phases
// changed, the redo stamped.
export class PrismaRedoPhaseEffects implements IRedoPhaseEffectsWriter {
  constructor(private readonly prisma: PrismaClient) {}

  apply(
    crId: string,
    effects: RedoPhaseEffects,
    decide: (view: CrView) => CrChange,
  ): Promise<RedoRequest> {
    return this.prisma.$transaction(async (tx) => {
      const request = await readRedoIn(tx, crId, effects.owner.requestId);
      const state = await progressStateIn(tx, crId);
      if (!redoPhaseEffectsPending(crId, request, state, effects)) {
        if (request === null) throw new Error('validated redo missing');
        return request;
      }
      await applyDecidedIn(tx, crId, (view) => ({
        opId: `phases:redone:${effects.owner.requestId}`,
        change: decide(view),
      }));
      return await stampRedoIn(tx, crId, effects.owner.requestId, new Date());
    });
  }
}
