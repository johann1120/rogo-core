// The IRedoRequests port CONTRACT (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a "A
// redo request"; R42's Liskov line): numbered 1, 2… per change request; a new request marks the
// older ones not yet applied `superseded`, and leaves an applied or failed one as it was; the old
// head is written once; stamps land as written. Run against the fake in `pnpm check`
// (RedoRequests.fake.spec.ts) and against Prisma on the e2e database
// (test/e2e/change-requests/redo-requests.contract.e2e.spec.ts).

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type {
  IRedoRequests,
  NewRedoRequest,
} from '../../src/change-requests/core/ports/RedoRequests.port.js';

export interface RedoRequestsContractHarness {
  port: IRedoRequests;
  // A started change request the requests can belong to; its id.
  seedChangeRequest(): Promise<string>;
  teardown?(): Promise<void>;
}

function ask(changeRequestId: string, over: Partial<NewRedoRequest> = {}): NewRedoRequest {
  return {
    changeRequestId,
    stepIndex: 2,
    phaseId: null,
    stepKey: 'default-cr-2--',
    label: 'Solution Architect',
    instructions: 'Name the failure modes.',
    updateBase: true,
    replaces: { previewToken: 'abc', runsAgain: [{ label: 'Solution Architect', phases: [] }] },
    requestedBy: 'auth0|ada',
    ...over,
  };
}

