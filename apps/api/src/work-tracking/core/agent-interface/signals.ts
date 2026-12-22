import { noteSweepFailure } from '../../../run-context.js';
// The work signals (_plans/work-tracking-agent-interface.md, 4.2 and 4.3): what the watch's
// consumer and its sweep run. A write that may change a work item's signals — any work-item write
// (`rogo:work-signals`, which `signalWorkItem` already sends, `recordPlan` among them), or a
// change request of it ending or changing state (`rogo:events`) — re-reads that work item's facts
// (`facts.ts`); the watch (`watch.ts`) names the signals they carry, each under its cause key; the
// outbox writes a row per cause key not yet in it (one statement: the row and the cause key its
// event id is made from commit together); the relay publishes what is unpublished.
//
// The relay publishes every `work.signal.*` row — the watch's, and the proposals'
// `proposal_decided` (4.4), written in the decision's transaction — on its own lane (`work`), so it
// never waits on the change request interface's relay: each row becomes a `WorkflowEvent` on
// `rogo:events` with the event id `work-signal:<causeKey>`, `changeRequestId` the change request
// it concerns or `''` (bot hooks read `''` as none; the archiver stores null), and its data as
// written (its `signalId` is the row's id). Bot hooks deliver it.
//
// The sweep, every `work-agent-interface.signalSweepIntervalMs`, recomputes every open work item of
// every customer — the stale work no event announces, and any cause whose event was read before
// the state it announced was visible, or was never read — under a lease so one api process runs a
// pass; then it publishes what is unpublished. Boot publishes what a crash left unpublished.
//
// Nothing here throws to its caller: a failure is logged, and the sweep is the backstop.

import { randomUUID } from 'node:crypto';

import { type InFlightSubject, type WorkSignalType, workSignalTypeSchema } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';

import type { WorkflowEvent } from '../../../change-requests/core/domain/workflow.js';
import type {
  SignalOutbox,
  SignalRow,
  SignalSubject,
} from '../../../platform/core/agent-signals/SignalOutbox.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { getWorkItemStore } from '../work-items/ports/WorkItemStore.port.js';
import { type WorkItemFacts, workFactsOf } from './facts.js';
import { WORK_SIGNAL_PREFIX, type WorkSignalDraft, watchWorkItem } from './watch.js';

// The relay's lane on the outbox: its own lock, apart from the change request interface's.
export const WORK_SIGNAL_LANE = 'work';

// The events off `rogo:events` that change what a work item's change requests say.
const CR_EVENTS: ReadonlySet<string> = new Set([
  'cr.workflow.completed',
  'cr.workflow.failed',
  'cr.workflow.cancelled',
  'cr.state.changed',
]);

// The most rows one relay pass publishes.
const RELAY_BATCH = 100;
// How long one sweep pass holds its lease; a crashed holder's lapses after it.
const SWEEP_LEASE_MS = 10 * 60_000;

// The approval request pending on a work item, and its web page.
export interface PendingWorkApproval {
  id: string;
  url: string;
}

// One sweep pass at a time across processes.
export interface WorkSignalSweepLease {
  // True when `holder` holds it for `ttlMs` (its own lease is taken again).
  take(holder: string, ttlMs: number): Promise<boolean>;
  release(holder: string): Promise<void>;
}

// A message off `rogo:work-signals`.
export interface WorkSignalStreamMessage {
  customerId: string;
  subject: InFlightSubject;
}

export interface WorkSignalsDeps {
  outbox: SignalOutbox;
  publish(event: WorkflowEvent): Promise<void>;
  // Every customer, as the sweep walks them.
  customers(): Promise<string[]>;
  // The newest approval request pending on the work item; null with none.
  pendingApproval(workItemId: string): Promise<PendingWorkApproval | null>;
  lease: WorkSignalSweepLease;
  // This process, as the lease names it.
  holder: string;
  // The stale window in whole days; 0 sends no stale signal.
  staleDays: number;
  logger: Pick<Logger, 'info' | 'warn' | 'debug'>;
  now?: () => Date;
  newId?: () => string;
}

export interface WorkSweepResult {
  written: number;
  published: number;
}

const workItemSubject = (id: string): SignalSubject => ({ kind: 'work_item', id });

