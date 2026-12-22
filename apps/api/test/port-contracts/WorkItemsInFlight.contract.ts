// The WorkItemsInFlight port CONTRACT (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6b): what the Dashboard reads of the work items feature, over the work item
// store under test — the fake in `pnpm check` (WorkItemsInFlight.fake.spec.ts),
// Prisma on the e2e database (test/e2e/work-tracking/work-items-in-flight.contract.e2e.spec.ts).
//
// The change requests are the CR workflow's: their summaries come from a fake
// gateway in both runs, whose summaries throw when their in-flight `state` is
// read, since readiness must never read it (decision 2).

import { randomUUID } from 'node:crypto';

import type { StoredEpicPlan } from '@rogo/api-schemas';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  type ChangeRequestSummary,
  registerChangeRequestGateway,
} from '../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import { registerWorkSignal } from '../../src/dispatch/core/ports/WorkSignal.port.js';
import { registerOrgDirectory } from '../../src/organization/core/ports/OrgDirectory.port.js';
import { FakeChangeRequestGateway } from '../../src/shared/core/ports/__fakes__/FakeChangeRequestGateway.js';
import { FakeWorkSignal } from '../../src/shared/core/ports/__fakes__/FakeWorkSignal.js';
import type { LinkChangeRequestInput } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { MANUAL_SOURCE } from '../../src/work-tracking/core/work-items/links.js';
import { registerWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { WorkItemChangeRequestsService } from '../../src/work-tracking/core/work-items/work-item-change-requests.js';
import { WorkItemsInFlightService } from '../../src/work-tracking/core/work-items/work-items-in-flight.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  type ContractOrg,
  contractOrgDirectory,
  type WorkItemPortsHarness,
  workItemInput,
} from './WorkItemPorts.harness.js';

// Summaries whose `state` cannot be read: a readiness that reads it throws.
class StatelessGateway extends FakeChangeRequestGateway {
  override async summaries(changeRequestIds: string[]): Promise<ChangeRequestSummary[]> {
    const summaries = await super.summaries(changeRequestIds, EVERYONE);
    return summaries.map((summary) =>
      Object.defineProperty({ ...summary }, 'state', {
        get(): never {
          throw new Error('readiness read the in-flight state');
        },
      }),
    );
  }
}

const plan = (...waves: string[][]): StoredEpicPlan => ({
  waves: waves.map((changeRequests, index) => ({ changeRequests, why: `Wave ${String(index)}` })),
});

