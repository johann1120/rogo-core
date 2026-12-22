import { noteSweepFailure } from '../../../run-context.js';
// The agent signals (_plans/change-request-agent-interface.md, 5.1–5.3): what the consumer and the
// sweep run. An event the watch reads re-reads its change request — its in-flight item, or its
// ending — and the watch (`watch.ts`) decides the signal against the newest one written; the
// outbox writes it under its unique cause key; the relay publishes what is unpublished to
// `rogo:events`, one process at a time, with the row's id as the event id. The outbox is shared with
// the work tracking interface (platform/core/agent-signals/): this one reads, relays and lists only
// the `cr.signal.*` rows (`cr-signal-rows.ts`), and relays on the default lane.
//
// The sweep, once a minute, does the same over every customer's work in flight — the time-based
// causes (`quiet`, `not_picked_up`, `cannot_replay`, `paused_long`) no event announces, and any
// other cause whose event was read before the state it announced was visible — and over the change
// requests that ended since the last sweep, so a terminal event the consumer missed is still
// signalled. Then it publishes what is unpublished.
//
// Nothing here throws to its caller: a failure is logged and the sweep is the backstop.

import { randomUUID } from 'node:crypto';

import type { CrSignalType, InFlightChangeRequest } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import type { SignalOutbox } from '../../../platform/core/agent-signals/SignalOutbox.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { WorkflowEvent } from '../domain/workflow.js';
import {
  CR_SIGNAL_PREFIX,
  type CrSignalRow,
  crSignalRow,
  crSubject,
  newCrSignal,
} from './cr-signal-rows.js';
import { type FactsExtraSources, factsExtraOf } from './facts-extra.js';
import {
  type CrEnding,
  type PendingApproval,
  type SignalDraft,
  sourceOf,
  watchCause,
  watchEnding,
} from './watch.js';

// A change request's status and PR from its canonical checkpoint.
export interface CrEndingRow {
  changeRequestId: string;
  // `completed | failed | cancelled`; anything else has not ended.
  status: string;
  prUrl: string | null;
  // Its terminal lifecycle.at, or projection timestamp while still active.
  updatedAt: Date;
}

export interface AgentSignalsDeps {
  outbox: SignalOutbox;
  publish(event: WorkflowEvent): Promise<void>;
  // The change request's customer; null when it is gone or has none.
  customerOf(changeRequestId: string): Promise<string | null>;
  // Every customer, as the sweep walks them.
  customers(): Promise<string[]>;
  // A customer's change requests in flight (open work: no `done`).
  inFlight(customerId: string, viewer: Viewer): Promise<InFlightChangeRequest[]>;
  // The change request's row as its ending reads it; null when it is gone.
  endingOf(changeRequestId: string): Promise<CrEndingRow | null>;
  // Canonical terminal change requests whose lifecycle.at is at or after `since`, at most `limit`.
  endedSince(since: Date, limit: number): Promise<CrEndingRow[]>;
  // The newest approval request pending on the change request, with its web page.
  pendingApproval(changeRequestId: string): Promise<PendingApproval | null>;
  // What a cause's key needs beyond the in-flight item: the run a stranded step waits in, the
  // parked gate's phase (`facts-extra.ts`; `portFactsExtraSources` in the api).
  factsExtra: FactsExtraSources;
  logger: Pick<Logger, 'info' | 'warn' | 'debug'>;
  now?: () => Date;
  newId?: () => string;
  // How far back the first sweep looks for ended change requests.
  firstLookbackMs?: number;
}

// The most rows one relay pass publishes, and the most ended change requests one sweep reads.
const RELAY_BATCH = 100;
const ENDED_BATCH = 500;
const DEFAULT_FIRST_LOOKBACK_MS = 60 * 60_000;

const ENDED: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

export interface SweepResult {
  written: number;
  published: number;
}

export class AgentSignals {
  private readonly now: () => Date;
  private readonly newId: () => string;
  private lastSweepAt: Date;

  constructor(private readonly deps: AgentSignalsDeps) {
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? (() => randomUUID());
    this.lastSweepAt = new Date(
      this.now().getTime() - (deps.firstLookbackMs ?? DEFAULT_FIRST_LOOKBACK_MS),
    );
  }

  // One event off `rogo:events`: the signals it leads to written, then published. Never throws.
  async onEvent(event: WorkflowEvent, viewer: Viewer): Promise<number> {
    const source = sourceOf(event);
    if (source === null) return 0;
    let written = 0;
    try {
      const customerId = await this.deps.customerOf(source.changeRequestId);
      if (customerId === null) return 0;
      if (source.kind === 'ending') {
        written += await this.ending(source.changeRequestId, customerId, source.ending);
      }
      // The change request's own cause, and every draft of the customer whose turn this may have
      // brought (`draft_ready`) or whose predecessor this may have ended (`after_ended`).
      written += await this.customer(
        customerId,
        (item) =>
          source.kind === 'cause'
            ? item.id === source.changeRequestId || isComposed(item)
            : isComposed(item),
        viewer,
      );
    } catch (error) {
      noteSweepFailure();
      this.deps.logger.warn(
        { err: error, type: event.type, changeRequestId: event.changeRequestId },
        'agent_signals.event.failed',
      );
    }
    if (written > 0) await this.relay();
    return written;
  }

