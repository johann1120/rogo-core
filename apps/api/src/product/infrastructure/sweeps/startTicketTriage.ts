import { getLogger } from '../../../logger.js';
import { noteSweepFailure, startSweep } from '../../../run-context.js';
import type { ISweepLeases } from '../../../shared/core/ports/SweepLeases.port.js';
import type {
  TicketBoardConnection,
  TicketBoardConnections,
} from '../../core/ports/TicketBoardConnections.port.js';

import {
  TICKET_TRIAGE_LEASE_TTL_MS,
  ticketTriageLeaseKey,
} from '../../core/tickets/triage-lease.js';

const PASS_MARGIN_MS = 60_000;
const TICK_MS = 30_000;

export interface TicketTriageSweepDeps {
  readonly service: { pass(connectionId: string, signal: AbortSignal): Promise<unknown> };
  readonly connections: Pick<TicketBoardConnections, 'enabled'>;
  readonly leases: ISweepLeases;
  readonly holder: string;
  readonly enabled: () => Promise<boolean>;
  readonly intervalMs: (customerId: string) => Promise<number>;
  readonly failed: (connectionId: string, error: unknown) => void;
  readonly now?: () => number;
  readonly leaseTtlMs?: number;
  readonly passMarginMs?: number;
}

export class TicketTriageSweep {
  private readonly due = new Map<string, number>();

  constructor(private readonly deps: TicketTriageSweepDeps) {}

  async tick(): Promise<void> {
    if (!(await this.deps.enabled())) return;
    const connections = await this.deps.connections.enabled();
    for (const id of this.due.keys())
      if (!connections.some((connection) => connection.id === id)) this.due.delete(id);
    for (const connection of connections) await this.one(connection);
  }

  private async one(connection: TicketBoardConnection): Promise<void> {
    const now = (this.deps.now ?? Date.now)();
    if (now < (this.due.get(connection.id) ?? 0)) return;
    const ttl = this.deps.leaseTtlMs ?? TICKET_TRIAGE_LEASE_TTL_MS;
    const key = ticketTriageLeaseKey(connection.id);
    try {
      this.due.set(connection.id, now + (await this.deps.intervalMs(connection.customerId)));
      if (!(await this.deps.leases.acquire(key, this.deps.holder, ttl))) return;
      try {
        await this.deps.service.pass(
          connection.id,
          AbortSignal.timeout(Math.max(1, ttl - (this.deps.passMarginMs ?? PASS_MARGIN_MS))),
        );
      } finally {
        await this.deps.leases.release(key, this.deps.holder);
      }
    } catch (error) {
      this.deps.failed(connection.id, error);
    }
  }
}

export function startTicketTriage(
  deps: Omit<TicketTriageSweepDeps, 'failed'>,
  tickMs = TICK_MS,
): () => void {
  const triage = new TicketTriageSweep({
    ...deps,
    failed: (connectionId, error) => {
      noteSweepFailure();
      getLogger().warn({ err: error, connectionId }, 'product.tickets.pass_failed');
    },
  });
  const sweep = startSweep({
    name: 'product_ticket_triage',
    intervalMs: tickMs,
    initial: false,
    overlap: 'skip',
    shutdown: 'drain',
    work: () =>
      triage.tick().catch((error: unknown) => {
        noteSweepFailure();
        getLogger().warn({ err: error }, 'product.tickets.sweep_failed');
      }),
  });
  return () => {
    sweep.stop();
  };
}

export {
  TICKET_TRIAGE_LEASE_TTL_MS,
  ticketTriageLeaseKey,
} from '../../core/tickets/triage-lease.js';