export function describeWorkItemsInFlightContract(
  name: string,
  factory: () => Promise<WorkItemPortsHarness>,
): void {
  describe(`WorkItemsInFlight contract — ${name}`, () => {
    let h: WorkItemPortsHarness;
    let used: string[] = [];
    const orgs = contractOrgDirectory();
    const links = new WorkItemChangeRequestsService();
    const port = new WorkItemsInFlightService();
    const gateway = new StatelessGateway();

    function org(): ContractOrg {
      const o = orgs.add();
      used.push(o.customerId);
      return o;
    }

    // A CR the CR workflow has, as its summary says.
    function cr(o: ContractOrg, over: Partial<ChangeRequestSummary> = {}): ChangeRequestSummary {
      return gateway.seed({ repositoryId: o.repoA, status: 'draft', ...over });
    }

    function link(
      workItemId: string,
      summary: ChangeRequestSummary,
      after: ChangeRequestSummary[] = [],
    ) {
      const input: LinkChangeRequestInput = {
        changeRequestId: summary.id,
        repositoryId: summary.repositoryId,
        covers: [],
        after: after.map((s) => s.id),
        source: MANUAL_SOURCE,
      };
      return links.link(workItemId, input, EVERYONE);
    }

    beforeAll(async () => {
      h = await factory();
      registerWorkItemStore(h.store);
      registerOrgDirectory(orgs.directory);
      registerChangeRequestGateway(gateway);
      registerWorkSignal(new FakeWorkSignal());
    });

    afterEach(async () => {
      await h.reset(used);
      used = [];
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    // ── headers ──

    it('heads each work item asked, in the order asked, leaving out an unknown one', async () => {
      const o = org();
      const bug = await h.store.create(workItemInput(o, 'bug'), null);
      const request = await h.store.create(workItemInput(o, 'request'), null);
      const headers = await port.headers(
        o.customerId,
        [request.id, randomUUID(), bug.id],
        EVERYONE,
      );
      expect(headers).toEqual([
        {
          id: request.id,
          displayNumber: `RQ-${String(request.number)}`,
          kind: 'request',
          title: 'A request',
          status: 'todo',
          severity: null,
          projectIds: [o.projectA],
          targets: [],
          plan: null,
        },
        {
          id: bug.id,
          displayNumber: `B-${String(bug.number)}`,
          kind: 'bug',
          title: 'A bug',
          status: 'todo',
          severity: 'high',
          projectIds: [o.projectA],
          targets: [],
          plan: null,
        },
      ]);
      expect(await port.headers(o.customerId, [], EVERYONE)).toEqual([]);
    });

    it("never heads another customer's work item", async () => {
      const o = org();
      const other = org();
      const theirs = await h.store.create(workItemInput(other, 'request'), null);
      expect(await port.headers(o.customerId, [theirs.id], EVERYONE)).toEqual([]);
    });

    it('gives an Epic its plan in brief from the latest version; none without a plan', async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const bare = await h.store.create(workItemInput(o, 'epic'), null);
      const a = cr(o);
      const b = cr(o);
      const c = cr(o);
      await link(epic.id, a);
      await link(epic.id, b, [a]);
      await link(epic.id, c, [a]);
      await links.recordPlan(epic.id, plan([a.id, b.id, c.id]), MANUAL_SOURCE);
      await links.recordPlan(epic.id, plan([a.id], [b.id, c.id]), MANUAL_SOURCE);
      const [header, none] = await port.headers(o.customerId, [epic.id, bare.id], EVERYONE);
      expect(header?.plan).toEqual({ waves: 2, changeRequests: 3 });
      expect(header?.status).toBe('in_progress');
      expect(none?.plan).toBeNull();
    });

    // ── links and readiness ──

    it("names each CR's work item, its place and what it comes after; a CR with none is left out", async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const a = cr(o, { status: 'implementation' });
      const b = cr(o);
      await link(epic.id, a);
      await link(epic.id, b, [a]);
      const alone = cr(o);
      const found = await port.links([b.id, a.id, alone.id], EVERYONE);
      expect([...found.keys()]).toEqual([b.id, a.id]);
      expect(found.get(b.id)).toMatchObject({ workItemId: epic.id, position: 2, after: [a.id] });
      expect(found.get(a.id)).toMatchObject({ workItemId: epic.id, position: 1, after: [] });
      expect((await port.links([], EVERYONE)).size).toBe(0);
    });

    it('is ready since it was linked when it comes after nothing', async () => {
      const o = org();
      const request = await h.store.create(workItemInput(o, 'request'), null);
      const draft = cr(o);
      const made = await link(request.id, draft);
      expect((await port.links([draft.id], EVERYONE)).get(draft.id)?.readiness).toEqual({
        kind: 'ready',
        since: made.createdAt,
      });
    });

    it('is ready since the newest completion of what it comes after, merged or not', async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const merged = cr(o, { status: 'completed', completedAt: '2026-09-20T10:00:00.000Z' });
      const prOpen = cr(o, {
        status: 'completed',
        completedAt: '2026-09-21T10:00:00.000Z',
        prUrl: 'https://github.com/o/r/pull/7',
      });
      const draft = cr(o);
      await link(epic.id, merged);
      await link(epic.id, prOpen);
      await link(epic.id, draft, [merged, prOpen]);
      expect((await port.links([draft.id], EVERYONE)).get(draft.id)?.readiness).toEqual({
        kind: 'ready',
        since: '2026-09-21T10:00:00.000Z',
      });
    });

    it('waits on what it comes after that is still open, named', async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const done = cr(o, { status: 'completed', completedAt: '2026-09-20T10:00:00.000Z' });
      const running = cr(o, { status: 'implementation' });
      const draft = cr(o);
      await link(epic.id, done);
      await link(epic.id, running);
      await link(epic.id, draft, [done, running]);
      expect((await port.links([draft.id], EVERYONE)).get(draft.id)?.readiness).toEqual({
        kind: 'waits',
        on: [
          {
            kind: 'change_request',
            id: running.id,
            displayNumber: running.displayNumber,
            status: 'implementation',
          },
        ],
      });
    });

    it('is ended by what it comes after that failed or was cancelled, before any wait', async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const running = cr(o, { status: 'implementation' });
      const failed = cr(o, { status: 'failed', updatedAt: '2026-09-22T10:00:00.000Z' });
      const cancelled = cr(o, { status: 'cancelled', updatedAt: '2026-09-23T10:00:00.000Z' });
      const draft = cr(o);
      await link(epic.id, running);
      await link(epic.id, failed);
      await link(epic.id, cancelled);
      await link(epic.id, draft, [running, failed, cancelled]);
      expect((await port.links([draft.id], EVERYONE)).get(draft.id)?.readiness).toEqual({
        kind: 'ended',
        by: [
          {
            kind: 'change_request',
            id: failed.id,
            displayNumber: failed.displayNumber,
            status: 'failed',
            endedAt: '2026-09-22T10:00:00.000Z',
          },
          {
            kind: 'change_request',
            id: cancelled.id,
            displayNumber: cancelled.displayNumber,
            status: 'cancelled',
            endedAt: '2026-09-23T10:00:00.000Z',
          },
        ],
      });
    });

    it('reads the chain across work items (stage 4, 7a): what it and its work item come after', async () => {
      const o = org();
      const bug = await h.store.create(workItemInput(o, 'bug'), null);
      const other = await h.store.create(workItemInput(o, 'tech_debt'), null);
      const request = await h.store.create(workItemInput(o, 'request'), null);
      const fixing = cr(o, { status: 'implementation' });
      const done = cr(o, { status: 'completed', completedAt: '2026-09-20T10:00:00.000Z' });
      const draft = cr(o);
      await link(bug.id, fixing);
      await link(other.id, done);
      await link(request.id, draft);
      await h.store.putChangeRequestOrder(o.customerId, {
        changeRequestId: draft.id,
        afterId: done.id,
        note: 'Read what it changed',
        source: 'manual',
        by: null,
      });
      await h.store.putWorkItemOrder(o.customerId, {
        workItemId: request.id,
        afterWorkItemId: bug.id,
        note: null,
        by: null,
      });
      const found = (await port.links([draft.id], EVERYONE)).get(draft.id);
      // Its own order is what it comes after; its work item's is read for its readiness.
      expect(found?.after).toEqual([done.id]);
      expect(found?.readiness).toEqual({
        kind: 'waits',
        on: [
          {
            kind: 'change_request',
            id: fixing.id,
            displayNumber: fixing.displayNumber,
            status: 'implementation',
          },
        ],
      });
    });

    it('names an earlier work item with no change request yet that it waits on; its CRs once it has some', async () => {
      const o = org();
      const earlier = await h.store.create(workItemInput(o, 'request'), null);
      const later = await h.store.create(workItemInput(o, 'request'), null);
      const draft = cr(o);
      await link(later.id, draft);
      await h.store.putWorkItemOrder(o.customerId, {
        workItemId: later.id,
        afterWorkItemId: earlier.id,
        note: 'Reminders read the invoice numbers',
        by: null,
      });
      const before = (await port.links([draft.id], EVERYONE)).get(draft.id);
      expect(before?.readiness).toMatchObject({ kind: 'waits', on: [{ id: earlier.id }] });
      expect(before?.waitsOnWorkItems).toEqual([earlier.id]);
      expect(before?.predecessors).toEqual([]);
      const building = cr(o, { status: 'design' });
      await link(earlier.id, building);
      const after = (await port.links([draft.id], EVERYONE)).get(draft.id);
      expect(after?.waitsOnWorkItems).toEqual([]);
      expect(after?.predecessors).toEqual([building.id]);
    });

    // ── open targets ──

    it('lists the open work items and the areas they target; closed ones left out', async () => {
      const o = org();
      const areas = [
        { repositoryId: o.repoA, functionalAreaId: 'orchestration' },
        { repositoryId: o.repoB, functionalAreaId: 'review-gates' },
      ];
      const todo = await h.store.create(
        workItemInput(o, 'request', { functionalAreas: areas }),
        null,
      );
      const doing = await h.store.create(workItemInput(o, 'bug', { status: 'in_progress' }), null);
      await h.store.create(workItemInput(o, 'request', { status: 'done' }), null);
      await h.store.create(
        workItemInput(o, 'request', { status: 'canceled', cancelReason: 'wont_do' }),
        null,
      );
      await h.store.create(workItemInput(org(), 'request'), null);
      expect(await port.openTargets(o.customerId, EVERYONE)).toEqual([
        {
          workItemId: todo.id,
          displayNumber: `RQ-${String(todo.number)}`,
          kind: 'request',
          title: 'A request',
          status: 'todo',
          targets: areas,
          after: [],
        },
        {
          workItemId: doing.id,
          displayNumber: `B-${String(doing.number)}`,
          kind: 'bug',
          title: 'A bug',
          status: 'in_progress',
          targets: [],
          after: [],
        },
      ]);
    });

    it('adds the work items marked Done since a time when asked', async () => {
      const o = org();
      const done = await h.store.create(workItemInput(o, 'request', { status: 'done' }), null);
      const before = new Date(done.updatedAt.getTime() - 60_000);
      const after = new Date(done.updatedAt.getTime() + 60_000);
      expect(
        (await port.openTargets(o.customerId, EVERYONE, before)).map((t) => t.workItemId),
      ).toEqual([done.id]);
      expect(await port.openTargets(o.customerId, EVERYONE, after)).toEqual([]);
    });

    // ── a work item's change requests ──

    it("answers a work item's CRs, and an Initiative's through its Epics (R26)", async () => {
      const o = org();
      const initiative = await h.store.create(workItemInput(o, 'initiative'), null);
      const epic = await h.store.create(
        workItemInput(o, 'epic', { initiativeId: initiative.id }),
        null,
      );
      const request = await h.store.create(workItemInput(o, 'request'), null);
      const e1 = cr(o);
      const e2 = cr(o);
      const r1 = cr(o);
      await link(epic.id, e1);
      await link(epic.id, e2);
      await link(request.id, r1);
      expect(await port.changeRequestsOf(o.customerId, epic.id, EVERYONE)).toEqual([e1.id, e2.id]);
      expect(await port.changeRequestsOf(o.customerId, request.id, EVERYONE)).toEqual([r1.id]);
      expect(await port.changeRequestsOf(o.customerId, initiative.id, EVERYONE)).toEqual([
        e1.id,
        e2.id,
      ]);
    });

    it("answers null for an unknown work item, and for another customer's", async () => {
      const o = org();
      const theirs = await h.store.create(workItemInput(org(), 'request'), null);
      expect(await port.changeRequestsOf(o.customerId, randomUUID(), EVERYONE)).toBeNull();
      expect(await port.changeRequestsOf(o.customerId, theirs.id, EVERYONE)).toBeNull();
    });
  });
  describeReadyToCloseContract(name, factory);
}