  // Every customer's work in flight, and what ended since the last sweep; then the relay.
  async sweep(viewer: Viewer): Promise<SweepResult> {
    const startedAt = this.now();
    let written = 0;
    try {
      for (const customerId of await this.deps.customers()) {
        written += await this.customer(customerId, () => true, viewer);
      }
      for (const row of await this.deps.endedSince(this.lastSweepAt, ENDED_BATCH)) {
        if (!ENDED.has(row.status)) continue;
        const customerId = await this.deps.customerOf(row.changeRequestId);
        if (customerId === null) continue;
        written += await this.ending(row.changeRequestId, customerId, row.status as CrEnding, row);
      }
      // The next window starts where this read began: a change made while it ran is read again.
      this.lastSweepAt = startedAt;
    } catch (error) {
      noteSweepFailure();
      this.deps.logger.warn({ err: error }, 'agent_signals.sweep.failed');
    }
    const published = await this.relay();
    if (written > 0 || published > 0) {
      this.deps.logger.info({ written, published }, 'agent_signals.swept');
    }
    return { written, published };
  }

  // Publishes what is unpublished, oldest first, one process at a time; how many it published. A
  // row whose publish fails stays unpublished, its try counted, for the next pass.
  async relay(): Promise<number> {
    try {
      const published = await this.deps.outbox.exclusively(async () => {
        let n = 0;
        const rows = await this.deps.outbox.unpublished(RELAY_BATCH, {
          typePrefix: CR_SIGNAL_PREFIX,
        });
        for (const row of rows) {
          try {
            await this.deps.publish(eventOf(crSignalRow(row)));
          } catch (error) {
            noteSweepFailure();
            const message = errorMessage(error);
            await this.deps.outbox.markFailed(row.id, message.slice(0, 1000));
            this.deps.logger.warn(
              { err: error, signalId: row.id, type: row.type },
              'agent_signals.publish.failed',
            );
            continue;
          }
          await this.deps.outbox.markPublished(row.id, this.now());
          n += 1;
        }
        return n;
      });
      return published ?? 0;
    } catch (error) {
      noteSweepFailure();
      this.deps.logger.warn({ err: error }, 'agent_signals.relay.failed');
      return 0;
    }
  }

  // The customer's change requests in flight that `pick` keeps, each through the watch.
  private async customer(
    customerId: string,
    pick: (item: InFlightChangeRequest) => boolean,
    viewer: Viewer,
  ): Promise<number> {
    let written = 0;
    for (const item of await this.deps.inFlight(customerId, viewer)) {
      if (item.attention === null || !pick(item)) continue;
      try {
        const before = await this.deps.outbox.newestOf(crSubject(item.id));
        const extra = await factsExtraOf(item, this.deps.factsExtra);
        const draft = watchCause(before, { customerId, item, extra });
        if (draft === null) continue;
        const approval = await this.deps.pendingApproval(item.id);
        written += await this.write(
          approval === null
            ? draft
            : {
                ...draft,
                data: { ...draft.data, approvalRequestId: approval.id, approveUrl: approval.url },
              },
        );
      } catch (error) {
        noteSweepFailure();
        this.deps.logger.warn(
          { err: error, changeRequestId: item.id },
          'agent_signals.cause.failed',
        );
      }
    }
    return written;
  }

  private async ending(
    changeRequestId: string,
    customerId: string,
    ending: CrEnding,
    known?: CrEndingRow,
  ): Promise<number> {
    const row = known ?? (await this.deps.endingOf(changeRequestId));
    const before = await this.deps.outbox.newestOf(crSubject(changeRequestId));
    const draft = watchEnding(before, {
      changeRequestId,
      customerId,
      ending,
      prUrl: row?.prUrl ?? null,
    });
    return draft === null ? 0 : this.write(draft);
  }

  private async write(draft: SignalDraft): Promise<number> {
    const id = this.newId();
    const row = await this.deps.outbox.write(
      newCrSignal({
        id,
        type: draft.type,
        changeRequestId: draft.changeRequestId,
        customerId: draft.customerId,
        causeKey: draft.causeKey,
        data: { signalId: id, ...draft.data },
        at: this.now(),
      }),
    );
    if (row === null) return 0;
    this.deps.logger.info(
      { signalId: id, type: draft.type, changeRequestId: draft.changeRequestId },
      'agent_signals.written',
    );
    return 1;
  }
}

// A draft whose cause the composition sets from other change requests' state.
function isComposed(item: InFlightChangeRequest): boolean {
  return item.attention?.kind === 'draft_ready' || item.attention?.kind === 'after_ended';
}

// The row as the event published to `rogo:events`: its id is the event id.
export function eventOf(row: CrSignalRow): WorkflowEvent {
  return {
    type: row.type satisfies CrSignalType,
    correlationId: `signal:${row.id}`,
    changeRequestId: row.changeRequestId,
    occurredAt: row.createdAt.toISOString(),
    data: { ...row.data },
    eventId: row.id,
  };
}
