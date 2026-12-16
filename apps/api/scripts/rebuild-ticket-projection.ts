// One-off repair: re-derive an already-resolved ticket's read-model from git
// alone (`core/reconcile/reconcile-ticket.ts`'s `rebuildTicketProjection`).
// Needed when a projection bug is fixed AFTER a ticket already resolved —
// the DB copy stays wrong until something re-derives it from the committed
// truth, because nothing re-runs on an already-resolved ticket automatically.
//
//   docker compose exec api pnpm --filter @rogo/api exec tsx scripts/rebuild-ticket-projection.ts -- --ticket <uuid>

import { parseArgs } from 'node:util';

import { rebuildTicketProjection } from '../src/change-requests/core/reconcile/reconcile-ticket.js';
import {
  type InfrastructureHandles,
  wireInfrastructurePorts,
} from '../src/infrastructure/wiring.js';

function parse(): { ticket: string } {
  const { values } = parseArgs({ options: { ticket: { type: 'string' } } });
  if (!values.ticket) {
    console.error('Usage: rebuild-ticket-projection.ts -- --ticket <uuid>');
    process.exit(2);
  }
  return { ticket: values.ticket };
}

async function main(): Promise<void> {
  const args = parse();
  let handles: InfrastructureHandles | undefined;
  try {
    handles = await wireInfrastructurePorts();
    const result = await rebuildTicketProjection(args.ticket);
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
    }
  }
}

await main();
