// Capture (or refresh) the replay corpus in test/fixtures/histories/ from a
// running stack, by CR number (architecture-review Phase 3).
//
//   ROGO_API_URL=http://localhost:4600 TEMPORAL_ADDRESS=localhost:7234 \
//     pnpm histories:capture 12=cancelled 14=multi-phase-completed …
//   … pnpm histories:capture --list        # recent CR workflows on that stack
//
// Each `<crNumber>=<name>` (or `<workflowId>=<name>`) fetches the CR's
// workflow history AND every child workflow's (none since Phase 7), replays
// them all against the CURRENT workflow code, and only then writes
// `<name>.json` + `<name>--<child>.json` — a fixture that does not replay is
// not a fixture. Existing files for that name are removed first, so a refresh
// cannot leave a stale child behind.
//
// Both addresses are REQUIRED: this tool points at whichever stack produced
// the run, and a default would silently capture from the wrong one.

import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client, Connection, type WorkflowExecutionInfo } from '@temporalio/client';
import type proto from '@temporalio/proto';
import { Worker } from '@temporalio/worker';

import {
  decodeHistoryFixtureWithMetadata,
  encodeHistoryFixture,
  LEGACY_REPLAY_WORKFLOW_ID,
} from '../src/change-requests/infrastructure/temporal/history-fixture.js';

type History = proto.temporal.api.history.v1.IHistory;