export function describeReadyToCloseContract(
  name: string,
  factory: () => Promise<WorkItemPortsHarness>,
): void {
  describe(`WorkItemsInFlight.readyToClose — ${name}`, () => {
    let h: WorkItemPortsHarness;
    const gateway = new FakeChangeRequestGateway();
    const port = new WorkItemsInFlightService();
    const org = contractOrgDirectory().add();
    beforeAll(async () => {
      h = await factory();
      registerWorkItemStore(h.store);
      registerChangeRequestGateway(gateway);
    });
    afterEach(async () => {
      await h.reset([org.customerId]);
    });
    afterAll(async () => {
      await h.teardown?.();
    });
    it('reads all terminal CRs independently of Done windows; only open work with a completion is ready', async () => {
      const ready = await h.store.create(workItemInput(org, 'request'), null);
      const running = await h.store.create(workItemInput(org, 'request'), null);
      const failed = await h.store.create(workItemInput(org, 'request'), null);
      const closed = await h.store.create(workItemInput(org, 'request', { status: 'done' }), null);
      for (const [item, status] of [
        [ready, 'completed'],
        [running, 'implementation'],
        [failed, 'failed'],
        [closed, 'completed'],
      ] as const) {
        const summary = gateway.seed({
          repositoryId: org.repoA,
          status,
          completedAt: '2026-01-01T00:00:00.000Z',
        });
        await h.store.link(
          item.id,
          {
            changeRequestId: summary.id,
            repositoryId: org.repoA,
            covers: [],
            after: [],
            source: MANUAL_SOURCE,
          },
          EVERYONE,
        );
      }
      expect((await port.readyToClose(org.customerId, EVERYONE)).map((item) => item.id)).toEqual([
        ready.id,
      ]);
      expect(await port.readyToClose(randomUUID(), EVERYONE)).toEqual([]);
    });
  });
}
