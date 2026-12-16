// The signal outbox's CONTRACT (_plans/change-request-agent-interface.md, 5.3;
// _plans/work-tracking-agent-interface.md, 4.3): one row per cause key — a second write of the
// cause, even concurrent, writes nothing; newest-first reads by write order, per subject;
// unpublished rows oldest first until marked, per type prefix; a failed try counted; `recent`
// filtered and bounded; one relay at a time per lane. Run against the in-memory outbox in `pnpm check`
// (SignalOutbox.fake.spec.ts) and against Prisma on the e2e database
// (test/e2e/platform/signal-outbox.contract.e2e.spec.ts).

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  NewSignal,
  SignalOutbox,
  SignalSubject,
} from '../../src/platform/core/agent-signals/SignalOutbox.port.js';
import { encodeEventEnvelope } from '../../src/shared/core/domain/workflow-event-log.js';
import type {
  IEventDeliveryOutbox,
  NewEventDelivery,
} from '../../src/shared/core/ports/EventDelivery.port.js';

export interface SignalOutboxHarness {
  outbox: SignalOutbox & IEventDeliveryOutbox;
  queueDelivery(event: NewEventDelivery): Promise<string>;
  // Removes what the suite wrote (a shared database), by the rows' subject ids.
  forget?(subjectIds: readonly string[]): Promise<void>;
  teardown?(): Promise<void>;
}

const CONCURRENCY = 8;

// One signal of the change request; its cause new unless named.
function signal(changeRequestId: string, over: Partial<NewSignal> = {}): NewSignal {
  const id = over.id ?? randomUUID();
  const causeKey = over.causeKey ?? `${changeRequestId}:quiet:${randomUUID()}`;
  const customerId = over.customerId ?? randomUUID();
  return {
    id,
    type: over.type ?? 'cr.signal.stuck',
    subject: over.subject ?? { kind: 'change_request', id: changeRequestId },
    changeRequestId: over.changeRequestId === undefined ? changeRequestId : over.changeRequestId,
    customerId,
    causeKey,
    data: {
      signalId: id,
      changeRequestId,
      customerId,
      state: 'stuck',
      causeKind: 'quiet',
      causeKey,
      suggestedTool: 'explain_cr',
      approvalRequestId: null,
      approveUrl: null,
      outcome: null,
      prUrl: null,
    },
    at: over.at ?? new Date(),
  };
}

// A work signal about `subject`, concerning the change request or none.
function workSignal(
  subject: SignalSubject,
  changeRequestId: string | null,
  over: Partial<NewSignal> = {},
): NewSignal {
  const id = over.id ?? randomUUID();
  return {
    id,
    type: over.type ?? 'work.signal.ready_to_close',
    subject,
    changeRequestId,
    customerId: over.customerId ?? randomUUID(),
    causeKey: over.causeKey ?? `${subject.id}:ready_to_close:${randomUUID()}`,
    data: { signalId: id, workItemId: subject.id },
    at: over.at ?? new Date(),
  };
}

