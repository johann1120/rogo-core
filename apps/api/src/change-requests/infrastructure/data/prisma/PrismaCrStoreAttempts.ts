// The CR store's attempts (`activity_records`) — part of the store's adapter, beside
// `PrismaCrStore.ts` (_plans/one-cr-store.md 10.1): the one place a query reaches the table.
//
//   - the port's reads and conditional writes (`ICrAttempts.get`, `find`, `updateWhile`), each
//     row with every column (`attemptRowOf`);
//   - the writes a sibling adapter makes inside its own statement or transaction: an attempt's
//     JSON merged in one statement, its delivery and capture marks, the intake's record a draft is
//     born with or restated by, a restart's close of the attempts its earlier runs left open;
//   - the reads a sibling adapter's query is built around, each its own named function with the
//     columns that adapter reads — never a passthrough of Prisma's arguments.
//
// Every statement is written out whole (no table name built at run time), so the schema-reference
// scanner reads each one (`scripts/schema-refs.ts`).

import { Prisma, type PrismaClient } from '@prisma/client';

import { AGENT_ENTRY_SELECT } from '../../../../agent-execution/infrastructure/data/prisma/agent-entry-label.js';
import type { ActivityRecordRow } from '../../../core/domain/activity-record.js';
import type { AttemptPatch, AttemptQuery } from '../../../core/domain/cr-store/attempt.js';
import { failureClassOf } from '../../../core/domain/failure-class.js';
import { currentRunRecordWhere } from '../../../core/domain/run-history-scope.js';
import { currentRunSql, type InItsCrCurrentRun } from './PrismaCrStoreRunScope.js';

type Db = Prisma.TransactionClient;

// ── Columns ──

// A JSON column's value: null is the column's NULL, never a JSON null.
export function jsonColumn(value: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return value === null ? Prisma.DbNull : (value as Prisma.InputJsonValue);
}

const JSON_COLUMNS = new Set([
  'failureClass',
  'errorDetail',
  'inputData',
  'outputData',
  'timing',
  'caps',
  'trigger',
  'documentsDelivered',
  'submitRejections',
]);

// The columns an `AttemptPatch` names, and only those.
export function patchData(patch: AttemptPatch): Prisma.ActivityRecordUncheckedUpdateInput {
  return Object.fromEntries(
    Object.entries(patch)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, JSON_COLUMNS.has(key) ? jsonColumn(value) : value]),
  );
}

