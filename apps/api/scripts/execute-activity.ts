// CLI entry point for one-shot activity execution. Wires the full infra
// graph, runs the executor, prints the JSON result, and shuts down all
// handles in a finally block (P4-D15) so `docker exec ... exec:activity`
// doesn't hang the e2e suite.
//
//   pnpm exec:activity -- --cr <uuid> --activity <type> [--correlation <id>]

import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';

import { getActivityExecutor } from '../src/change-requests/core/ports/ActivityExecutor.port.js';
import {
  type InfrastructureHandles,
  wireInfrastructurePorts,
} from '../src/infrastructure/wiring.js';

interface CliArgs {
  cr: string;
  activity: string;
  correlation: string;
}

function parse(): CliArgs {
  const { values } = parseArgs({
    options: {
      cr: { type: 'string' },
      activity: { type: 'string' },
      correlation: { type: 'string' },
    },
  });
  if (!values.cr || !values.activity) {
    console.error('Usage: exec:activity -- --cr <uuid> --activity <type> [--correlation <id>]');
    process.exit(2);
  }
  return {
    cr: values.cr,
    activity: values.activity,
    correlation: values.correlation ?? `cli_${randomUUID()}`,
  };
}

async function main(): Promise<void> {
  const args = parse();
  let handles: InfrastructureHandles | undefined;
  try {
    handles = await wireInfrastructurePorts();
    const result = await getActivityExecutor().execute({
      correlationId: args.correlation,
      activityType: args.activity,
      changeRequestId: args.cr,
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    if (handles) {
      try {
        await handles.stopEventDelivery();
      } catch {
        // ignore shutdown errors — surface the original failure
      }
      try {
        await handles.database.close();
      } catch {
        // ignore shutdown errors — surface the original failure
      }
      try {
        handles.redisClient.disconnect();
      } catch {
        // ignore
      }
      try {
        await handles.temporalConnection.close();
      } catch {
        // ignore
      }
      // The loopback host for ACP session tools is listening from wiring on;
      // left open, it keeps this process alive after the result is printed.
      try {
        await handles.sessionToolHost.close();
      } catch {
        // ignore
      }
    }
  }
}

await main();