const HISTORY_DIR = fileURLToPath(new URL('../test/fixtures/histories/', import.meta.url));
const WORKFLOWS_PATH = fileURLToPath(
  new URL('../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);

function requireEnv(name: string, example: string): string {
  // eslint-disable-next-line security/detect-object-injection -- env var name is a literal from the two call sites
  const value = process.env[name];
  if (value === undefined || value === '') {
    console.error(`histories:capture — ${name} is required (e.g. ${name}=${example})`);
    process.exit(2);
  }
  return value;
}

interface Target {
  key: string; // crNumber or workflowId
  name: string;
}

function parseArgs(argv: readonly string[]): { list: boolean; targets: Target[] } {
  const targets: Target[] = [];
  let list = false;
  for (const arg of argv) {
    if (arg === '--list') {
      list = true;
      continue;
    }
    const eq = arg.indexOf('=');
    if (eq <= 0 || eq === arg.length - 1) {
      console.error(`histories:capture — expected <crNumber|workflowId>=<name>, got '${arg}'`);
      process.exit(2);
    }
    const name = arg.slice(eq + 1);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
      console.error(`histories:capture — fixture name '${name}' must be kebab-case`);
      process.exit(2);
    }
    targets.push({ key: arg.slice(0, eq), name });
  }
  return { list, targets };
}

interface CrRow {
  id: string;
  crNumber: number;
  status: string;
}

async function resolveWorkflowId(apiUrl: string, key: string): Promise<string> {
  if (key.startsWith('cr-')) return key;
  const wanted = Number(key);
  if (!Number.isInteger(wanted)) {
    throw new TypeError(`'${key}' is neither a CR number nor a workflow id`);
  }
  let cursor: string | undefined;
  do {
    const url = new URL('/api/change-requests', apiUrl);
    url.searchParams.set('limit', '100');
    if (cursor !== undefined) url.searchParams.set('cursor', cursor);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`GET ${url.toString()} → ${String(res.status)}`);
    const page = (await res.json()) as { data: CrRow[]; nextCursor?: string | null };
    const hit = page.data.find((cr) => cr.crNumber === wanted);
    if (hit) return `cr-${hit.id}`;
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  throw new Error(`no change request with number ${String(wanted)} at ${apiUrl}`);
}

async function listRecent(client: Client): Promise<void> {
  // The default (SQL) visibility store rejects ORDER BY — sort here.
  const rows: WorkflowExecutionInfo[] = [];
  for await (const info of client.workflow.list({ query: `WorkflowType = "crWorkflow"` })) {
    rows.push(info);
  }
  rows.sort((a, b) => b.startTime.getTime() - a.startTime.getTime());
  for (const r of rows.slice(0, 30)) {
    const closed = r.closeTime ? `  closed ${r.closeTime.toISOString()}` : '';
    console.log(
      `${r.workflowId}  ${r.status.name.padEnd(10)}  started ${r.startTime.toISOString()}${closed}`,
    );
  }
}

async function fetchFamily(
  client: Client,
  workflowId: string,
): Promise<{ workflowId: string; history: History }[]> {
  const family = [
    { workflowId, history: await client.workflow.getHandle(workflowId).fetchHistory() },
  ];
  for await (const child of client.workflow.list({ query: `ParentWorkflowId = "${workflowId}"` })) {
    family.push({
      workflowId: child.workflowId,
      history: await client.workflow.getHandle(child.workflowId, child.runId).fetchHistory(),
    });
  }
  return family;
}

async function replayAll(
  histories: { workflowId: string; history: History; fixtureName?: string }[],
): Promise<string[]> {
  const failures: string[] = [];
  let index = 0;
  for await (const result of Worker.runReplayHistories(
    {
      workflowsPath: WORKFLOWS_PATH,
      interceptors: {
        workflowModules: [
          fileURLToPath(
            new URL(
              '../src/change-requests/infrastructure/temporal/workflow-generation-interceptor.ts',
              import.meta.url,
            ),
          ),
        ],
      },
    },
    histories,
  )) {
    const fixture = histories[index++];
    if (result.error)
      failures.push(`${fixture?.fixtureName ?? result.workflowId}: ${result.error.message}`);
  }
  return failures;
}

function fixtureFile(name: string, parentId: string, workflowId: string): string {
  const suffix = workflowId === parentId ? '' : `--${workflowId.slice(parentId.length + 1)}`;
  return path.join(HISTORY_DIR, `${name}${suffix}.json`);
}

// Simulations can export real, replay-verified server histories before their ephemeral server
// shuts down. Import them through the same batch replay gate, with no running API required.
/* eslint-disable security/detect-non-literal-fs-filename -- Explicit operator capture directory and validated kebab-case fixture basenames. */
async function importCapturedDirectory(directory: string): Promise<void> {
  const captured = await readdir(directory);
  const names = captured
    .filter((name) => /^[a-z0-9][a-z0-9-]*\.json$/.test(name))
    .toSorted((a, b) => a.localeCompare(b));
  if (names.length === 0) throw new Error('capture directory contains no histories');
  const histories = await Promise.all(
    names.map(async (name) => {
      const decoded = decodeHistoryFixtureWithMetadata(
        await readFile(path.join(directory, name), 'utf8'),
      );
      return {
        fixtureName: name.slice(0, -5),
        workflowId: decoded.workflowId ?? LEGACY_REPLAY_WORKFLOW_ID,
        recordedWorkflowId: decoded.workflowId,
        history: decoded.history,
      };
    }),
  );
  const failures = await replayAll(histories);
  if (failures.length > 0)
    throw new Error(`histories:capture refused batch:\n${failures.join('\n')}`);
  await mkdir(HISTORY_DIR, { recursive: true });
  for (const item of histories)
    await writeFile(
      path.join(HISTORY_DIR, `${item.fixtureName}.json`),
      encodeHistoryFixture(
        item.history,
        item.recordedWorkflowId === undefined ? undefined : { workflowId: item.recordedWorkflowId },
      ).text,
      'utf8',
    );
  console.log(
    `histories:capture OK — ${String(histories.length)} real server histories imported, all replay clean`,
  );
}

/* eslint-enable security/detect-non-literal-fs-filename */

if (process.argv[2] === '--from-dir') {
  const directory = process.argv[3];
  if (directory === undefined || process.argv.length !== 4)
    throw new Error('usage: histories:capture --from-dir <capture-directory>');
  await importCapturedDirectory(directory);
} else {
  const { list, targets } = parseArgs(process.argv.slice(2));
  const temporalAddress = requireEnv('TEMPORAL_ADDRESS', 'localhost:7234');
  const apiUrl = list ? '' : requireEnv('ROGO_API_URL', 'http://localhost:4600');
  if (!list && targets.length === 0) {
    console.error('usage: histories:capture <crNumber|workflowId>=<name> … | --list');
    process.exit(2);
  }

  const connection = await Connection.connect({ address: temporalAddress });
  try {
    const client = new Client({ connection });
    if (list) {
      await listRecent(client);
    } else {
      // Resolve + fetch everything first, replay everything once (one bundle),
      // write only when the whole batch is green.
      const batches: {
        target: Target;
        parentId: string;
        family: { workflowId: string; history: History }[];
      }[] = [];
      for (const target of targets) {
        const parentId = await resolveWorkflowId(apiUrl, target.key);
        const family = await fetchFamily(client, parentId);
        console.error(
          `histories:capture — ${target.name}: ${parentId} + ${String(family.length - 1)} child workflow(s), ${String(family.reduce((n, f) => n + (f.history.events?.length ?? 0), 0))} events`,
        );
        batches.push({ target, parentId, family });
      }
      const failures = await replayAll(batches.flatMap((b) => b.family));
      if (failures.length > 0) {
        console.error(
          `histories:capture FAILED — not replayable against current code:\n  ${failures.join('\n  ')}`,
        );
        process.exit(1);
      }
      /* eslint-disable security/detect-non-literal-fs-filename -- constant dir + operator-supplied fixture names */
      await mkdir(HISTORY_DIR, { recursive: true });
      for (const { target, parentId, family } of batches) {
        for (const stale of await readdir(HISTORY_DIR)) {
          if (stale === `${target.name}.json` || stale.startsWith(`${target.name}--`)) {
            await rm(path.join(HISTORY_DIR, stale));
          }
        }
        // A re-run child (a resumed intake) reuses its workflow id with a new
        // run id — keep every run, numbered, instead of overwriting the file.
        const seen = new Map<string, number>();
        for (const member of family) {
          const runs = (seen.get(member.workflowId) ?? 0) + 1;
          seen.set(member.workflowId, runs);
          const base = fixtureFile(target.name, parentId, member.workflowId);
          const file = runs === 1 ? base : base.replace(/\.json$/, `--run${String(runs)}.json`);
          const encoded = encodeHistoryFixture(member.history, { workflowId: member.workflowId });
          await writeFile(file, encoded.text, 'utf8');
          console.error(`histories:capture — wrote ${path.basename(file)} (${encoded.form})`);
        }
      }
      /* eslint-enable security/detect-non-literal-fs-filename */
      console.log(
        `histories:capture OK — ${String(batches.length)} fixture(s) refreshed, all replay clean`,
      );
    }
  } finally {
    await connection.close();
  }
}