export function describeSignalOutboxContract(
  name: string,
  makeHarness: () => Promise<SignalOutboxHarness>,
): void {
  describe(`SignalOutbox contract — ${name}`, () => {
    let harness: SignalOutboxHarness;
    let outbox: SignalOutbox;
    const crs: string[] = [];

    beforeAll(async () => {
      harness = await makeHarness();
      outbox = harness.outbox;
    });

    afterAll(async () => {
      await harness.forget?.(crs);
      await harness.teardown?.();
    });

    function aCr(): string {
      const id = randomUUID();
      crs.push(id);
      return id;
    }

    function aWorkItem(): SignalSubject {
      return { kind: 'work_item', id: aCr() };
    }

    it('writes a row once per cause key; a second write of the cause writes nothing', async () => {
      const cr = aCr();
      const first = signal(cr);
      const row = await outbox.write(first);
      expect(row).toMatchObject({
        id: first.id,
        type: 'cr.signal.stuck',
        subject: { kind: 'change_request', id: cr },
        changeRequestId: cr,
        causeKey: first.causeKey,
        publishedAt: null,
        attempts: 0,
        lastError: null,
        data: { signalId: first.id, causeKind: 'quiet' },
      });
      expect(await outbox.write(signal(cr, { causeKey: first.causeKey }))).toBeNull();
      expect((await outbox.recent({ changeRequestId: cr, limit: 10 })).map((r) => r.id)).toEqual([
        first.id,
      ]);
    });

    it('concurrent writes of one cause store one row', async () => {
      const cr = aCr();
      const causeKey = `${cr}:ticket_review:${randomUUID()}`;
      const results = await Promise.all(
        Array.from({ length: CONCURRENCY }, () => outbox.write(signal(cr, { causeKey }))),
      );
      expect(results.filter((r) => r !== null)).toHaveLength(1);
      expect(await outbox.recent({ changeRequestId: cr, limit: 10 })).toHaveLength(1);
    });

    it('the newest of a change request is the last written, even in one millisecond', async () => {
      const cr = aCr();
      expect(await outbox.newestOf({ kind: 'change_request', id: cr })).toBeNull();
      const at = new Date();
      const a = signal(cr, { at });
      const b = signal(cr, { at });
      await outbox.write(a);
      await outbox.write(b);
      expect((await outbox.newestOf({ kind: 'change_request', id: cr }))?.id).toBe(b.id);
      expect((await outbox.recent({ changeRequestId: cr, limit: 10 })).map((r) => r.id)).toEqual([
        b.id,
        a.id,
      ]);
    });

    it('lists the unpublished oldest first until marked; a failed try is counted', async () => {
      const cr = aCr();
      const a = signal(cr);
      const b = signal(cr);
      await outbox.write(a);
      await outbox.write(b);
      const mine = async () =>
        (await outbox.unpublished(10_000)).filter((r) => r.changeRequestId === cr).map((r) => r.id);
      expect(await mine()).toEqual([a.id, b.id]);
      await outbox.markFailed(a.id, 'redis is down');
      expect((await outbox.recent({ changeRequestId: cr, limit: 10 })).at(-1)).toMatchObject({
        id: a.id,
        attempts: 1,
        lastError: 'redis is down',
        publishedAt: null,
      });
      const at = new Date();
      await outbox.markPublished(a.id, at);
      await outbox.markPublished(a.id, new Date(at.getTime() + 60_000));
      expect(await mine()).toEqual([b.id]);
      const published = (await outbox.recent({ changeRequestId: cr, limit: 10 })).at(-1);
      // Marked once: a second mark keeps the first time.
      expect(published?.publishedAt?.getTime()).toBe(at.getTime());
    });

    it('recent filters by change request, type and since, newest first, bounded', async () => {
      const cr = aCr();
      const old = new Date(Date.now() - 3_600_000);
      await outbox.write(signal(cr, { type: 'cr.signal.stuck', at: old }));
      const needs = signal(cr, { type: 'cr.signal.needs_you' });
      const ended = signal(cr, { type: 'cr.signal.ended' });
      await outbox.write(needs);
      await outbox.write(ended);
      const since = new Date(Date.now() - 60_000);
      expect(
        (await outbox.recent({ changeRequestId: cr, since, limit: 10 })).map((r) => r.id),
      ).toEqual([ended.id, needs.id]);
      expect(
        (
          await outbox.recent({ changeRequestId: cr, types: ['cr.signal.needs_you'], limit: 10 })
        ).map((r) => r.id),
      ).toEqual([needs.id]);
      expect(await outbox.recent({ changeRequestId: cr, limit: 2 })).toHaveLength(2);
    });

    it('recent filters by customer (recent_work_signals)', async () => {
      const item = aWorkItem();
      const mine = randomUUID();
      const theirs = randomUUID();
      const a = workSignal(item, null, { customerId: mine });
      const b = workSignal(item, null, { customerId: theirs });
      await outbox.write(a);
      await outbox.write(b);
      expect(
        (await outbox.recent({ subject: item, customerId: mine, limit: 10 })).map((r) => r.id),
      ).toEqual([a.id]);
      expect(
        (await outbox.recent({ subject: item, customerId: theirs, limit: 10 })).map((r) => r.id),
      ).toEqual([b.id]);
    });

    it('a work signal: its subject its own, its change request null or named', async () => {
      const cr = aCr();
      const item = aWorkItem();
      const proposal: SignalSubject = { kind: 'work_item_proposal', id: aCr() };
      await outbox.write(signal(cr));
      const closing = workSignal(item, cr);
      const row = await outbox.write(closing);
      expect(row).toMatchObject({
        id: closing.id,
        type: 'work.signal.ready_to_close',
        subject: item,
        changeRequestId: cr,
        data: { signalId: closing.id, workItemId: item.id },
      });
      const decided = workSignal(proposal, null, { type: 'work.signal.proposal_decided' });
      expect(await outbox.write(decided)).toMatchObject({
        subject: proposal,
        changeRequestId: null,
      });
      // The newest of each subject is its own: the work item's signal about the change request is
      // not the change request's.
      expect((await outbox.newestOf(item))?.id).toBe(closing.id);
      expect((await outbox.newestOf(proposal))?.id).toBe(decided.id);
      expect((await outbox.newestOf({ kind: 'change_request', id: cr }))?.type).toBe(
        'cr.signal.stuck',
      );
      expect(await outbox.newestOf({ kind: 'work_item', id: proposal.id })).toBeNull();
      expect((await outbox.recent({ subject: item, limit: 10 })).map((r) => r.id)).toEqual([
        closing.id,
      ]);
      expect(
        (await outbox.recent({ subject: proposal, limit: 10 }))[0]?.changeRequestId,
      ).toBeNull();
    });

    it('a type prefix keeps an interface to its own rows, in recent and unpublished', async () => {
      const cr = aCr();
      const item = aWorkItem();
      const crRow = signal(cr);
      const workRow = workSignal(item, cr);
      await outbox.write(crRow);
      await outbox.write(workRow);
      expect(
        (await outbox.recent({ changeRequestId: cr, typePrefix: 'cr.signal.', limit: 10 })).map(
          (r) => r.id,
        ),
      ).toEqual([crRow.id]);
      expect(
        (await outbox.recent({ changeRequestId: cr, typePrefix: 'work.signal.', limit: 10 })).map(
          (r) => r.id,
        ),
      ).toEqual([workRow.id]);
      expect(
        await outbox.recent({
          changeRequestId: cr,
          types: ['work.signal.ready_to_close'],
          typePrefix: 'cr.signal.',
          limit: 10,
        }),
      ).toEqual([]);
      const mine = async (typePrefix: string) =>
        (await outbox.unpublished(10_000, { typePrefix }))
          .filter((r) => r.changeRequestId === cr)
          .map((r) => r.id);
      expect(await mine('cr.signal.')).toEqual([crRow.id]);
      expect(await mine('work.signal.')).toEqual([workRow.id]);
    });

    it('keeps generic cr.signal.* deliveries out of every signal query and mark, without a type filter', async () => {
      const cr = aCr();
      const original = signal(cr);
      await outbox.write(original);
      const envelope = encodeEventEnvelope({
        type: 'cr.signal.stuck',
        correlationId: 'contract',
        changeRequestId: cr,
        occurredAt: new Date().toISOString(),
        data: { generic: true },
      });
      const id = await harness.queueDelivery({ eventId: randomUUID(), envelope, at: new Date() });
      expect((await outbox.newestOf(original.subject))?.id).toBe(original.id);
      expect((await outbox.recent({ limit: 100_000 })).some((row) => row.id === id)).toBe(false);
      expect((await outbox.unpublished(100_000)).some((row) => row.id === id)).toBe(false);
      expect(
        (await outbox.unpublished(100_000, { typePrefix: 'cr.signal.' })).some(
          (row) => row.id === id,
        ),
      ).toBe(false);
      await outbox.markPublished(id, new Date());
      await outbox.markFailed(id, 'wrong lane');
      const delivery = (await harness.outbox.pendingEvents(100_000)).find((row) => row.id === id);
      expect(delivery).toMatchObject({ id, envelope, attempts: 0, lastError: null });
      await harness.outbox.markEventPublished(original.id, new Date());
      await harness.outbox.markEventFailed(original.id, 'wrong lane');
      expect(await outbox.newestOf(original.subject)).toMatchObject({
        publishedAt: null,
        attempts: 0,
      });
      await harness.outbox.markEventPublished(id, new Date());
    });

    it('a lane excludes only its own: two lanes relay at once', async () => {
      const gate: { release?: () => void; entered?: () => void } = {};
      const held = new Promise<void>((resolve) => {
        gate.release = resolve;
      });
      const inside = new Promise<void>((resolve) => {
        gate.entered = resolve;
      });
      const work = outbox.exclusively(async () => {
        gate.entered?.();
        await held;
        return 'work';
      }, 'work');
      await inside;
      expect(await outbox.exclusively(() => Promise.resolve('work again'), 'work')).toBeNull();
      expect(await outbox.exclusively(() => Promise.resolve('default'))).toBe('default');
      gate.release?.();
      expect(await work).toBe('work');
    });

    it('runs one relay at a time; the lock is free again once it ends', async () => {
      const gate: { release?: () => void; entered?: () => void } = {};
      const held = new Promise<void>((resolve) => {
        gate.release = resolve;
      });
      const inside = new Promise<void>((resolve) => {
        gate.entered = resolve;
      });
      const first = outbox.exclusively(async () => {
        gate.entered?.();
        await held;
        return 'first';
      });
      await inside;
      expect(await outbox.exclusively(() => Promise.resolve('second'))).toBeNull();
      gate.release?.();
      expect(await first).toBe('first');
      expect(await outbox.exclusively(() => Promise.resolve('third'))).toBe('third');
    });
  });
}