function objectOrNull(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

// The row with every column the port's `ActivityRecordRow` names.
export function attemptRowOf(row: Prisma.ActivityRecordGetPayload<object>): ActivityRecordRow {
  return {
    id: row.id,
    changeRequestId: row.changeRequestId,
    phaseId: row.phaseId,
    activityType: row.activityType,
    agentId: row.agentId,
    status: row.status,
    attemptNumber: row.attemptNumber,
    maxAttempts: row.maxAttempts,
    inputData: objectOrNull(row.inputData),
    outputData: objectOrNull(row.outputData),
    errorMessage: row.errorMessage,
    deliveryError: row.deliveryError,
    failureClass: failureClassOf(row.failureClass),
    errorDetail: row.errorDetail,
    correlationId: row.correlationId,
    runId: row.runId,
    deliveredSha: row.deliveredSha,
    submitAttempts: row.submitAttempts,
    lastRejection: row.lastRejection,
    submitRejections: Array.isArray(row.submitRejections) ? row.submitRejections : null,
    sessionPath: row.sessionPath,
    lastProgressAt: row.lastProgressAt,
    headAtStart: row.headAtStart,
    timing: objectOrNull(row.timing),
    caps: objectOrNull(row.caps),
    trigger: objectOrNull(row.trigger),
    documentsDelivered: objectOrNull(row.documentsDelivered),
    deploySha: row.deploySha,
    taskQueue: row.taskQueue,
    captureReadyAt: row.captureReadyAt,
    reviewThreads: row.reviewThreads,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ── The port's reads and conditional writes ──

// Not a panel member's record (_plans/review-panels.md, 3.6): a member's output is one input to
// its consolidator, never "the" output of its type. NULL-safe, as
// `input_data->'panel'->>'role' IS DISTINCT FROM 'member'`: a record with no `panel` key, no `role`
// or no input at all is kept. Prisma's JSON-path `not` alone compiles to `<>`, which is NULL — and
// drops the row — wherever the path is missing, i.e. on every single agent's record; the missing
// path is therefore its own branch. Proven on Postgres by
// test/e2e/change-requests/latest-producer-record.e2e.spec.ts and
// test/e2e/change-requests/prior-output-reader.contract.e2e.spec.ts.
const NOT_A_PANEL_MEMBER = {
  OR: [
    { inputData: { path: ['panel', 'role'], not: 'member' } },
    { inputData: { path: ['panel', 'role'], equals: Prisma.AnyNull } },
  ],
} satisfies Prisma.ActivityRecordWhereInput;

function attemptWhereOf(query: AttemptQuery): Prisma.ActivityRecordWhereInput {
  // Each clause its own `AND` member, so none collides with another's `OR`.
  const and: Prisma.ActivityRecordWhereInput[] = [
    ...(query.phaseIds === undefined ? [] : [{ phaseId: { in: [...query.phaseIds] } }]),
    ...(query.notPanelMember === true ? [NOT_A_PANEL_MEMBER] : []),
    ...(query.runScope === undefined
      ? []
      : (currentRunRecordWhere(query.runScope.currentRunId, query.runScope.hasRuns).AND ?? [])),
  ];
  return {
    ...(query.crId !== undefined && { changeRequestId: query.crId }),
    ...(query.ids !== undefined && { id: { in: [...query.ids] } }),
    ...(query.phaseId !== undefined && { phaseId: query.phaseId }),
    ...(query.activityType !== undefined && { activityType: query.activityType }),
    ...(query.status !== undefined && { status: query.status }),
    ...(query.roundId !== undefined && { roundId: query.roundId }),
    ...(query.seat !== undefined && { seatKind: query.seat.kind, seatKey: query.seat.key }),
    ...(and.length > 0 && { AND: and }),
  };
}

export async function getAttemptIn(db: Db, id: string): Promise<ActivityRecordRow | null> {
  const row = await db.activityRecord.findUnique({ where: { id } });
  return row === null ? null : attemptRowOf(row);
}

export async function findAttemptsIn(db: Db, query: AttemptQuery): Promise<ActivityRecordRow[]> {
  const rows = await db.activityRecord.findMany({
    where: attemptWhereOf(query),
    ...(query.orderBy !== undefined && {
      orderBy: query.orderBy.map((order) => ({
        [order.by]: order.desc === true ? 'desc' : 'asc',
      })),
    }),
    ...(query.limit !== undefined && { take: query.limit }),
  });
  return rows.map((row) => attemptRowOf(row));
}

export async function updateAttemptsWhileIn(
  db: Db,
  ids: readonly string[],
  statuses: readonly string[],
  patch: AttemptPatch,
): Promise<number> {
  if (ids.length === 0) return 0;
  const { count } = await db.activityRecord.updateMany({
    where: { id: { in: [...ids] }, status: { in: [...statuses] } },
    data: patchData(patch),
  });
  return count;
}

export async function updateAttemptIn(db: Db, id: string, patch: AttemptPatch): Promise<void> {
  await db.activityRecord.update({ where: { id }, data: patchData(patch) });
}

// ── An attempt's own writes, for its sibling adapters ──

// Its `output_data` (`'output'`) or `input_data` (`'input'`) merged with `patch` in ONE statement
// (architecture-review Phase 11): the merge happens in Postgres, so two concurrent patches of
// disjoint keys both land. Top-level keys only, like `||` and like the fake. False when there is no
// such attempt.
export async function mergeAttemptJsonIn(
  db: Db,
  id: string,
  column: 'output' | 'input' | 'documents',
  patch: Record<string, unknown>,
): Promise<boolean> {
  if (column === 'documents') {
    return (
      (await db.$executeRaw`
      UPDATE change_requests.activity_records
      SET documents_delivered = COALESCE(documents_delivered, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb,
          updated_at = now()
      WHERE id = ${id}::uuid`) > 0
    );
  }
  const rows =
    column === 'output'
      ? await db.$executeRaw`
      UPDATE change_requests.activity_records
      SET output_data = COALESCE(output_data, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb,
          updated_at = now()
      WHERE id = ${id}::uuid`
      : await db.$executeRaw`
      UPDATE change_requests.activity_records
      SET input_data = COALESCE(input_data, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb,
          updated_at = now()
      WHERE id = ${id}::uuid`;
  return rows > 0;
}

// The moment every row of the attempt was written, set once.
export async function markAttemptCaptureReadyIn(db: Db, id: string, at: Date): Promise<void> {
  await db.activityRecord.updateMany({
    where: { id, captureReadyAt: null },
    data: { captureReadyAt: at },
  });
}

// One JSON column of one attempt; null when there is no such attempt.
export async function attemptJsonIn(
  db: Db,
  id: string,
  column: 'inputData' | 'outputData',
): Promise<{ value: Prisma.JsonValue | null } | null> {
  const row =
    column === 'outputData'
      ? await db.activityRecord.findUnique({ where: { id }, select: { outputData: true } })
      : await db.activityRecord.findUnique({ where: { id }, select: { inputData: true } });
  if (row === null) return null;
  return { value: 'outputData' in row ? row.outputData : row.inputData };
}

// ── The intake's record (a draft's creation and restatement) ──

const INTAKE_ACTIVITY = 'request_intake';

// The intake result as a finished intake leaves its record: a success every later step finds by
// CR, type and status — in the draft's creation transaction.
export async function createIntakeAttemptIn(
  tx: Db,
  input: { crId: string; origin: unknown; output: unknown; at: Date },
): Promise<void> {
  await tx.activityRecord.create({
    data: {
      changeRequestId: input.crId,
      activityType: INTAKE_ACTIVITY,
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 1,
      inputData: { origin: input.origin } as Prisma.InputJsonObject,
      outputData: input.output as Prisma.InputJsonObject,
      startedAt: input.at,
      completedAt: input.at,
    },
  });
}

// A restated draft's intake output, on its succeeded intake records.
export async function restateIntakeOutputIn(tx: Db, crId: string, output: unknown): Promise<void> {
  await tx.activityRecord.updateMany({
    where: { changeRequestId: crId, activityType: INTAKE_ACTIVITY, status: 'success' },
    data: { outputData: output as Prisma.InputJsonObject },
  });
}

// The change request's first succeeded intake record; null when it has none.
export async function firstIntakeAttemptIn(tx: Db, crId: string): Promise<{ id: string } | null> {
  return await tx.activityRecord.findFirst({
    where: { changeRequestId: crId, activityType: INTAKE_ACTIVITY, status: 'success' },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
}

// Every intake record's id of the change request, whatever its status.
export async function intakeAttemptIdsIn(tx: Db, crId: string): Promise<string[]> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM change_requests.activity_records
    WHERE change_request_id = ${crId}::uuid AND activity_type = ${INTAKE_ACTIVITY}`;
  return rows.map((row) => row.id);
}

// ── A restart's close ──

// Every attempt but the intake's created before `before`: what the earlier runs left.
export async function earlierRunAttemptIdsIn(
  tx: Db,
  crId: string,
  before: Date,
): Promise<string[]> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM change_requests.activity_records
    WHERE change_request_id = ${crId}::uuid AND activity_type <> ${INTAKE_ACTIVITY}
      AND created_at < ${before}`;
  return rows.map((row) => row.id);
}

// Each of `ids` its run left open (`openStatuses`) closed as the operator's cancel closes an
// attempt — `failed`, with the message and failure class given unless it has its own. How many.
export async function closeOpenAttemptsIn(
  tx: Db,
  ids: readonly string[],
  close: {
    now: Date;
    openStatuses: readonly string[];
    message: string;
    failureClassJson: string;
  },
): Promise<number> {
  return await tx.$executeRaw`UPDATE change_requests.activity_records
      SET status = 'failed', completed_at = COALESCE(completed_at, ${close.now}),
        error_message = COALESCE(error_message, ${close.message}),
        failure_class = ${close.failureClassJson}::jsonb, updated_at = ${close.now}
      WHERE id = ANY(${[...ids]}::uuid[]) AND status = ANY(${[...close.openStatuses]})`;
}

// ── Reads a sibling adapter's query is built around ──

// How many attempts an agent ran (`AgentService.countUsage`).
export async function attemptCountOfAgentIn(db: Db, agentId: string): Promise<number> {
  return await db.activityRecord.count({ where: { agentId } });
}

// Each attempt's change request and place in its runs, by id (a ticket's current-run check, a
// step-in's run).
export async function attemptRunsIn(
  db: Db,
  ids: readonly string[],
): Promise<
  { id: string; changeRequestId: string; runId: string | null; runNumber: number | null }[]
> {
  if (ids.length === 0) return [];
  return await db.activityRecord.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, changeRequestId: true, runId: true, runNumber: true },
  });
}

// Every attempt id of the change request.
export async function attemptIdsOfCrIn(db: Db, crId: string): Promise<string[]> {
  const rows = await db.activityRecord.findMany({
    where: { changeRequestId: crId },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}

// Of `ids`, the attempts of a change request started at or after the run recording's
// `recording_since` (the turn retention keeps their turns until they are captured).
export async function recordedAttemptIdsIn(db: Db, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT ar.id::text AS id
      FROM change_requests.activity_records ar
      JOIN change_requests.change_requests cr ON cr.id = ar.change_request_id
      JOIN shared.sweep_cursors recording ON recording.key = 'run_insights.run_record_settings:recording_since'
     WHERE ar.id = ANY(${[...new Set(ids)]}::uuid[])
       AND cr.started_at >= recording.value::timestamptz`;
  return rows.map((row) => row.id);
}

// The closers' records named by id, with their outputs (whether a completed change request is
// integrated and not merged); `crIds`, when given, keeps only theirs.
export async function closerOutputsIn(
  db: Db,
  ids: readonly string[],
  crIds?: readonly string[],
): Promise<{ id: string; changeRequestId: string; outputData: Prisma.JsonValue }[]> {
  return await db.activityRecord.findMany({
    where: {
      id: { in: [...ids] },
      ...(crIds !== undefined && { changeRequestId: { in: [...crIds] } }),
    },
    select: { id: true, changeRequestId: true, outputData: true },
  });
}

// The design records `readProjectedDesignOutputs` picks, in their change requests' current runs.
export async function designAttemptsIn(
  db: Pick<Db, 'activityRecord'>,
  ids: readonly string[],
  currentRun: InItsCrCurrentRun,
) {
  return await db.activityRecord.findMany({
    where: { id: { in: [...ids] }, ...currentRun },
    select: {
      id: true,
      changeRequestId: true,
      activityType: true,
      status: true,
      inputData: true,
      outputData: true,
    },
  });
}

// The repository's change requests whose closer merged one of `shas`, by sha.
export async function mergedByIn(
  db: Db,
  repositoryId: string,
  shas: readonly string[],
): Promise<Map<string, string>> {
  if (shas.length === 0) return new Map();
  const rows = await db.$queryRaw<{ sha: string; change_request_id: string }[]>`
      SELECT r.output_data->>'mergeSha' AS sha, r.change_request_id::text AS change_request_id
      FROM change_requests.activity_records r
      JOIN change_requests.change_requests c ON c.id = r.change_request_id
      WHERE c.repository_id = ${repositoryId}::uuid
        AND r.activity_type = 'cr_closer'
        AND r.output_data->>'mergeSha' = ANY(${[...shas]}::text[])
    `;
  return new Map(rows.map((r) => [r.sha, r.change_request_id]));
}

// Each activity type's percentile duration over its succeeded attempts completed since `since`,
// the seeded copies left out, for the types with at least `minRuns` of them.
export async function typicalDurationsIn(
  db: Db,
  input: { since: Date; percentile: number; minRuns: number },
): Promise<Map<string, number>> {
  const rows = await db.$queryRaw<{ activity_type: string; ms: number }[]>`
      SELECT activity_type,
             percentile_cont(${input.percentile}::float8) WITHIN GROUP (
               ORDER BY (EXTRACT(EPOCH FROM (completed_at - started_at)) * 1000)::float8
             ) AS ms
      FROM change_requests.activity_records
      WHERE status = 'success'
        AND started_at IS NOT NULL
        AND completed_at >= ${input.since}::timestamptz
        AND input_data->'seededFrom' IS NULL
      GROUP BY activity_type
      HAVING count(*) >= ${input.minRuns}::int
    `;
  return new Map(rows.map((r) => [r.activity_type, Math.round(r.ms)]));
}

// The in-flight view's records of the change requests, in their current runs, oldest first,
// without their outputs (`PrismaPipelineFacts.records`).
export async function factAttemptsIn(
  db: Db,
  crIds: readonly string[],
  inCurrentRun: InItsCrCurrentRun,
) {
  return await db.activityRecord.findMany({
    where: { changeRequestId: { in: [...crIds] }, ...inCurrentRun },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      changeRequestId: true,
      activityType: true,
      status: true,
      phaseId: true,
      inputData: true,
      correlationId: true,
      errorMessage: true,
      attemptNumber: true,
      failureClass: true,
      startedAt: true,
      completedAt: true,
      lastProgressAt: true,
      createdAt: true,
      deliveredSha: true,
      activity: { select: { mode: true } },
      agent: {
        select: {
          type: true,
          harness: true,
          model: true,
          mode: true,
          effort: true,
          fast: true,
          modelEntry: AGENT_ENTRY_SELECT,
        },
      },
    },
  });
}

// The outputs of the change requests' records of `activityTypes`, in their current runs.
export async function factOutputsIn(
  db: Db,
  crIds: readonly string[],
  activityTypes: readonly string[],
  inCurrentRun: InItsCrCurrentRun,
): Promise<{ id: string; outputData: Prisma.JsonValue }[]> {
  return await db.activityRecord.findMany({
    where: {
      changeRequestId: { in: [...crIds] },
      activityType: { in: [...activityTypes] },
      ...inCurrentRun,
    },
    select: { id: true, outputData: true },
  });
}

// The design steps' outputs as far as a change request's designed areas read them
// (_plans/mvp-rework/10-cr-orchestration.md, "Designed areas"; `designedAreasOf`): a succeeded
// detailed design's hoisted `areas`, and a succeeded high-level design's `payload.mapProposal`
// (where a new functional area names its parent) and both designs' `payload.functionalAreas` (the
// list's new entries name theirs, 15-functional-domain-gates) — projected in the query, never the
// whole documents. Oldest first. Each CR's current run only (activity-data-model 5.1).
export async function historicalDesignOutputsIn(
  db: Pick<Db, '$queryRaw'>,
  crIds: readonly string[],
): Promise<{ id: string; change_request_id: string; activity_type: string; output: unknown }[]> {
  if (crIds.length === 0) return [];
  return await db.$queryRaw<
    { id: string; change_request_id: string; activity_type: string; output: unknown }[]
  >`
    SELECT r.id::text AS id,
           r.change_request_id::text AS change_request_id,
           r.activity_type,
           CASE r.activity_type
             WHEN 'detailed_design' THEN jsonb_build_object(
               'areas', r.output_data->'areas',
               'payload', jsonb_build_object(
                 'functionalAreas', r.output_data->'payload'->'functionalAreas'
               )
             )
             ELSE jsonb_build_object(
               'payload', jsonb_build_object(
                 'mapProposal', r.output_data->'payload'->'mapProposal',
                 'functionalAreas', r.output_data->'payload'->'functionalAreas'
               )
             )
           END AS output
    FROM change_requests.activity_records r
    JOIN change_requests.change_requests cr ON cr.id = r.change_request_id
    WHERE r.change_request_id = ANY(${[...crIds]}::uuid[])
      AND ${currentRunSql('r', 'cr')}
      AND r.activity_type IN ('detailed_design', 'solution_architect')
      AND r.status = 'success'
      AND r.output_data IS NOT NULL
    ORDER BY r.created_at ASC, r.id ASC
  `;
}

// What each change request's finished sessions cost: whether any is unpriced, and their sum.
export async function sessionCostsIn(
  db: Db,
  crIds: readonly string[],
): Promise<{ change_request_id: string; unpriced: boolean; total: number | null }[]> {
  return await db.$queryRaw<
    { change_request_id: string; unpriced: boolean; total: number | null }[]
  >`
      SELECT r.change_request_id::text AS change_request_id,
             bool_or(s.api_cost_usd IS NULL) AS unpriced,
             SUM(s.api_cost_usd)::float8 AS total
      FROM agent_execution.agent_sessions s
      JOIN change_requests.activity_records r ON r.id = s.activity_record_id
      WHERE r.change_request_id = ANY(${[...crIds]}::uuid[])
        AND s.ended_at IS NOT NULL
      GROUP BY r.change_request_id
    `;
}

// Every attempt of the change request with its sessions, oldest first (the snapshot's run tree).
export async function attemptsWithSessionsIn(db: Db, crId: string) {
  return await db.activityRecord.findMany({
    where: { changeRequestId: crId },
    orderBy: { createdAt: 'asc' },
    include: {
      agentSessions: { orderBy: { startedAt: 'asc' } },
    },
  });
}

// Every attempt of the change request with what its timing report reads, in start order.
export async function timingAttemptsIn(db: Db, crId: string) {
  return await db.activityRecord.findMany({
    where: { changeRequestId: crId },
    orderBy: [{ startedAt: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      runId: true,
      activityType: true,
      phaseId: true,
      status: true,
      attemptNumber: true,
      inputData: true,
      outputData: true,
      errorMessage: true,
      submitAttempts: true,
      lastRejection: true,
      submitRejections: true,
      sessionPath: true,
      timing: true,
      trigger: true,
      deploySha: true,
      captureReadyAt: true,
      startedAt: true,
      completedAt: true,
      agentId: true,
      agent: { select: { taskBudgetTokens: true, maxBudgetUsd: true } },
    },
  });
}

// One attempt as its diagnosis reads it: status, cause chain and submit counts.
export async function diagnosedAttemptIn(db: Db, id: string) {
  return await db.activityRecord.findUnique({
    where: { id },
    select: {
      id: true,
      status: true,
      errorDetail: true,
      submitAttempts: true,
      submitRejections: true,
    },
  });
}

// ── The run record's reads ──

// One attempt's whole row, with its change request's and agent's columns the run record keeps.
export async function recordedAttemptIn(db: Db, id: string) {
  return await db.activityRecord.findUnique({
    where: { id },
    include: {
      changeRequest: {
        select: { repositoryId: true, crNumber: true, startedAt: true, targetBranch: true },
      },
      agent: { select: { type: true } },
    },
  });
}

// Every attempt key of the change request, in start order.
export async function attemptKeysIn(db: Db, crId: string) {
  return await db.activityRecord.findMany({
    where: { changeRequestId: crId },
    orderBy: [{ startedAt: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      attemptNumber: true,
      captureReadyAt: true,
      createdAt: true,
      runId: true,
      runNumber: true,
    },
  });
}

// The change request's records holding legacy review threads, in start order.
export async function attemptsWithReviewThreadsIn(db: Db, crId: string) {
  return await db.activityRecord.findMany({
    where: { changeRequestId: crId, reviewThreads: { not: Prisma.DbNull } },
    orderBy: [{ startedAt: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, runId: true, runNumber: true, reviewThreads: true },
  });
}

// The attempts ready for capture with no final capture of their attempt number, oldest ready
// first, of change requests started at or after `recording_since` (the run record's sweeper).
export async function captureReadyAttemptsIn(
  db: Pick<PrismaClient, '$queryRaw'>,
  limit: number,
): Promise<{ id: string; attempt_number: number; change_request_id: string }[]> {
  return await db.$queryRaw<{ id: string; attempt_number: number; change_request_id: string }[]>`
      SELECT ar.id, ar.attempt_number, ar.change_request_id
      FROM change_requests.activity_records ar
      JOIN change_requests.change_requests cr ON cr.id = ar.change_request_id
      JOIN shared.sweep_cursors recording ON recording.key = 'run_insights.run_record_settings:recording_since'
      WHERE ar.capture_ready_at IS NOT NULL
        AND cr.started_at >= recording.value::timestamptz
        AND NOT EXISTS (
          SELECT 1 FROM run_insights.attempt_captures c
          WHERE c.activity_record_id = ar.id AND c.attempt_number = ar.attempt_number
            AND c.state = 'final')
      ORDER BY ar.capture_ready_at ASC
      LIMIT ${limit}`;
}

// The attempts placed in `runIds`, with their place and times (the run baselines' window).
export async function attemptsOfRunsIn(db: Db, runIds: readonly string[]) {
  return await db.activityRecord.findMany({
    where: { runId: { in: [...runIds] } },
    select: {
      id: true,
      runId: true,
      roundId: true,
      status: true,
      startedAt: true,
      completedAt: true,
    },
  });
}
