// The impure half of `repeat:test --record` (_plans/design-review-rework/verified-review-cycle.md,
// 0.4): a scratch copy of the stack's database rewound to the moment a recorded activity record
// started, and a git sandbox whose CR worktree sits at that record's head. A re-run reads and writes
// only these: the stack's own database, its repositories and its origin are never written.
//
// The copy is made inside Postgres (postgres_fdw from the scratch database to the live one), so it
// needs no client tools in the api container and no quiet moment on the live database. Its schema
// comes from the working tree's migrations, as the live database's own does. Each execution then
// gets a database of its own, cloned from the rewound one (`CREATE DATABASE … TEMPLATE`).

/* eslint-disable security/detect-non-literal-fs-filename -- sandbox paths derived from the stack's DATA_DIR and a minted run id */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { processGitExecution } from '../src/shared/infrastructure/git/GitExecution.js';
import { SAFE_BARE } from '../src/shared/infrastructure/git/SimpleGitService.js';

// ── connections ────────────────────────────────────────────────────────────

export function databaseUrl(liveUrl: string, database: string): string {
  const url = new URL(liveUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

export function databaseNameOf(liveUrl: string): string {
  return decodeURIComponent(new URL(liveUrl).pathname.replace(/^\//, ''));
}

function userOf(liveUrl: string): string {
  return decodeURIComponent(new URL(liveUrl).username);
}

export function clientFor(url: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
}

function ident(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function literal(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

// A scratch database's name: only `[a-z0-9_]`, so it is safe as an identifier everywhere.
export function scratchName(runId: string, suffix: string): string {
  const name = `rogo_repeat_${runId}_${suffix}`;
  if (!/^[a-z0-9_]{1,63}$/.test(name)) throw new Error(`scratch database name ${name} is not safe`);
  return name;
}

export async function dropDatabase(admin: PrismaClient, name: string): Promise<void> {
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${ident(name)} WITH (FORCE)`);
}

export async function cloneDatabase(admin: PrismaClient, from: string, to: string): Promise<void> {
  await dropDatabase(admin, to);
  await admin.$executeRawUnsafe(`CREATE DATABASE ${ident(to)} TEMPLATE ${ident(from)}`);
}

// ── the copy ───────────────────────────────────────────────────────────────

export interface CopyReport {
  tables: number;
  rows: number;
  // Tables only one side has (a migration the live database has not run, or the reverse).
  onlyLive: string[];
  onlyScratch: string[];
}

const APP_SCHEMA_FILTER =
  "table_schema NOT IN ('pg_catalog', 'information_schema') AND table_schema NOT LIKE 'repeat_src__%'";

// The scratch database: created, migrated by the working tree's migrations, and filled from the
// live database table by table. FK checks and triggers are off for the load only
// (`session_replication_role = replica`), so the order of the tables does not matter and the
// run-insights tables' immutability triggers do not refuse the insert.
export async function createCopy(options: {
  admin: PrismaClient;
  liveUrl: string;
  name: string;
  apiDir: string;
  log: (line: string) => void;
}): Promise<CopyReport> {
  const { admin, liveUrl, name, apiDir, log } = options;
  await dropDatabase(admin, name);
  await admin.$executeRawUnsafe(`CREATE DATABASE ${ident(name)}`);
  const url = databaseUrl(liveUrl, name);
  log(`scratch database ${name}: migrating`);
  // The api's own Prisma CLI, by its path in the workspace.
  const prisma = path.join(apiDir, 'node_modules', '.bin', 'prisma');
  const migrated = spawnSync(prisma, ['migrate', 'deploy'], {
    cwd: apiDir,
    env: { ...process.env, DATABASE_URL: url },
    encoding: 'utf8',
  });
  if (migrated.status !== 0) {
    throw new Error(
      `prisma migrate deploy on ${name} failed: ${(migrated.stderr || migrated.stdout).slice(-2000)}`,
    );
  }
  const scratch = clientFor(url);
  try {
    return await fillFromLive(scratch, liveUrl, log);
  } finally {
    await scratch.$disconnect();
  }
}

interface TableColumns {
  schema: string;
  table: string;
  columns: string[];
  identityAlways: boolean;
}

async function baseTables(client: PrismaClient, kind: 'base' | 'foreign'): Promise<TableColumns[]> {
  const rows = await client.$queryRawUnsafe<
    {
      table_schema: string;
      table_name: string;
      column_name: string;
      identity_generation: string | null;
    }[]
  >(
    `SELECT c.table_schema, c.table_name, c.column_name, c.identity_generation
       FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE t.table_type = ${kind === 'foreign' ? "'FOREIGN'" : "'BASE TABLE'"}
        AND c.is_generated = 'NEVER'
        AND ${kind === 'foreign' ? "c.table_schema LIKE 'repeat_src__%'" : APP_SCHEMA_FILTER.replaceAll('table_schema', 'c.table_schema')}
      ORDER BY c.table_schema, c.table_name, c.ordinal_position`,
  );
  const tables = new Map<string, TableColumns>();
  for (const row of rows) {
    const key = `${row.table_schema}.${row.table_name}`;
    const entry = tables.get(key) ?? {
      schema: row.table_schema,
      table: row.table_name,
      columns: [],
      identityAlways: false,
    };
    entry.columns.push(row.column_name);
    if (row.identity_generation === 'ALWAYS') entry.identityAlways = true;
    tables.set(key, entry);
  }
  return [...tables.values()];
}

function foreignSchemaOf(schema: string): string {
  return `repeat_src__${schema}`;
}

async function fillFromLive(
  scratch: PrismaClient,
  liveUrl: string,
  log: (line: string) => void,
): Promise<CopyReport> {
  const live = databaseNameOf(liveUrl);
  const mine = await baseTables(scratch, 'base');
  const schemas = [...new Set(mine.map((t) => t.schema))];
  await scratch.$executeRawUnsafe('CREATE EXTENSION IF NOT EXISTS postgres_fdw');
  await scratch.$executeRawUnsafe(
    `CREATE SERVER repeat_src FOREIGN DATA WRAPPER postgres_fdw OPTIONS (dbname ${literal(live)}, fetch_size '10000')`,
  );
  await scratch.$executeRawUnsafe(
    `CREATE USER MAPPING FOR CURRENT_USER SERVER repeat_src OPTIONS (user ${literal(userOf(liveUrl))})`,
  );
  try {
    // Every schema of ours, imported from the live database as foreign tables beside the
    // scratch's own.
    for (const schema of schemas) {
      const foreign = foreignSchemaOf(schema);
      await scratch.$executeRawUnsafe(`CREATE SCHEMA ${ident(foreign)}`);
      await scratch.$executeRawUnsafe(
        `IMPORT FOREIGN SCHEMA ${ident(schema)} FROM SERVER repeat_src INTO ${ident(foreign)}`,
      );
    }
    const foreignTables = await baseTables(scratch, 'foreign');
    const theirs = new Map(
      foreignTables.map((t) => [`${t.schema.slice('repeat_src__'.length)}.${t.table}`, t]),
    );
    const onlyScratch: string[] = [];
    let rows = 0;
    let tables = 0;
    await scratch.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
        for (const table of mine) {
          const key = `${table.schema}.${table.table}`;
          // The migration history is the scratch's own: the migrations just ran.
          if (key === 'public._prisma_migrations') continue;
          const source = theirs.get(key);
          if (source === undefined) {
            onlyScratch.push(key);
            continue;
          }
          // What the migrations themselves seeded goes first: the live rows are the copy.
          await tx.$executeRawUnsafe(`DELETE FROM ${ident(table.schema)}.${ident(table.table)}`);
          const shared = table.columns.filter((c) => source.columns.includes(c));
          const columns = shared.map((c) => ident(c)).join(', ');
          const from = ident(foreignSchemaOf(table.schema));
          const inserted = await tx.$executeRawUnsafe(
            `INSERT INTO ${ident(table.schema)}.${ident(table.table)} (${columns})` +
              (table.identityAlways ? ' OVERRIDING SYSTEM VALUE' : '') +
              ` SELECT ${columns} FROM ${from}.${ident(table.table)}`,
          );
          rows += inserted;
          tables += 1;
        }
      },
      { timeout: 60 * 60_000, maxWait: 60_000 },
    );
    // A live view is imported as a foreign table too; the scratch has its own from the migrations.
    const viewRows = await scratch.$queryRawUnsafe<{ key: string }[]>(
      `SELECT table_schema || '.' || table_name AS key FROM information_schema.views
        WHERE ${APP_SCHEMA_FILTER}`,
    );
    const views = new Set(viewRows.map((v) => v.key));
    const onlyLive = [...theirs.keys()].filter(
      (key) => !views.has(key) && !mine.some((t) => `${t.schema}.${t.table}` === key),
    );
    await resetSequences(scratch);
    log(`scratch database filled: ${String(tables)} tables, ${String(rows)} rows`);
    return { tables, rows, onlyLive, onlyScratch };
  } finally {
    // The template every execution is cloned from carries no link to the live database.
    for (const schema of schemas) {
      const foreign = ident(foreignSchemaOf(schema));
      await scratch.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${foreign} CASCADE`);
    }
    await scratch.$executeRawUnsafe(
      'DROP USER MAPPING IF EXISTS FOR CURRENT_USER SERVER repeat_src',
    );
    await scratch.$executeRawUnsafe('DROP SERVER IF EXISTS repeat_src CASCADE');
    await scratch.$executeRawUnsafe('DROP EXTENSION IF EXISTS postgres_fdw');
  }
}

// Every sequence a column owns, moved past the highest value the copy put in that column.
async function resetSequences(client: PrismaClient): Promise<void> {
  const owned = await client.$queryRawUnsafe<{ seq: string; tbl: string; col: string }[]>(
    `SELECT s.oid::regclass::text AS seq, t.oid::regclass::text AS tbl, a.attname AS col
       FROM pg_class s
       JOIN pg_depend d ON d.objid = s.oid AND d.deptype IN ('a', 'i')
       JOIN pg_class t ON t.oid = d.refobjid
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
      WHERE s.relkind = 'S'`,
  );
  for (const { seq, tbl, col } of owned) {
    await client.$executeRawUnsafe(
      `SELECT setval(${literal(seq)}, COALESCE((SELECT MAX(${ident(col)}) FROM ${tbl}), 0) + 1, false)`,
    );
  }
}

// ── the rewind ─────────────────────────────────────────────────────────────

export interface RewindTarget {
  changeRequestId: string;
  repositoryId: string;
  // The moment the record was inserted: everything the CR wrote from then on is taken out.
  at: Date;
  runId: string | null;
  // The CR's progress the round ran under (its CR store document's `progress`, one-cr-store 8.6),
  // and the status it implies.
  state: { state: unknown; generation: number; seq: number };
  status: string;
  // Where the re-run's clone and worktree live (relative to SOURCE_ROOT) and its origin.
  clonePath: string;
  repoUrl: string;
  worktreePath: string;
  // The agent the round ran, as its record wrote it (`inputData.execution`): its row is put back
  // to that harness, mode, model and effort — a profile changed since is not the round's.
  agent: {
    id: string;
    harness: string | null;
    mode: string | null;
    model: string | null;
    effort: string | null;
  };
}

export interface RewindReport {
  deleted: Record<string, number>;
  // Records that were still running when the round started (finished at or after it): put back
  // to running, with no output.
  runningAtStart: { id: string; activityType: string }[];
  // Rows of the CR that existed before the round and were changed after it. Their earlier values
  // are not recorded anywhere, so they are kept as they are now — listed, never hidden.
  changedAfter: Record<string, number>;
  // Rows outside any CR (settings, agents, assignments…) changed after the round started.
  globalChangedAfter: Record<string, number>;
  // CR tables not rewound, and why.
  notRewound: Record<string, string>;
  runEndUndone: boolean;
  // The agent row's fields put back to the round's execution, as `field: now → then`.
  agentRestored: string[];
}

// A table's insert time, by preference; a table with none of these cannot be rewound by time.
const TIME_COLUMNS = [
  'created_at',
  'requested_at',
  'started_at',
  'opened_at',
  'at',
  'seen_at',
  'paused_at',
  'captured_at',
];

export async function rewind(client: PrismaClient, target: RewindTarget): Promise<RewindReport> {
  const at = target.at.toISOString();
  const byTable = await columnsByTable(client);
  const runningAtStart = await putBackRunning(client, target.changeRequestId, at);
  const notRewound: Record<string, string> = {};
  const deleted = await deleteWrittenAfter(
    deletesOf(client, byTable, target.changeRequestId, at, notRewound),
  );
  const runEndUndone = await rewindDocument(client, target, target.at);
  await restoreCrRow(client, target, at);
  const agentRestored = await restoreAgent(client, target.agent);
  await client.$executeRawUnsafe(
    `UPDATE organization.repositories SET clone_path = $2, repo_url = $3 WHERE id = $1::uuid`,
    target.repositoryId,
    target.clonePath,
    target.repoUrl,
  );
  const changed = await changedAfterOf(client, byTable, target.changeRequestId, at);
  return {
    deleted,
    runningAtStart,
    changedAfter: changed.cr,
    globalChangedAfter: changed.global,
    notRewound,
    runEndUndone,
    agentRestored,
  };
}

// Every base table of ours and its columns.
async function columnsByTable(client: PrismaClient): Promise<Map<string, Set<string>>> {
  const columns = await client.$queryRawUnsafe<
    { table_schema: string; table_name: string; column_name: string }[]
  >(
    `SELECT c.table_schema, c.table_name, c.column_name
       FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE t.table_type = 'BASE TABLE' AND ${APP_SCHEMA_FILTER.replaceAll('table_schema', 'c.table_schema')}`,
  );
  const byTable = new Map<string, Set<string>>();
  for (const c of columns) {
    const key = `${c.table_schema}.${c.table_name}`;
    const set = byTable.get(key) ?? new Set<string>();
    set.add(c.column_name);
    byTable.set(key, set);
  }
  return byTable;
}

// Records still running when the round started: as the round saw them.
async function putBackRunning(
  client: PrismaClient,
  changeRequestId: string,
  at: string,
): Promise<RewindReport['runningAtStart']> {
  const running = await client.$queryRawUnsafe<{ id: string; activity_type: string }[]>(
    `UPDATE change_requests.activity_records
        SET status = 'in_progress', output_data = NULL, completed_at = NULL, delivered_sha = NULL
      WHERE change_request_id = $1::uuid AND created_at < $2::timestamptz AND completed_at >= $2::timestamptz
      RETURNING id, activity_type`,
    changeRequestId,
    at,
  );
  return running.map((r) => ({ id: r.id, activityType: r.activity_type }));
}

interface Delete {
  name: string;
  run: () => Promise<number>;
}

// Everything the CR wrote from the round's start on, one delete per table. Each delete is its own
// call with its SQL written where it runs, so the schema-reference scanner reads every one
// (`scripts/schema-refs.ts`).
function deletesOf(
  client: PrismaClient,
  byTable: Map<string, Set<string>>,
  cr: string,
  at: string,
  notRewound: Record<string, string>,
): Delete[] {
  const deletes: Delete[] = [];
  for (const [key, cols] of byTable) {
    if (!cols.has('change_request_id')) continue;
    const [schema = '', table = ''] = key.split('.');
    if (schema === 'run_insights') {
      // eslint-disable-next-line security/detect-object-injection -- a table key read from the catalogue
      notRewound[key] = 'run-insights rows are derived records about runs, never read by one';
      continue;
    }
    const time = TIME_COLUMNS.find((c) => cols.has(c));
    if (time === undefined) {
      // eslint-disable-next-line security/detect-object-injection -- a table key read from the catalogue
      notRewound[key] = 'no insert-time column';
      continue;
    }
    deletes.push({
      name: key,
      run: () =>
        client.$executeRawUnsafe(
          `DELETE FROM ${ident(schema)}.${ident(table)} WHERE change_request_id = $1::uuid AND ${ident(time)} >= $2::timestamptz`,
          cr,
          at,
        ),
    });
  }
  return deletes;
}

// Run in passes: a delete a foreign key refuses now (a run row still named by a record) goes
// through once its referrers are gone. A pass that moves nothing refuses the rewind.
async function deleteWrittenAfter(deletes: Delete[]): Promise<Record<string, number>> {
  const deleted = new Map<string, number>();
  let pending = deletes;
  for (let pass = 0; pass < 8 && pending.length > 0; pass++) {
    const refused: Delete[] = [];
    const errors: string[] = [];
    for (const statement of pending) {
      try {
        const n = await statement.run();
        deleted.set(statement.name, (deleted.get(statement.name) ?? 0) + n);
      } catch (error) {
        refused.push(statement);
        errors.push(`${statement.name}: ${errorMessage(error)}`);
      }
    }
    if (refused.length === pending.length)
      throw new Error(`rewind could not delete: ${errors.join(' | ')}`);
    pending = refused;
  }
  if (pending.length > 0)
    throw new Error(`rewind left deletes undone: ${pending.map((d) => d.name).join(', ')}`);
  return Object.fromEntries(deleted);
}

// The run history and the phases live in the CR store document (`cr.doc`, one-cr-store 6.1, 6.2):
// what the CR wrote there from the round's start on goes — a run started since, a round opened
// since (and a step left with no round), a phase made since — the round's run is open again and
// current. Whether the run's end was undone.
export function rewoundRunsAndPhases(
  doc: Record<string, unknown>,
  at: Date,
  runId: string | null,
): { doc: Record<string, unknown>; runEndUndone: boolean } {
  const since = (value: unknown): boolean => typeof value === 'string' && new Date(value) >= at;
  const list = (value: unknown): Record<string, unknown>[] =>
    Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
  let runEndUndone = false;
  const runs = list(doc['runs'])
    .filter((run) => !since(run['startedAt']))
    .map((run) => {
      const steps = list(run['steps']).flatMap((step) => {
        const rounds = list(step['rounds']);
        const kept = rounds.filter((round) => !since(round['openedAt']));
        return rounds.length > 0 && kept.length === 0 ? [] : [{ ...step, rounds: kept }];
      });
      const reopen = run['id'] === runId && since(run['endedAt']);
      if (reopen) runEndUndone = true;
      return { ...run, steps, ...(reopen && { endedAt: null, endReason: null }) };
    });
  const phases = list(doc['phases']).filter((phase) => !since(phase['createdAt']));
  return {
    doc: {
      ...doc,
      ...(doc['runs'] !== undefined && { runs }),
      ...(doc['phases'] !== undefined && { phases }),
      ...(runId !== null && { currentRunId: runId }),
    },
    runEndUndone,
  };
}

async function rewindDocument(
  client: PrismaClient,
  target: RewindTarget,
  at: Date,
): Promise<boolean> {
  const [row] = await client.$queryRawUnsafe<{ doc: Record<string, unknown> }[]>(
    'SELECT doc FROM change_requests.cr WHERE cr_id = $1::uuid',
    target.changeRequestId,
  );
  if (row === undefined) return false;
  const rewound = rewoundRunsAndPhases(row.doc, at, target.runId);
  await client.$executeRawUnsafe(
    'UPDATE change_requests.cr SET doc = $2::jsonb WHERE cr_id = $1::uuid',
    target.changeRequestId,
    JSON.stringify(rewound.doc),
  );
  return rewound.runEndUndone;
}

// The CR row as the round saw it (its current run is its document's, `rewindDocument`): the
// status its state implies, nothing it
// closed later, and the sandbox's worktree. And no pull request: whenever it was opened, a re-run
// must never reach a real one. Then its state projection.
async function restoreCrRow(client: PrismaClient, target: RewindTarget, at: string): Promise<void> {
  await client.$executeRawUnsafe(
    `UPDATE change_requests.change_requests SET
        status = $3,
        completed_at = CASE WHEN completed_at >= $2::timestamptz THEN NULL ELSE completed_at END,
        stopped_at = CASE WHEN stopped_at >= $2::timestamptz THEN NULL ELSE stopped_at END,
        paused_at = CASE WHEN paused_at >= $2::timestamptz THEN NULL ELSE paused_at END,
        released_by = CASE WHEN released_at >= $2::timestamptz THEN NULL ELSE released_by END,
        released_at = CASE WHEN released_at >= $2::timestamptz THEN NULL ELSE released_at END,
        worktree_path = $4,
        pr_url = NULL
      WHERE id = $1::uuid`,
    target.changeRequestId,
    at,
    target.status,
    target.worktreePath,
  );
  // The progress as the round saw it, put back in its CR store document (one-cr-store 8.6) — a
  // sandbox rewind, past the store's rules as every other write here.
  await client.$executeRawUnsafe(
    `UPDATE change_requests.cr
        SET doc = jsonb_set(doc, '{progress}',
                  jsonb_build_object('state', $2::jsonb,
                                     'updatedAt', to_char($3::timestamptz AT TIME ZONE 'UTC',
                                                          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))),
            status = $4
      WHERE cr_id = $1::uuid`,
    target.changeRequestId,
    JSON.stringify(target.state.state),
    at,
    target.status,
  );
}

// The tables this rewind writes itself, left out of what changed after the round.
const REWOUND_HERE = new Set([
  'change_requests.change_requests',
  'change_requests.cr',
  'organization.repositories',
]);

// Rows changed after the round started, by table: the CR's own, and everything else's.
async function changedAfterOf(
  client: PrismaClient,
  byTable: Map<string, Set<string>>,
  cr: string,
  at: string,
): Promise<{ cr: Record<string, number>; global: Record<string, number> }> {
  const own = new Map<string, number>();
  const global = new Map<string, number>();
  for (const [key, cols] of byTable) {
    if (!cols.has('updated_at') || REWOUND_HERE.has(key)) continue;
    const [schema = '', table = ''] = key.split('.');
    const byCr = cols.has('change_request_id');
    const rows = byCr
      ? await client.$queryRawUnsafe<{ n: number }[]>(
          `SELECT COUNT(*)::int AS n FROM ${ident(schema)}.${ident(table)}
            WHERE change_request_id = $1::uuid AND updated_at >= $2::timestamptz`,
          cr,
          at,
        )
      : await client.$queryRawUnsafe<{ n: number }[]>(
          `SELECT COUNT(*)::int AS n FROM ${ident(schema)}.${ident(table)} WHERE updated_at >= $1::timestamptz`,
          at,
        );
    const n = rows[0]?.n ?? 0;
    if (n > 0) (byCr ? own : global).set(key, n);
  }
  return { cr: Object.fromEntries(own), global: Object.fromEntries(global) };
}

async function restoreAgent(client: PrismaClient, agent: RewindTarget['agent']): Promise<string[]> {
  const [row] = await client.$queryRawUnsafe<
    { harness: string; mode: string | null; model: string | null; effort: string | null }[]
  >(
    'SELECT harness, mode, model, effort FROM agent_execution.agents WHERE id = $1::uuid',
    agent.id,
  );
  if (row === undefined) throw new Error(`the round's agent ${agent.id} is not in the database`);
  const restored: string[] = [];
  const fields: [keyof typeof row, string | null][] = [
    ['harness', agent.harness],
    ['mode', agent.mode],
    ['model', agent.model],
    ['effort', agent.effort],
  ];
  for (const [field, then] of fields) {
    const now = new Map(Object.entries(row)).get(field) ?? null;
    if (then === null || then === now) continue;
    await client.$executeRawUnsafe(
      `UPDATE agent_execution.agents SET ${ident(field)} = $2 WHERE id = $1::uuid`,
      agent.id,
      then,
    );
    restored.push(`${field}: ${String(now)} → ${then}`);
  }
  return restored;
}

// ── the git sandbox ────────────────────────────────────────────────────────

// Through simple-git's raw form, which is the one that forwards SAFE_BARE's `-c` options.
async function git(args: string[], cwd?: string): Promise<string> {
  const out = await processGitExecution.client(cwd ?? process.cwd(), SAFE_BARE).raw(args);
  return out.trim();
}

export async function hasCommit(gitDir: string, sha: string): Promise<boolean> {
  try {
    await git(['--git-dir', gitDir, 'cat-file', '-e', `${sha}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

export async function readAtCommit(
  gitDir: string,
  sha: string,
  relPath: string,
): Promise<string | null> {
  try {
    return await processGitExecution
      .client(process.cwd(), SAFE_BARE)
      .raw(['--git-dir', gitDir, 'show', `${sha}:${relPath}`]);
  } catch {
    return null;
  }
}

// The stack's bare clone, copied once (a plain path, so git copies the object store whole —
// commits a later redo left unreferenced included). Never written after.
export async function preparePristine(realBare: string, pristine: string): Promise<void> {
  if (!existsSync(realBare)) throw new Error(`the repository's bare clone ${realBare} is not here`);
  await rm(pristine, { recursive: true, force: true });
  await mkdir(path.dirname(pristine), { recursive: true });
  await git(['clone', '--mirror', '--quiet', realBare, pristine]);
}

// The target branch's tip as of a moment: the newest first-parent commit of origin's branch
// committed at or before it. Git keeps no reflog of a bare's remote-tracking refs, so this is the
// best record there is of where the base stood when the round ran.
export async function branchTipAt(gitDir: string, ref: string, at: Date): Promise<string | null> {
  try {
    const sha = await git([
      '--git-dir',
      gitDir,
      'rev-list',
      '-1',
      '--first-parent',
      `--before=${at.toISOString()}`,
      ref,
    ]);
    return sha === '' ? null : sha;
  } catch {
    return null;
  }
}

export interface SandboxLayout {
  pristine: string;
  origin: string;
  bare: string;
  worktree: string;
  branch: string;
  head: string;
  targetBranch: string;
  // The target branch's tip as the round's origin had it (null: leave origin's).
  targetTip: string | null;
  // `branch.<name>.*` of the stack's bare, copied onto the sandbox's.
  branchConfig: Record<string, string>;
}

// The origin: its branches are what the stack's origin had (the pristine copy's remote-tracking
// refs), with the CR branch at the round's head and the target branch at its tip then.
async function sandboxOrigin(layout: SandboxLayout): Promise<void> {
  await git(['clone', '--mirror', '--quiet', layout.pristine, layout.origin]);
  const tracking = await git([
    '--git-dir',
    layout.origin,
    'for-each-ref',
    '--format=%(refname) %(objectname)',
    'refs/remotes/origin/',
  ]);
  const heads: [string, string][] = [];
  for (const line of tracking.split('\n')) {
    const [ref, sha] = line.split(' ');
    if (ref === undefined || sha === undefined || ref.endsWith('/HEAD')) continue;
    heads.push([ref.slice('refs/remotes/origin/'.length), sha]);
  }
  heads.push([layout.branch, layout.head]);
  if (layout.targetTip !== null) heads.push([layout.targetBranch, layout.targetTip]);
  for (const [name, sha] of heads)
    await git(['--git-dir', layout.origin, 'update-ref', `refs/heads/${name}`, sha]);
}

// A fresh sandbox for one execution: the origin, a bare cloned from it with Rogo's fetch layout
// and its delivered-tree and redo refs, and the CR worktree on the CR branch at the round's head.
export async function freshSandbox(layout: SandboxLayout): Promise<void> {
  await rm(layout.origin, { recursive: true, force: true });
  await rm(layout.bare, { recursive: true, force: true });
  await rm(path.dirname(layout.worktree), { recursive: true, force: true });
  await mkdir(path.dirname(layout.bare), { recursive: true });
  await sandboxOrigin(layout);
  const bare = ['--git-dir', layout.bare];
  await git(['clone', '--bare', '--quiet', layout.origin, layout.bare]);
  await git([...bare, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*']);
  await git([...bare, 'fetch', '--quiet', 'origin', '+refs/rogo/*:refs/rogo/*']);
  await git([...bare, 'fetch', '--quiet', 'origin']);
  for (const [key, value] of Object.entries(layout.branchConfig))
    await git([...bare, 'config', key, value]);
  await mkdir(path.dirname(layout.worktree), { recursive: true });
  await git([...bare, 'worktree', 'add', '--quiet', layout.worktree, layout.branch]);
  const head = await git(['rev-parse', 'HEAD'], layout.worktree);
  if (head !== layout.head)
    throw new Error(`sandbox worktree is at ${head}, not the round's head ${layout.head}`);
}

// Today's documents on the recorded round (`--documents-from`): the sandbox worktree's `_rogo/` is
// replaced by that repository's, so the run reads them; its status shows the change, and the input
// hash moves under `sections` (accepted by name with `--accept-drift`).
export async function overlayDocuments(worktree: string, from: string): Promise<void> {
  const target = path.join(worktree, '_rogo');
  await rm(target, { recursive: true, force: true });
  await cp(path.join(from, '_rogo'), target, { recursive: true });
}

export async function branchConfigOf(
  realBare: string,
  branch: string,
): Promise<Record<string, string>> {
  const escaped = branch.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  try {
    const listed = await git([
      '--git-dir',
      realBare,
      'config',
      '--get-regexp',
      String.raw`^branch\.` + escaped + String.raw`\.`,
    ]);
    return Object.fromEntries(
      listed
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => {
          const space = line.indexOf(' ');
          return [line.slice(0, space), line.slice(space + 1)];
        }),
    );
  } catch {
    return {};
  }
}

// HEAD, the porcelain status and the untracked files of a worktree: what the run's reads of it
// start from.
export async function worktreeFacts(
  worktree: string,
): Promise<{ head: string; status: string; untracked: string }> {
  return {
    head: await git(['rev-parse', 'HEAD'], worktree),
    status: await git(['status', '--porcelain=v1', '--untracked-files=all'], worktree),
    untracked: await git(['ls-files', '--others', '--exclude-standard'], worktree),
  };
}