// The work item a change request is linked to, with its customer; undefined when none.
async function ownerOf(
  changeRequestId: string,
  viewer: Viewer,
): Promise<{ id: string; customerId: string } | undefined> {
  const owners = await getWorkItemStore().workItemsOfChangeRequests([changeRequestId], viewer);
  return owners.get(changeRequestId);
}

function isOpen(facts: WorkItemFacts): boolean {
  return facts.status === 'todo' || facts.status === 'in_progress';
}

export class WorkSignals {
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(private readonly deps: WorkSignalsDeps) {
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? (() => randomUUID());
  }

  // One event off `rogo:events`: a change request that ended or changed state, through its work
  // item; anything else is passed over. Never throws.
  async onEvent(event: WorkflowEvent, viewer: Viewer): Promise<number> {
    if (!CR_EVENTS.has(event.type) || event.changeRequestId === '') return 0;
    try {
      const owner = await ownerOf(event.changeRequestId, viewer);
      if (owner === undefined) return 0;
      return await this.touched(owner.customerId, [owner.id], viewer);
    } catch (error) {
      noteSweepFailure();
      this.deps.logger.warn(
        { err: error, type: event.type, changeRequestId: event.changeRequestId },
        'work_signals.event.failed',
      );
      return 0;
    }
  }

  // One message off `rogo:work-signals`: a work item written, or a change request's link; an
  // intake's or the Dispatcher's is passed over. Never throws.
  async onWorkSignal(message: WorkSignalStreamMessage, viewer: Viewer): Promise<number> {
    try {
      const { subject } = message;
      if (subject.type === 'work_item')
        return await this.touched(message.customerId, [subject.id], viewer);
      if (subject.type !== 'change_request') return 0;
      const owner = await ownerOf(subject.id, viewer);
      return owner === undefined ? 0 : await this.touched(owner.customerId, [owner.id], viewer);
    } catch (error) {
      noteSweepFailure();
      this.deps.logger.warn(
        { err: error, customerId: message.customerId, subject: message.subject },
        'work_signals.signal.failed',
      );
      return 0;
    }
  }

  // Every open work item of every customer, one process at a time; then the relay. Null when
  // another process holds the pass.
  async sweep(viewer: Viewer): Promise<WorkSweepResult | null> {
    const { lease, holder } = this.deps;
    let taken: boolean;
    try {
      taken = await lease.take(holder, SWEEP_LEASE_MS);
    } catch (error) {
      noteSweepFailure();
      this.deps.logger.warn({ err: error }, 'work_signals.sweep.lease_failed');
      return null;
    }
    if (!taken) return null;
    let written = 0;
    try {
      for (const customerId of await this.deps.customers()) {
        try {
          written += await this.watch(customerId, viewer);
        } catch (error) {
          noteSweepFailure();
          this.deps.logger.warn({ err: error, customerId }, 'work_signals.sweep.customer_failed');
        }
      }
    } catch (error) {
      noteSweepFailure();
      this.deps.logger.warn({ err: error }, 'work_signals.sweep.failed');
    } finally {
      await lease.release(holder).catch((error: unknown) => {
        this.deps.logger.warn({ err: error }, 'work_signals.sweep.release_failed');
      });
    }
    const published = await this.relay();
    if (written > 0 || published > 0) {
      this.deps.logger.info({ written, published }, 'work_signals.swept');
    }
    return { written, published };
  }

  // Publishes what is unpublished of `work.signal.*`, oldest first, one process at a time; how
  // many it published. A row whose publish fails stays unpublished, its try counted, for the next
  // pass.
  async relay(): Promise<number> {
    try {
      const published = await this.deps.outbox.exclusively(async () => {
        let n = 0;
        const rows = await this.deps.outbox.unpublished(RELAY_BATCH, {
          typePrefix: WORK_SIGNAL_PREFIX,
        });
        for (const row of rows) {
          try {
            await this.deps.publish(workSignalEventOf(row));
          } catch (error) {
            noteSweepFailure();
            const message = errorMessage(error);
            await this.deps.outbox.markFailed(row.id, message.slice(0, 1000));
            this.deps.logger.warn(
              { err: error, signalId: row.id, type: row.type },
              'work_signals.publish.failed',
            );
            continue;
          }
          await this.deps.outbox.markPublished(row.id, this.now());
          n += 1;
        }
        return n;
      }, WORK_SIGNAL_LANE);
      return published ?? 0;
    } catch (error) {
      noteSweepFailure();
      this.deps.logger.warn({ err: error }, 'work_signals.relay.failed');
      return 0;
    }
  }

