// temporal:probe — which activity result sizes the Temporal server a stack points at accepts.
//
//   pnpm temporal:probe -- --mb 1 --mb 3 --mb 3.6      # ROGO_CR_ENV=local for the local stack
//
// For each `--mb <n>` (decimals allowed) it runs one workflow whose activity returns a string of
// n MB (n × 1,000,000 bytes), and prints `<n> MB pass` or `<n> MB FAIL <server error>`. The worker
// runs on its own task queue (`limits-probe-<random>`) and is shut down at the end; nothing here
// touches a Rogo table or a change request's queue. It talks to the real server, so the answer is
// the dynamic config that server has loaded (`docker/temporal/dynamicconfig.yaml`), not a test
// server's defaults.
//
// Reads TEMPORAL_ADDRESS / TEMPORAL_NAMESPACE directly rather than booting the server's env
// validation, like the other standalone scripts.

import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client, Connection } from '@temporalio/client';
import { DefaultLogger, NativeConnection, Runtime, Worker } from '@temporalio/worker';
import type { ProbeActivities } from './temporal-limits-probe.workflow.js';

const MB = 1_000_000;

function parseSizes(argv: readonly string[]): number[] {
  const sizes: number[] = [];
  argv.forEach((arg, i) => {
    if (arg !== '--mb') return;
    const raw = argv.at(i + 1) ?? '';
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0)
      throw new Error(`--mb needs a positive number, got '${raw}'`);
    sizes.push(n);
  });
  return sizes;
}

// The deepest message in an error's cause chain: the server's own words sit at the bottom of
// WorkflowFailedError → ActivityFailure → ApplicationFailure.
function rootMessage(error: unknown): string {
  let current: unknown = error;
  let message = String(error);
  while (current instanceof Error) {
    message = current.message;
    current = current.cause;
  }
  return message;
}

const activities: ProbeActivities = {
  probeResult: (bytes) => Promise.resolve('x'.repeat(bytes)),
};

async function main(): Promise<void> {
  const sizes = parseSizes(process.argv.slice(2));
  if (sizes.length === 0) {
    console.error('usage: temporal-limits-probe --mb <n> [--mb <n> ...]');
    process.exit(2);
  }
  const address = process.env['TEMPORAL_ADDRESS'] ?? 'localhost:7233';
  const namespace = process.env['TEMPORAL_NAMESPACE'] ?? 'default';
  const taskQueue = `limits-probe-${randomUUID().slice(0, 8)}`;

  // The SDK's per-state INFO lines would bury the one line per size.
  Runtime.install({ logger: new DefaultLogger('ERROR') });
  const nativeConnection = await NativeConnection.connect({ address });
  const worker = await Worker.create({
    connection: nativeConnection,
    namespace,
    taskQueue,
    workflowsPath: fileURLToPath(new URL('temporal-limits-probe.workflow.ts', import.meta.url)),
    activities,
  });
  const connection = await Connection.connect({ address });
  const client = new Client({ connection, namespace });

  console.log(`temporal:probe — ${address} namespace ${namespace}, task queue ${taskQueue}`);
  let failed = 0;
  await worker.runUntil(async () => {
    for (const mb of sizes) {
      const bytes = Math.round(mb * MB);
      try {
        await client.workflow.execute('limitsProbeWorkflow', {
          taskQueue,
          workflowId: `${taskQueue}-${String(bytes)}`,
          args: [bytes],
          workflowExecutionTimeout: '2 minutes',
        });
        console.log(`${String(mb)} MB pass`);
      } catch (error) {
        failed++;
        console.log(`${String(mb)} MB FAIL ${rootMessage(error)}`);
      }
    }
  });
  await connection.close();
  await nativeConnection.close();
  console.log(`${String(sizes.length - failed)} passed, ${String(failed)} failed`);
}

await main();
