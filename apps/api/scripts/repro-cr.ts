// C3 — Temporal time-travel replay. `pnpm repro:cr <workflowId>` downloads a
// workflow's exact event history from the server and replays it against the
// CURRENT workflow code via Worker.runReplayHistory — offline (no activities
// re-run), deterministic, breakpoint-able. This is the ONLY authoritative
// backend repro: the event_log/snapshot is a downstream projection, not
// replayable. A command-mismatch (non-determinism vs current code) surfaces as a
// structured ReplayError an agent can act on.
//
// `--save <name>` also writes the history to test/fixtures/histories/<name>.json
// (see src/change-requests/infrastructure/temporal/history-fixture.ts for the two on-disk
// forms) so it joins the replay gate. `pnpm histories:capture` does the same
// for a whole corpus by CR number, children included.
//
// Run from the host via scripts/repro-cr.sh — so it reads TEMPORAL_* directly,
// never ../src/env.js (which validates a full server env this tool lacks).

import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { errorMessage } from '@rogo/api-schemas/primitives';
import { Client, Connection } from '@temporalio/client';
import { Worker } from '@temporalio/worker';

import { encodeHistoryFixture } from '../src/change-requests/infrastructure/temporal/history-fixture.js';

const ADDRESS = process.env['TEMPORAL_ADDRESS'] ?? 'localhost:7233';
const NAMESPACE = process.env['TEMPORAL_NAMESPACE'] ?? 'default';

// The workflows entry the worker bundles. Prefer .js (built) else .ts (tsx dev).
function resolveWorkflowsPath(): string {
  const base = new URL(
    '../src/change-requests/infrastructure/temporal/workflows/',
    import.meta.url,
  );
  const js = fileURLToPath(new URL('index.js', base));
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- constant-derived path.
  if (existsSync(js)) return js;
  return fileURLToPath(new URL('index.ts', base));
}

function parseArgs(argv: readonly string[]): { workflowId: string; save?: string } {
  const positional: string[] = [];
  let save: string | undefined;
  let expectSave = false;
  for (const arg of argv) {
    if (expectSave) {
      save = arg;
      expectSave = false;
    } else if (arg === '--save') {
      expectSave = true;
    } else {
      positional.push(arg);
    }
  }
  const workflowId = positional[0] ?? '';
  return save === undefined ? { workflowId } : { workflowId, save };
}

const { workflowId, save } = parseArgs(process.argv.slice(2));
if (!workflowId) {
  console.error('usage: tsx scripts/repro-cr.ts <workflowId> [--save <fixtureName>]');
  process.exit(1);
}

try {
  console.error(`repro:cr — connecting to Temporal at ${ADDRESS} (ns=${NAMESPACE})`);
  const connection = await Connection.connect({ address: ADDRESS });
  try {
    const client = new Client({ connection, namespace: NAMESPACE });
    const history = await client.workflow.getHandle(workflowId).fetchHistory();
    console.error(`repro:cr — fetched ${String(history.events?.length ?? 0)} history events`);

    // Replay FIRST — that is the verdict that matters. A --save serialization
    // hiccup must never mask it.
    console.error('repro:cr — replaying against current workflow code…');
    const workflowsPath = resolveWorkflowsPath();
    await Worker.runReplayHistory(
      {
        workflowsPath,
        interceptors: {
          workflowModules: [
            path.resolve(
              path.dirname(workflowsPath),
              '..',
              `workflow-generation-interceptor${path.extname(workflowsPath)}`,
            ),
          ],
        },
      },
      history,
      workflowId,
    );
    console.log(
      `repro:cr OK — ${workflowId} replays cleanly against current code (no non-determinism)`,
    );

    if (save !== undefined) {
      const dir = fileURLToPath(new URL('../test/fixtures/histories/', import.meta.url));
      const file = path.join(dir, save.endsWith('.json') ? save : `${save}.json`);
      // dir/file are constant-derived + an operator-supplied fixture name — not user input.
      /* eslint-disable security/detect-non-literal-fs-filename */
      await mkdir(dir, { recursive: true });
      const encoded = encodeHistoryFixture(history, { workflowId });
      await writeFile(file, encoded.text, 'utf8');
      /* eslint-enable security/detect-non-literal-fs-filename */
      console.error(`repro:cr — saved fixture (${encoded.form}) → ${file}`);
    }
  } finally {
    await connection.close();
  }
} catch (error) {
  // ReplayError (command mismatch) lands here — print it as the actionable signal.
  console.error('repro:cr FAILED —', errorMessage(error));
  process.exit(1);
}