  // The work items a write touched: their signals written, then published.
  private async touched(
    customerId: string,
    ids: readonly string[],
    viewer: Viewer,
  ): Promise<number> {
    const written = await this.watch(customerId, viewer, ids);
    if (written > 0) await this.relay();
    return written;
  }

  // The customer's open work items (with `ids`, those of them) through the watch; how many signals
  // it wrote. One read of the facts and one of the links whatever the count; a work item that
  // fails is logged and the rest go on.
  private async watch(
    customerId: string,
    viewer: Viewer,
    ids?: readonly string[],
  ): Promise<number> {
    const read = await workFactsOf(customerId, viewer, ids);
    const open = read.filter((item) => isOpen(item));
    if (open.length === 0) return 0;
    const linkedAt = new Map<string, Map<string, string>>();
    for (const link of await getWorkItemStore().linksOf(
      open.map((item) => item.id),
      viewer,
    )) {
      const of = linkedAt.get(link.workItemId) ?? new Map<string, string>();
      of.set(link.changeRequestId, link.createdAt.toISOString());
      linkedAt.set(link.workItemId, of);
    }
    const now = this.now();
    let written = 0;
    for (const facts of open) {
      try {
        const drafts = watchWorkItem(
          {
            facts,
            linkedAt: linkedAt.get(facts.id) ?? new Map<string, string>(),
            lastReadyToCloseAt: facts.readyToClose ? await this.lastReadyToCloseAt(facts.id) : null,
          },
          now,
          { staleDays: this.deps.staleDays },
        );
        if (drafts.length === 0) continue;
        const approval = await this.deps.pendingApproval(facts.id);
        for (const draft of drafts) written += await this.write(draft, approval, now);
      } catch (error) {
        noteSweepFailure();
        this.deps.logger.warn(
          { err: error, customerId, workItemId: facts.id },
          'work_signals.watch.failed',
        );
      }
    }
    return written;
  }

  private async lastReadyToCloseAt(workItemId: string): Promise<string | null> {
    const [row] = await this.deps.outbox.recent({
      subject: workItemSubject(workItemId),
      types: ['work.signal.ready_to_close'],
      limit: 1,
    });
    return row?.createdAt.toISOString() ?? null;
  }

  // One row per cause key: 0 when the cause already has one.
  private async write(
    draft: WorkSignalDraft,
    approval: PendingWorkApproval | null,
    at: Date,
  ): Promise<number> {
    const id = this.newId();
    const row = await this.deps.outbox.write({
      id,
      type: draft.type,
      subject: workItemSubject(draft.workItemId),
      changeRequestId: draft.changeRequestId,
      customerId: draft.customerId,
      causeKey: draft.causeKey,
      data: {
        signalId: id,
        ...draft.data,
        approvalRequestId: approval?.id ?? null,
        approveUrl: approval?.url ?? null,
      },
      at,
    });
    if (row === null) return 0;
    this.deps.logger.info(
      { signalId: id, type: draft.type, workItemId: draft.workItemId, causeKey: draft.causeKey },
      'work_signals.written',
    );
    return 1;
  }
}

// A row's event id: the cause it was written for, so a second publish of it is the same event.
export function workSignalEventId(causeKey: string): string {
  return `work-signal:${causeKey}`;
}

// The row as the event published to `rogo:events`. Throws on a row of no work signal type, which
// the relay counts as a failed try.
export function workSignalEventOf(row: SignalRow): WorkflowEvent {
  const type: WorkSignalType = workSignalTypeSchema.parse(row.type);
  return {
    type,
    correlationId: `signal:${row.id}`,
    changeRequestId: row.changeRequestId ?? '',
    occurredAt: row.createdAt.toISOString(),
    data: { ...row.data },
    eventId: workSignalEventId(row.causeKey),
  };
}
