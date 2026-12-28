import { randomUUID } from 'node:crypto';
import { getLogger } from '../../../logger.js';
import { noteSweepFailure, startSweep } from '../../../run-context.js';
import { historyEvent, withHistory } from '../../../shared/core/domain/question-history.js';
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

function passResult(summary: unknown) {
  if (typeof summary !== 'object' || summary === null || !('status' in summary)) return 'ok';
  if (summary.status === 'refused') return 'refused';
  if (summary.status === 'stopped') return 'cancelled';
  if (summary.status === 'disabled') return 'skipped';
  return 'ok';
}

export class TicketTriageSweep {
  private readonly due = new Map<string, number>();

  constructor(private readonly deps: TicketTriageSweepDeps) {}

  async tick(): Promise<void> {
    return withHistory({ sweepId: randomUUID() }, async () => {
      try {
        await this.poll();
      } catch (error) {
        historyEvent({
          stage: 'poll',
          operation: 'sweep',
          result: 'failed',
          cause: 'sweep_failed',
          action: 'next_sweep',
        });
        throw error;
      }
    });
  }

  private async poll() {
    if (!(await this.deps.enabled())) {
      historyEvent({
        stage: 'poll',
        operation: 'sweep',
        result: 'skipped',
        enabled: false,
        cause: 'disabled',
      });
      return;
    }
    const connections = await this.deps.connections.enabled();
    for (const id of this.due.keys())
      if (!connections.some((connection) => connection.id === id)) this.due.delete(id);
    historyEvent({
      stage: 'poll',
      operation: 'sweep',
      result: 'ok',
      enabled: true,
      count: connections.length,
    });
    for (const connection of connections)
      await withHistory(
        {
          connectionId: connection.id,
          customerId: connection.customerId,
          boardId: connection.ticketsBoardId,
          developmentBoardId: connection.developmentBoardId,
          trigger: 'scheduled',
          enabled: connection.enabled,
          cutoff: connection.triageFrom.toISOString(),
        },
        () => this.one(connection),
      );
  }

  private async one(connection: TicketBoardConnection): Promise<void> {
    const now = (this.deps.now ?? Date.now)();
    const due = this.due.get(connection.id) ?? 0;
    const step = { stage: 'poll', operation: 'pass' };
    if (now < due) {
      historyEvent({
        ...step,
        result: 'skipped',
        cause: 'not_due',
        nextCheck: new Date(due).toISOString(),
      });
      return;
    }
    const ttl = this.deps.leaseTtlMs ?? TICKET_TRIAGE_LEASE_TTL_MS;
    const key = ticketTriageLeaseKey(connection.id);
    try {
      const next = now + (await this.deps.intervalMs(connection.customerId));
      this.due.set(connection.id, next);
      const nextCheck = new Date(next).toISOString();
      if (!(await this.deps.leases.acquire(key, this.deps.holder, ttl))) {
        historyEvent({ ...step, result: 'skipped', cause: 'locked', locked: true, nextCheck });
        return;
      }
      try {
        const limitMs = Math.max(1, ttl - (this.deps.passMarginMs ?? PASS_MARGIN_MS));
        historyEvent({
          ...step,
          result: 'started',
          locked: false,
          nextCheck,
          limitMs,
          configuredLimit: ttl,
          unit: 'ms',
        });
        const summary = await withHistory({ nextCheck, locked: false }, () =>
          this.deps.service.pass(connection.id, AbortSignal.timeout(limitMs)),
        );
        const result = passResult(summary);
        historyEvent({
          ...step,
          result,
          nextCheck,
          elapsedMs: (this.deps.now ?? Date.now)() - now,
        });
      } finally {
        await this.deps.leases.release(key, this.deps.holder);
      }
    } catch (error) {
      historyEvent({
        ...step,
        result: 'failed',
        cause: 'pass_failed',
        elapsedMs: (this.deps.now ?? Date.now)() - now,
        action: 'next_sweep',
      });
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