export function describeRedoRequestsContract(
  name: string,
  factory: () => Promise<RedoRequestsContractHarness>,
): void {
  describe(`IRedoRequests contract — ${name}`, () => {
    let h: RedoRequestsContractHarness;

    beforeAll(async () => {
      h = await factory();
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it('writes a request as asked, numbered from 1 per change request', async () => {
      const cr = await h.seedChangeRequest();
      const other = await h.seedChangeRequest();
      const first = await h.port.create(ask(cr));
      expect(first).toMatchObject({
        changeRequestId: cr,
        number: 1,
        stepIndex: 2,
        phaseId: null,
        stepKey: 'default-cr-2--',
        label: 'Solution Architect',
        instructions: 'Name the failure modes.',
        updateBase: true,
        replaces: { previewToken: 'abc', runsAgain: [{ label: 'Solution Architect', phases: [] }] },
        requestedBy: 'auth0|ada',
        headBefore: null,
        resetTo: null,
        baseAfter: null,
        conflict: null,
        phasesSupersededAt: null,
        appliedAt: null,
        outcome: null,
        reason: null,
      });
      expect(first.requestedAt).toBeInstanceOf(Date);
      expect((await h.port.create(ask(cr))).number).toBe(2);
      expect((await h.port.create(ask(other))).number).toBe(1);
      expect(await h.port.findById(first.id)).toMatchObject({ id: first.id, number: 1 });
    });

    it('supersedes the older requests not yet applied, and only those', async () => {
      const cr = await h.seedChangeRequest();
      const applied = await h.port.create(ask(cr));
      await h.port.stamp(applied.id, { appliedAt: new Date(), outcome: 'applied' });
      const failed = await h.port.create(ask(cr));
      await h.port.stamp(failed.id, { outcome: 'failed', reason: 'the signal failed' });
      const conflicted = await h.port.create(ask(cr));
      await h.port.stamp(conflicted.id, { outcome: 'update_conflicted', conflict: ['a.ts'] });
      const open = await h.port.create(ask(cr));
      await h.port.create(ask(cr, { stepIndex: 5 }));

      const outcomes = (await h.port.list(cr)).map((r) => [r.number, r.outcome]);
      expect(outcomes).toEqual([
        [1, 'applied'],
        [2, 'failed'],
        [3, 'superseded'],
        [4, 'superseded'],
        [5, null],
      ]);
      expect((await h.port.findById(open.id))?.appliedAt).toBeNull();
    });

    it('keeps the old head once', async () => {
      const cr = await h.seedChangeRequest();
      const row = await h.port.create(ask(cr));
      expect(await h.port.keepHeadBefore(row.id, 'a'.repeat(40))).toBe('a'.repeat(40));
      expect(await h.port.keepHeadBefore(row.id, 'b'.repeat(40))).toBe('a'.repeat(40));
      expect((await h.port.findById(row.id))?.headBefore).toBe('a'.repeat(40));
    });

    it('writes each stamp as given, and leaves the rest', async () => {
      const cr = await h.seedChangeRequest();
      const row = await h.port.create(ask(cr));
      const at = new Date('2026-09-29T10:00:00.000Z');
      await h.port.stamp(row.id, { resetTo: 'r'.repeat(40) });
      await h.port.stamp(row.id, { baseAfter: 'm'.repeat(40), phasesSupersededAt: at });
      const stamped = await h.port.stamp(row.id, {
        outcome: 'update_conflicted',
        conflict: ['src/a.ts', 'README.md'],
        reason: 'Update from main conflicted in src/a.ts, README.md',
      });
      expect(stamped).toMatchObject({
        resetTo: 'r'.repeat(40),
        baseAfter: 'm'.repeat(40),
        phasesSupersededAt: at,
        outcome: 'update_conflicted',
        conflict: ['src/a.ts', 'README.md'],
        appliedAt: null,
      });
      expect(await h.port.findById(row.id)).toEqual(stamped);
    });

    // A redo whose update conflicted, completed once its merge conflict is merged
    // (_plans/merge-conflict-with-main.md 4.3): the same stamps take it on to applied.
    it('takes a conflicted request on to applied with its base, keeping what conflicted', async () => {
      const cr = await h.seedChangeRequest();
      const row = await h.port.create(ask(cr));
      await h.port.stamp(row.id, {
        resetTo: 'r'.repeat(40),
        outcome: 'update_conflicted',
        conflict: ['src/a.ts'],
        reason: 'Update from main conflicted in src/a.ts',
      });
      const at = new Date('2026-10-08T10:00:00.000Z');
      await h.port.stamp(row.id, { baseAfter: 'm'.repeat(40) });
      await h.port.stamp(row.id, { phasesSupersededAt: at });
      const applied = await h.port.stamp(row.id, { appliedAt: at, outcome: 'applied' });
      expect(applied).toMatchObject({
        outcome: 'applied',
        appliedAt: at,
        baseAfter: 'm'.repeat(40),
        resetTo: 'r'.repeat(40),
        phasesSupersededAt: at,
        conflict: ['src/a.ts'],
      });
      expect(await h.port.findById(row.id)).toEqual(applied);
    });

    // _plans/change-request-agent-interface.md 2.7: a repeat of an execution files nothing more.
    it('files a request under an execution id once, and finds it by that id', async () => {
      const cr = await h.seedChangeRequest();
      const executionId = `exec-${randomUUID()}`;
      const plain = await h.port.create(ask(cr));
      expect(plain.executionId).toBeNull();

      const first = await h.port.createOnce(ask(cr), executionId);
      expect(first.created).toBe(true);
      expect(first.request).toMatchObject({ number: 2, executionId, outcome: null });
      expect((await h.port.findById(plain.id))?.outcome).toBe('superseded');

      await h.port.stamp(first.request.id, { appliedAt: new Date(), outcome: 'applied' });
      const again = await h.port.createOnce(ask(cr, { stepIndex: 5 }), executionId);
      expect(again.created).toBe(false);
      expect(again.request).toMatchObject({
        id: first.request.id,
        number: 2,
        stepIndex: 2,
        outcome: 'applied',
      });
      expect((await h.port.list(cr)).map((r) => r.number)).toEqual([1, 2]);
      expect((await h.port.findByExecutionId(executionId))?.id).toBe(first.request.id);
      expect(await h.port.findByExecutionId(`exec-${randomUUID()}`)).toBeNull();
    });

    it('two calls racing on one execution id file one request', async () => {
      const cr = await h.seedChangeRequest();
      const executionId = `exec-${randomUUID()}`;
      const [a, b] = await Promise.all([
        h.port.createOnce(ask(cr), executionId),
        h.port.createOnce(ask(cr), executionId),
      ]);
      expect([a.created, b.created].filter(Boolean)).toHaveLength(1);
      expect(a.request.id).toBe(b.request.id);
      expect(await h.port.list(cr)).toHaveLength(1);
    });

    it('lists a change request’s requests oldest first; none for another', async () => {
      const cr = await h.seedChangeRequest();
      await h.port.create(ask(cr));
      await h.port.create(
        ask(cr, { phaseId: null, stepIndex: 7, stepKey: 'phase-*--default-phase-0--' }),
      );
      expect((await h.port.list(cr)).map((r) => r.number)).toEqual([1, 2]);
      expect(await h.port.list(await h.seedChangeRequest())).toEqual([]);
    });
  });
}
