// The WorkItemChangeRequests port CONTRACT (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4d): which CRs a work item has and an Epic's plan, over the work item
// store under test — the fake in `pnpm check` (WorkItemChangeRequests.fake.spec.ts),
// Prisma on the e2e database (test/e2e/work-tracking/work-item-change-requests.contract.e2e.spec.ts).
//
// It also holds what the store does for the routes beside the port: a
// person's link under the version check and its place in an Epic's plan,
// delete and Make it an Epic refused while links remain, and the list's
// change request ids.
//
// The chain (_plans/initiatives-and-epics/detailed-design-stage4.md, 7a): the
// store's order rows under its rules (a cycle refused over the customer's
// whole graph, a note edited in place, an Epic's plan re-placed, a work item
// something comes after not deleted, a CR something comes after not
// unlinked, a link's `after` as rows), and the port's `startLinked` over a
// fake CR workflow: refused while it waits or after an end, and otherwise
// started as the actor, carrying the notes.

import { randomUUID } from 'node:crypto';

import type { StoredEpicPlan } from '@rogo/api-schemas';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  type ChangeRequestSummary,
  registerChangeRequestGateway,
} from '../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import {
  registerOwnerHolds,
  resetOwnerHolds,
} from '../../src/dispatch/core/ports/OwnerHolds.port.js';
import { registerWorkSignal } from '../../src/dispatch/core/ports/WorkSignal.port.js';
import { registerOrgDirectory } from '../../src/organization/core/ports/OrgDirectory.port.js';
import { DISPATCH_DECISION } from '../../src/platform/core/domain/settings/dispatcher.js';
import { registerSettings } from '../../src/platform/core/ports/Settings.port.js';
import { DISPATCHER, person } from '../../src/shared/core/domain/actor.js';
import { AlreadyStartedError } from '../../src/shared/core/domain/errors.js';
import { FakeChangeRequestGateway } from '../../src/shared/core/ports/__fakes__/FakeChangeRequestGateway.js';
import { FakeSettings } from '../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { FakeWorkSignal } from '../../src/shared/core/ports/__fakes__/FakeWorkSignal.js';
import { BRIEF_CLIP } from '../../src/work-tracking/core/domain/carried.js';
import {
  type LinkChangeRequestInput,
  type LinkSource,
  StartRefusedError,
  WorkItemLinkRefusedError,
} from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import {
  ChainRefusedError,
  ComesBeforeOthersError,
  StaleWorkItemError,
  WorkItemHasLinksError,
} from '../../src/work-tracking/core/work-items/errors.js';
import { MANUAL_SOURCE } from '../../src/work-tracking/core/work-items/links.js';
import { registerWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { WorkItemChangeRequestsService } from '../../src/work-tracking/core/work-items/work-item-change-requests.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  type ContractOrg,
  contractOrgDirectory,
  type WorkItemPortsHarness,
  workItemInput,
} from './WorkItemPorts.harness.js';

const byText = (a: string, b: string): number => a.localeCompare(b);

const intake = (): LinkSource => ({ feature: 'cr-intake', id: randomUUID() });

function linkInput(overrides: Partial<LinkChangeRequestInput> = {}): LinkChangeRequestInput {
  return {
    changeRequestId: randomUUID(),
    repositoryId: randomUUID(),
    covers: [],
    after: [],
    source: MANUAL_SOURCE,
    ...overrides,
  };
}

async function refusal(pending: Promise<unknown>): Promise<string> {
  try {
    await pending;
  } catch (error) {
    if (error instanceof WorkItemLinkRefusedError) return error.refusal;
    throw error;
  }
  throw new Error('expected the port to refuse');
}

async function chainRefusal(pending: Promise<unknown>): Promise<string> {
  try {
    await pending;
  } catch (error) {
    if (error instanceof ChainRefusedError) return error.refusal;
    throw error;
  }
  throw new Error('expected the store to refuse');
}

async function startRefusal(pending: Promise<unknown>): Promise<StartRefusedError> {
  try {
    await pending;
  } catch (error) {
    if (error instanceof StartRefusedError) return error;
    throw error;
  }
  throw new Error('expected the start to be refused');
}

// An order row as the service hands it to the store: a person's.
const crRow = (changeRequestId: string, afterId: string, note: string | null = null) => ({
  changeRequestId,
  afterId,
  note,
  source: 'manual' as const,
  by: 'auth0|writer',
});

const itemRow = (workItemId: string, afterWorkItemId: string, note: string | null = null) => ({
  workItemId,
  afterWorkItemId,
  note,
  by: 'auth0|writer',
});

const plan = (...waves: string[][]): StoredEpicPlan => ({
  goals: ['Evidence from every step'],
  waves: waves.map((changeRequests, index) => ({ changeRequests, why: `Wave ${String(index)}` })),
});

export function describeWorkItemChangeRequestsContract(
  name: string,
  factory: () => Promise<WorkItemPortsHarness>,
): void {
  describe(`WorkItemChangeRequests contract — ${name}`, () => {
    let h: WorkItemPortsHarness;
    let used: string[] = [];
    const orgs = contractOrgDirectory();
    const port = new WorkItemChangeRequestsService();
    const signals = new FakeWorkSignal();
    // The CR workflow, faked in both runs: the chain's starts go through it.
    const gateway = new FakeChangeRequestGateway();

    function org(): ContractOrg {
      const o = orgs.add();
      used.push(o.customerId);
      return o;
    }

    // The release policy (`dispatcher.decision`): `hold` keeps a waiting draft from starting —
    // the chain's refusals these cases prove; `degree` (its default) lets it start (a case below).
    const settings = new FakeSettings();

    beforeAll(async () => {
      h = await factory();
      registerSettings(settings);
      await settings.override(DISPATCH_DECISION, 'hold');
      registerWorkItemStore(h.store);
      registerOrgDirectory(orgs.directory);
      registerWorkSignal(signals);
      registerChangeRequestGateway(gateway);
    });

    afterEach(async () => {
      await h.reset(used);
      used = [];
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it('links a CR at position 1 and moves a To Do work item to In Progress', async () => {
      const o = org();
      const request = await h.store.create(workItemInput(o, 'request'), null);
      const source = intake();
      const link = await port.link(
        request.id,
        {
          changeRequestId: randomUUID(),
          repositoryId: o.repoA,
          covers: [{ id: 'DW1', text: 'It works' }],
          after: [],
          source,
        },
        EVERYONE,
      );
      expect(link).toMatchObject({
        workItemId: request.id,
        repositoryId: o.repoA,
        position: 1,
        covers: [{ id: 'DW1', text: 'It works' }],
        after: [],
        source,
      });
      expect(Number.isNaN(Date.parse(link.createdAt))).toBe(false);
      const moved = await h.store.findById(o.customerId, request.id, EVERYONE);
      expect(moved?.status).toBe('in_progress');
      expect(moved?.updatedAt.getTime()).toBeGreaterThan(request.updatedAt.getTime());
      expect(await port.ofWorkItem(request.id, EVERYONE)).toEqual([link]);
    });

    it.each([
      'in_progress',
      'done',
    ] as const)('leaves a work item that is %s as it is', async (status) => {
      const o = org();
      const request = await h.store.create(workItemInput(o, 'request', { status }), null);
      await port.link(request.id, linkInput(), EVERYONE);
      const after = await h.store.findById(o.customerId, request.id, EVERYONE);
      expect(after?.status).toBe(status);
      expect(after?.updatedAt).toEqual(request.updatedAt);
    });

    it('leaves a Canceled work item Canceled', async () => {
      const o = org();
      const request = await h.store.create(
        workItemInput(o, 'request', { status: 'canceled', cancelReason: 'wont_do' }),
        null,
      );
      await port.link(request.id, linkInput(), EVERYONE);
      expect((await h.store.findById(o.customerId, request.id, EVERYONE))?.status).toBe('canceled');
    });

    it('gives positions in link order across two intakes and a hand link', async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const first = intake();
      const second = intake();
      const c1 = await port.link(epic.id, linkInput({ source: first }), EVERYONE);
      const c2 = await port.link(
        epic.id,
        linkInput({ source: first, after: [c1.changeRequestId] }),
        EVERYONE,
      );
      const hand = await port.link(epic.id, linkInput({ after: [c2.changeRequestId] }), EVERYONE);
      const c3 = await port.link(
        epic.id,
        linkInput({ source: second, after: [hand.changeRequestId] }),
        EVERYONE,
      );
      expect([c1, c2, hand, c3].map((l) => l.position)).toEqual([1, 2, 3, 4]);
      expect((await port.ofWorkItem(epic.id, EVERYONE)).map((l) => l.changeRequestId)).toEqual(
        [c1, c2, hand, c3].map((l) => l.changeRequestId),
      );
      expect((await port.ofWorkItem(epic.id, EVERYONE))[3]?.after).toEqual([hand.changeRequestId]);
    });

    it('returns the same link when the same source links the same CR again', async () => {
      const o = org();
      const request = await h.store.create(workItemInput(o, 'request'), null);
      const input = linkInput({ source: intake(), covers: [{ id: 'DW1', text: 'It works' }] });
      const first = await port.link(request.id, input, EVERYONE);
      const version = (await h.store.findById(o.customerId, request.id, EVERYONE))?.updatedAt;
      const again = await port.link(request.id, { ...input, covers: [] }, EVERYONE);
      expect(again).toEqual(first);
      expect(await port.ofWorkItem(request.id, EVERYONE)).toHaveLength(1);
      expect((await h.store.findById(o.customerId, request.id, EVERYONE))?.updatedAt).toEqual(
        version,
      );
    });

    it('refuses the CR from another source, or on another work item, naming it', async () => {
      const o = org();
      const a = await h.store.create(workItemInput(o, 'request'), null);
      const b = await h.store.create(workItemInput(o, 'bug'), null);
      const input = linkInput({ source: intake() });
      await port.link(a.id, input, EVERYONE);
      expect(await refusal(port.link(a.id, { ...input, source: intake() }, EVERYONE))).toBe(
        'LINKED_FROM_ANOTHER_SOURCE',
      );
      expect(await refusal(port.link(a.id, { ...input, source: MANUAL_SOURCE }, EVERYONE))).toBe(
        'LINKED_FROM_ANOTHER_SOURCE',
      );
      const elsewhere = port.link(b.id, input, EVERYONE);
      await expect(elsewhere).rejects.toMatchObject({
        refusal: 'ALREADY_LINKED',
        detail: { workItem: { id: a.id, displayNumber: `RQ-${String(a.number)}` } },
      });
    });

    it('takes `after` only within the work item, and never a cycle', async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const other = await h.store.create(workItemInput(o, 'epic'), null);
      const elsewhere = await port.link(other.id, linkInput(), EVERYONE);
      const c1 = await port.link(epic.id, linkInput(), EVERYONE);
      expect(
        await refusal(
          port.link(epic.id, linkInput({ after: [elsewhere.changeRequestId] }), EVERYONE),
        ),
      ).toBe('AFTER_OUTSIDE_WORK_ITEM');
      expect(
        await refusal(port.link(epic.id, linkInput({ after: [randomUUID()] }), EVERYONE)),
      ).toBe('AFTER_OUTSIDE_WORK_ITEM');
      const self = randomUUID();
      expect(
        await refusal(
          port.link(
            epic.id,
            linkInput({ changeRequestId: self, after: [c1.changeRequestId, self] }),
            EVERYONE,
          ),
        ),
      ).toBe('AFTER_CYCLE');
      expect(await port.ofWorkItem(epic.id, EVERYONE)).toHaveLength(1);
    });

    it('refuses an Initiative, and a work item that does not exist', async () => {
      const o = org();
      const initiative = await h.store.create(workItemInput(o, 'initiative'), null);
      expect(await refusal(port.link(initiative.id, linkInput(), EVERYONE))).toBe(
        'TAKES_NO_CHANGE_REQUESTS',
      );
      expect(await refusal(port.link(randomUUID(), linkInput(), EVERYONE))).toBe('NO_WORK_ITEM');
    });

    // Meaningful against a database, where the links really race.
    it('gives concurrent links to one work item distinct positions', async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const links = await Promise.all(
        Array.from({ length: 6 }, () =>
          port.link(epic.id, linkInput({ source: intake() }), EVERYONE),
        ),
      );
      expect(links.map((l) => l.position).toSorted((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it('keeps one link when the same CR is linked twice at once from one source', async () => {
      const o = org();
      const request = await h.store.create(workItemInput(o, 'request'), null);
      const input = linkInput({ source: intake() });
      const [a, b] = await Promise.all([
        port.link(request.id, input, EVERYONE),
        port.link(request.id, input, EVERYONE),
      ]);
      expect(a).toEqual(b);
      expect(await port.ofWorkItem(request.id, EVERYONE)).toHaveLength(1);
    });

    it("keeps every version of an Epic's plan, and reads the latest", async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const c1 = await port.link(epic.id, linkInput(), EVERYONE);
      const c2 = await port.link(epic.id, linkInput({ after: [c1.changeRequestId] }), EVERYONE);
      expect(await port.planOf(epic.id)).toBeNull();
      const source = intake();
      const v1 = await port.recordPlan(epic.id, plan([c1.changeRequestId]), source);
      const v2 = await port.recordPlan(
        epic.id,
        plan([c1.changeRequestId], [c2.changeRequestId]),
        source,
      );
      expect([v1.version, v2.version]).toEqual([1, 2]);
      expect(await port.planOf(epic.id)).toEqual(v2);
      expect(v2.plan).toEqual(plan([c1.changeRequestId], [c2.changeRequestId]));
      expect(v2.source).toEqual(source);
    });

    it('refuses a plan for anything but an Epic, or naming a CR not linked to it', async () => {
      const o = org();
      const request = await h.store.create(workItemInput(o, 'request'), null);
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      expect(await refusal(port.recordPlan(request.id, plan(), intake()))).toBe('NOT_AN_EPIC');
      expect(await refusal(port.recordPlan(epic.id, plan([randomUUID()]), intake()))).toBe(
        'PLAN_NAMES_UNLINKED',
      );
      expect(await refusal(port.recordPlan(randomUUID(), plan(), intake()))).toBe('NO_WORK_ITEM');
    });

    it('unlinks a hand link and writes the plan without it; an intake link stays', async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const byIntake = await port.link(epic.id, linkInput({ source: intake() }), EVERYONE);
      const hand = await port.link(epic.id, linkInput(), EVERYONE);
      await port.recordPlan(
        epic.id,
        plan([byIntake.changeRequestId], [hand.changeRequestId]),
        intake(),
      );
      expect(await refusal(port.unlink(epic.id, byIntake.changeRequestId, EVERYONE))).toBe(
        'NOT_LINKED_BY_HAND',
      );
      expect(await refusal(port.unlink(epic.id, randomUUID(), EVERYONE))).toBe('NOT_LINKED');
      await port.unlink(epic.id, hand.changeRequestId, EVERYONE);
      expect((await port.ofWorkItem(epic.id, EVERYONE)).map((l) => l.changeRequestId)).toEqual([
        byIntake.changeRequestId,
      ]);
      const latest = await port.planOf(epic.id);
      expect(latest?.version).toBe(2);
      expect(latest?.plan.waves).toEqual([
        { changeRequests: [byIntake.changeRequestId], why: 'Wave 0' },
      ]);
      // The next link takes the next free position, after the last one there.
      expect((await port.link(epic.id, linkInput(), EVERYONE)).position).toBe(2);
    });

    it('tells the Dashboard of a link made and removed, with its customer (stage 3, 6b)', async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const hand = await port.link(epic.id, linkInput(), EVERYONE);
      await port.unlink(epic.id, hand.changeRequestId, EVERYONE);
      expect(signals.of('work_item', epic.id)).toEqual([
        { customerId: o.customerId, subject: { type: 'work_item', id: epic.id } },
        { customerId: o.customerId, subject: { type: 'work_item', id: epic.id } },
      ]);
    });

    it('refuses to unlink a CR others come after', async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const hand = await port.link(epic.id, linkInput(), EVERYONE);
      const next = await port.link(epic.id, linkInput({ after: [hand.changeRequestId] }), EVERYONE);
      await expect(port.unlink(epic.id, hand.changeRequestId, EVERYONE)).rejects.toMatchObject({
        refusal: 'OTHERS_COME_AFTER',
        detail: { changeRequestIds: [next.changeRequestId] },
      });
    });

    it('names the work item of many CRs in one call, leaving out CRs with none', async () => {
      const o = org();
      const request = await h.store.create(workItemInput(o, 'request'), null);
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const a = await port.link(request.id, linkInput(), EVERYONE);
      const b = await port.link(epic.id, linkInput(), EVERYONE);
      const none = randomUUID();
      const found = await port.workItemsOf([a.changeRequestId, b.changeRequestId, none], EVERYONE);
      expect(found.get(a.changeRequestId)).toEqual({
        id: request.id,
        customerId: o.customerId,
        kind: 'request',
        number: request.number,
        displayNumber: `RQ-${String(request.number)}`,
        title: request.title,
        status: 'in_progress',
      });
      expect(found.get(b.changeRequestId)?.displayNumber).toBe(`E-${String(epic.number)}`);
      expect(found.has(none)).toBe(false);
      expect((await port.workItemsOf([], EVERYONE)).size).toBe(0);
    });

    // ── the chain (stage 4, 7a) ──

    // A CR linked by hand to the work item, known to the CR workflow as the summary says.
    async function linkedCr(
      workItemId: string,
      repositoryId: string,
      over: Partial<ChangeRequestSummary> = {},
      after: string[] = [],
    ): Promise<ChangeRequestSummary> {
      const summary = gateway.seed({ id: randomUUID(), repositoryId, status: 'draft', ...over });
      await port.link(
        workItemId,
        linkInput({ changeRequestId: summary.id, repositoryId, after }),
        EVERYONE,
      );
      return summary;
    }

    it('writes a change request after one of another work item, and reads it back from either end', async () => {
      const o = org();
      const bug = await h.store.create(workItemInput(o, 'bug'), null);
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const earlier = await port.link(bug.id, linkInput(), EVERYONE);
      const later = await port.link(epic.id, linkInput(), EVERYONE);
      const row = await h.store.putChangeRequestOrder(
        o.customerId,
        crRow(later.changeRequestId, earlier.changeRequestId, 'Read what the fix changed'),
      );
      expect(row).toMatchObject({
        changeRequestId: later.changeRequestId,
        afterId: earlier.changeRequestId,
        note: 'Read what the fix changed',
        source: 'manual',
        createdBy: 'auth0|writer',
      });
      expect(await h.store.changeRequestOrder({ later: [later.changeRequestId] })).toEqual([row]);
      expect(await h.store.changeRequestOrder({ earlier: [earlier.changeRequestId] })).toEqual([
        row,
      ]);
      expect(await h.store.changeRequestOrder({})).toEqual([]);
      // The port's `after` is read from the rows, in any work item.
      expect((await port.ofWorkItem(epic.id, EVERYONE))[0]?.after).toEqual([
        earlier.changeRequestId,
      ]);
    });

    it('edits the note of a row that is there, keeping who wrote it and its source', async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const c1 = await port.link(epic.id, linkInput({ source: intake() }), EVERYONE);
      const c2 = await port.link(
        epic.id,
        linkInput({ source: intake(), after: [c1.changeRequestId] }),
        EVERYONE,
      );
      await port.recordPlan(epic.id, plan([c1.changeRequestId], [c2.changeRequestId]), intake());
      const [first] = await h.store.changeRequestOrder({ later: [c2.changeRequestId] });
      const edited = await h.store.putChangeRequestOrder(o.customerId, {
        ...crRow(c2.changeRequestId, c1.changeRequestId, 'Keep the old field'),
        by: 'auth0|someone-else',
      });
      expect(edited).toMatchObject({
        note: 'Keep the old field',
        source: 'plan',
        createdBy: null,
        createdAt: first?.createdAt,
      });
      expect(edited.updatedAt.getTime()).toBeGreaterThanOrEqual(first?.updatedAt.getTime() ?? 0);
      expect(await h.store.changeRequestOrder({ later: [c2.changeRequestId] })).toEqual([edited]);
      // A note is not an order: the plan keeps its version.
      expect((await port.planOf(epic.id))?.version).toBe(1);
      const cleared = await h.store.putChangeRequestOrder(
        o.customerId,
        crRow(c2.changeRequestId, c1.changeRequestId, null),
      );
      expect(cleared.note).toBeNull();
    });

    it('refuses a row that closes a cycle, over the whole customer and a work item order', async () => {
      const o = org();
      const a = await h.store.create(workItemInput(o, 'request'), null);
      const b = await h.store.create(workItemInput(o, 'bug'), null);
      const ca = await port.link(a.id, linkInput(), EVERYONE);
      const cb = await port.link(b.id, linkInput(), EVERYONE);
      // Nothing after itself.
      expect(
        await chainRefusal(
          h.store.putChangeRequestOrder(
            o.customerId,
            crRow(ca.changeRequestId, ca.changeRequestId),
          ),
        ),
      ).toBe('ORDER_CYCLE');
      await h.store.putChangeRequestOrder(
        o.customerId,
        crRow(cb.changeRequestId, ca.changeRequestId),
      );
      expect(
        await chainRefusal(
          h.store.putChangeRequestOrder(
            o.customerId,
            crRow(ca.changeRequestId, cb.changeRequestId),
          ),
        ),
      ).toBe('ORDER_CYCLE');
      // A's first change requests would wait on B's, which waits on A's.
      expect(await chainRefusal(h.store.putWorkItemOrder(o.customerId, itemRow(a.id, b.id)))).toBe(
        'ORDER_CYCLE',
      );
      // The same way round is fine.
      await h.store.putWorkItemOrder(o.customerId, itemRow(b.id, a.id));
      expect(await h.store.changeRequestOrder({ later: [ca.changeRequestId] })).toEqual([]);
      expect(await h.store.workItemOrder({ later: [a.id] }, EVERYONE)).toEqual([]);
    });

    it('refuses a cycle of work items that have no change request yet', async () => {
      const o = org();
      const a = await h.store.create(workItemInput(o, 'request'), null);
      const b = await h.store.create(workItemInput(o, 'request'), null);
      const c = await h.store.create(workItemInput(o, 'bug'), null);
      await h.store.putWorkItemOrder(o.customerId, itemRow(b.id, a.id));
      await h.store.putWorkItemOrder(o.customerId, itemRow(c.id, b.id));
      expect(await chainRefusal(h.store.putWorkItemOrder(o.customerId, itemRow(a.id, c.id)))).toBe(
        'ORDER_CYCLE',
      );
      expect(await chainRefusal(h.store.putWorkItemOrder(o.customerId, itemRow(a.id, a.id)))).toBe(
        'ORDER_CYCLE',
      );
    });

    it('writes a work item after another, edits its note, and removes it', async () => {
      const o = org();
      const a = await h.store.create(workItemInput(o, 'request'), null);
      const b = await h.store.create(workItemInput(o, 'epic'), null);
      const row = await h.store.putWorkItemOrder(o.customerId, itemRow(b.id, a.id, 'After A'));
      expect(row).toMatchObject({
        workItemId: b.id,
        afterWorkItemId: a.id,
        note: 'After A',
        createdBy: 'auth0|writer',
      });
      expect(await h.store.workItemOrder({ later: [b.id] }, EVERYONE)).toEqual([row]);
      expect(await h.store.workItemOrder({ earlier: [a.id] }, EVERYONE)).toEqual([row]);
      const edited = await h.store.putWorkItemOrder(o.customerId, {
        ...itemRow(b.id, a.id, 'After A, read its PR'),
        by: 'auth0|someone-else',
      });
      expect(edited).toMatchObject({ note: 'After A, read its PR', createdBy: 'auth0|writer' });
      expect(await h.store.workItemOrder({ later: [b.id] }, EVERYONE)).toHaveLength(1);
      await h.store.removeWorkItemOrder(o.customerId, b.id, a.id);
      expect(await h.store.workItemOrder({ later: [b.id] }, EVERYONE)).toEqual([]);
      expect(await chainRefusal(h.store.removeWorkItemOrder(o.customerId, b.id, a.id))).toBe(
        'NO_SUCH_ORDER',
      );
    });

    it('removes a change request order, and refuses NO_SUCH_ORDER for one that is not there', async () => {
      const o = org();
      const a = await h.store.create(workItemInput(o, 'request'), null);
      const b = await h.store.create(workItemInput(o, 'request'), null);
      const ca = await port.link(a.id, linkInput(), EVERYONE);
      const cb = await port.link(b.id, linkInput(), EVERYONE);
      await h.store.putChangeRequestOrder(
        o.customerId,
        crRow(cb.changeRequestId, ca.changeRequestId),
      );
      await h.store.removeChangeRequestOrder(o.customerId, cb.changeRequestId, ca.changeRequestId);
      expect(await h.store.changeRequestOrder({ later: [cb.changeRequestId] })).toEqual([]);
      expect((await port.ofWorkItem(b.id, EVERYONE))[0]?.after).toEqual([]);
      expect(
        await chainRefusal(
          h.store.removeChangeRequestOrder(o.customerId, cb.changeRequestId, ca.changeRequestId),
        ),
      ).toBe('NO_SUCH_ORDER');
    });

    it("gives an Epic's plan a version placing a CR after one of the Epic, and again when it goes", async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const bug = await h.store.create(workItemInput(o, 'bug'), null);
      const c1 = await port.link(epic.id, linkInput({ source: intake() }), EVERYONE);
      const c2 = await port.link(epic.id, linkInput({ source: intake() }), EVERYONE);
      const outside = await port.link(bug.id, linkInput(), EVERYONE);
      await port.recordPlan(epic.id, plan([c1.changeRequestId, c2.changeRequestId]), intake());

      // After one outside the Epic: its place in the plan does not move.
      await h.store.putChangeRequestOrder(
        o.customerId,
        crRow(c2.changeRequestId, outside.changeRequestId),
      );
      expect((await port.planOf(epic.id))?.version).toBe(1);

      await h.store.putChangeRequestOrder(
        o.customerId,
        crRow(c2.changeRequestId, c1.changeRequestId),
      );
      const placed = await port.planOf(epic.id);
      expect(placed?.version).toBe(2);
      expect(placed?.plan['goals']).toEqual(['Evidence from every step']);
      expect(placed?.plan.waves.map((w) => w.changeRequests)).toEqual([
        [c1.changeRequestId],
        [c2.changeRequestId],
      ]);
      expect(placed?.source).toEqual(MANUAL_SOURCE);

      await h.store.removeChangeRequestOrder(o.customerId, c2.changeRequestId, c1.changeRequestId);
      const back = await port.planOf(epic.id);
      expect(back?.version).toBe(3);
      expect(back?.plan.waves.map((w) => w.changeRequests)).toEqual([
        [c1.changeRequestId, c2.changeRequestId],
      ]);
    });

    it('refuses to delete a work item something comes after, naming it; the later one goes with its row', async () => {
      const o = org();
      const earlier = await h.store.create(workItemInput(o, 'request'), null);
      const later = await h.store.create(workItemInput(o, 'bug'), null);
      await h.store.putWorkItemOrder(o.customerId, itemRow(later.id, earlier.id));
      const refused = h.store.delete(o.customerId, earlier.id, EVERYONE);
      await expect(refused).rejects.toBeInstanceOf(ComesBeforeOthersError);
      await expect(refused).rejects.toMatchObject({
        after: [{ id: later.id, kind: 'bug', number: later.number }],
      });
      expect(await h.store.findById(o.customerId, earlier.id, EVERYONE)).not.toBeNull();
      await h.store.delete(o.customerId, later.id, EVERYONE);
      expect(await h.store.workItemOrder({ earlier: [earlier.id] }, EVERYONE)).toEqual([]);
      await h.store.delete(o.customerId, earlier.id, EVERYONE);
      expect(await h.store.findById(o.customerId, earlier.id, EVERYONE)).toBeNull();
    });

    it('refuses to unlink a CR a CR of another work item comes after; the later one unlinks with its order', async () => {
      const o = org();
      const request = await h.store.create(workItemInput(o, 'request'), null);
      const bug = await h.store.create(workItemInput(o, 'bug'), null);
      const earlier = await port.link(request.id, linkInput(), EVERYONE);
      const later = await port.link(bug.id, linkInput(), EVERYONE);
      await h.store.putChangeRequestOrder(
        o.customerId,
        crRow(later.changeRequestId, earlier.changeRequestId),
      );
      await expect(
        port.unlink(request.id, earlier.changeRequestId, EVERYONE),
      ).rejects.toMatchObject({
        refusal: 'OTHERS_COME_AFTER',
        detail: { changeRequestIds: [later.changeRequestId] },
      });
      await port.unlink(bug.id, later.changeRequestId, EVERYONE);
      expect(await h.store.changeRequestOrder({ later: [later.changeRequestId] })).toEqual([]);
      await port.unlink(request.id, earlier.changeRequestId, EVERYONE);
      expect(await port.ofWorkItem(request.id, EVERYONE)).toEqual([]);
    });

    it("writes a link's `after` as rows, the source from the link's, and reads it back", async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const byIntake = intake();
      const c1 = await port.link(epic.id, linkInput({ source: byIntake }), EVERYONE);
      const c2 = await port.link(epic.id, linkInput({ source: byIntake }), EVERYONE);
      const planned = await port.link(
        epic.id,
        linkInput({ source: byIntake, after: [c1.changeRequestId, c2.changeRequestId] }),
        EVERYONE,
      );
      const byHand = await port.link(
        epic.id,
        linkInput({ after: [planned.changeRequestId] }),
        EVERYONE,
      );
      expect(planned.after.toSorted(byText)).toEqual(
        [c1.changeRequestId, c2.changeRequestId].toSorted(byText),
      );
      const rows = await h.store.changeRequestOrder({
        later: [planned.changeRequestId, byHand.changeRequestId],
      });
      expect(
        rows
          .map((r) => ({
            later: r.changeRequestId,
            earlier: r.afterId,
            source: r.source,
            note: r.note,
          }))
          .toSorted((x, y) => byText(`${x.later}${x.earlier}`, `${y.later}${y.earlier}`)),
      ).toEqual(
        [
          {
            later: planned.changeRequestId,
            earlier: c1.changeRequestId,
            source: 'plan',
            note: null,
          },
          {
            later: planned.changeRequestId,
            earlier: c2.changeRequestId,
            source: 'plan',
            note: null,
          },
          {
            later: byHand.changeRequestId,
            earlier: planned.changeRequestId,
            source: 'manual',
            note: null,
          },
        ].toSorted((x, y) => byText(`${x.later}${x.earlier}`, `${y.later}${y.earlier}`)),
      );
      const read = await port.ofWorkItem(epic.id, EVERYONE);
      expect(
        read.find((l) => l.changeRequestId === planned.changeRequestId)?.after.toSorted(byText),
      ).toEqual([c1.changeRequestId, c2.changeRequestId].toSorted(byText));
      expect(read.find((l) => l.changeRequestId === byHand.changeRequestId)?.after).toEqual([
        planned.changeRequestId,
      ]);
    });

    // ── startLinked ──

    it('refuses NOT_READY while a draft waits, naming what it waits on, and starts nothing', async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const first = await linkedCr(epic.id, o.repoA, { status: 'design' });
      const next = await linkedCr(epic.id, o.repoA, {}, [first.id]);
      const refused = await startRefusal(
        port.startLinked(next.id, { by: person('auth0|p') }, EVERYONE),
      );
      expect(refused.refusal).toBe('NOT_READY');
      expect(refused.readiness).toEqual({
        kind: 'waits',
        on: [
          {
            kind: 'change_request',
            id: first.id,
            displayNumber: first.displayNumber,
            status: 'design',
          },
        ],
      });
      expect(refused.message).toContain(first.displayNumber);
      expect(gateway.starts.has(next.id)).toBe(false);
    });

    it('starts a waiting draft when the release policy is degree', async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const first = await linkedCr(epic.id, o.repoA, { status: 'design' });
      const next = await linkedCr(epic.id, o.repoA, {}, [first.id]);
      await settings.override(DISPATCH_DECISION, 'degree');
      try {
        await port.startLinked(next.id, { by: person('auth0|p') }, EVERYONE);
      } finally {
        await settings.override(DISPATCH_DECISION, 'hold');
      }
      expect(gateway.starts.has(next.id)).toBe(true);
    });

    it('refuses NOT_READY while its work item comes after an open one with no change request', async () => {
      const o = org();
      const before = await h.store.create(workItemInput(o, 'bug'), null);
      const request = await h.store.create(workItemInput(o, 'request'), null);
      await h.store.putWorkItemOrder(o.customerId, itemRow(request.id, before.id));
      const draft = await linkedCr(request.id, o.repoA);
      const refused = await startRefusal(port.startLinked(draft.id, { by: DISPATCHER }, EVERYONE));
      expect(refused.refusal).toBe('NOT_READY');
      expect(refused.readiness).toEqual({
        kind: 'waits',
        on: [
          {
            kind: 'work_item',
            id: before.id,
            displayNumber: `B-${String(before.number)}`,
            status: 'todo',
          },
        ],
      });
      expect(gateway.starts.has(draft.id)).toBe(false);
    });

    it('refuses PREDECESSOR_ENDED after an end, and starts it anyway when asked', async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const failed = await linkedCr(epic.id, o.repoA, { status: 'failed' });
      const next = await linkedCr(epic.id, o.repoA, {}, [failed.id]);
      const refused = await startRefusal(
        port.startLinked(next.id, { by: person('auth0|p') }, EVERYONE),
      );
      expect(refused.refusal).toBe('PREDECESSOR_ENDED');
      expect(refused.readiness).toMatchObject({ kind: 'ended', by: [{ id: failed.id }] });
      expect(gateway.starts.has(next.id)).toBe(false);

      const started = await port.startLinked(
        next.id,
        { by: person('auth0|p'), anyway: true },
        EVERYONE,
      );
      expect(started.workflowId).toBe(`cr-${next.id}`);
      // A failed one carries nothing. Phase 5 (functional-area-hierarchy 5.3): Start anyway also
      // acknowledges the start admission's overlap warning.
      expect(gateway.starts.get(next.id)).toEqual({
        by: { kind: 'person', sub: 'auth0|p' },
        carried: [],
        acknowledged: true,
      });
    });

    it('refuses OWNER_HOLD while the product owner holds its work item, even started anyway, and starts once lifted', async () => {
      const o = org();
      const request = await h.store.create(workItemInput(o, 'request'), null);
      const draft = await linkedCr(request.id, o.repoA);
      const held = new Set([request.id]);
      registerOwnerHolds({
        heldOf: (_customerId, ids) =>
          Promise.resolve(
            new Map(
              ids
                .filter((id) => held.has(id))
                .map((id) => [
                  id,
                  {
                    workItemId: id,
                    requestId: id,
                    heldBy: 'auth0|owner',
                    heldAt: '2026-12-21T09:00:00.000Z',
                  },
                ]),
            ),
          ),
      });
      try {
        for (const options of [{ by: DISPATCHER }, { by: person('auth0|p'), anyway: true }]) {
          const refused = await startRefusal(port.startLinked(draft.id, options, EVERYONE));
          expect(refused.refusal).toBe('OWNER_HOLD');
          expect(refused.message).toBe('It is on hold by the product owner.');
        }
        expect(gateway.starts.has(draft.id)).toBe(false);
        held.clear();
        await port.startLinked(draft.id, { by: person('auth0|p') }, EVERYONE);
        expect(gateway.starts.has(draft.id)).toBe(true);
      } finally {
        resetOwnerHolds();
      }
    });

    it('starts a ready draft as the actor, carrying the notes of what it comes after', async () => {
      const o = org();
      const bug = await h.store.create(workItemInput(o, 'bug'), null);
      const admin = await h.store.create(workItemInput(o, 'tech_debt'), null);
      const byHand = await h.store.create(workItemInput(o, 'request', { status: 'done' }), null);
      const request = await h.store.create(workItemInput(o, 'request'), null);
      const fix = await linkedCr(bug.id, o.repoA, {
        status: 'completed',
        title: 'Fix the login',
        completedAt: '2026-09-20T10:00:00.000Z',
      });
      const elsewhere = await linkedCr(admin.id, o.repoB, {
        status: 'completed',
        title: 'Admin records it',
        completedAt: '2026-09-21T10:00:00.000Z',
      });
      gateway.completed.set(fix.id, {
        prUrl: 'https://github.com/o/r/pull/9',
        mergeSha: 'b'.repeat(40),
        changed: [{ functionalAreaId: 'work-items', files: 2 }],
        documentsPath: '_rogo/change-requests/CR-9-fix-the-login',
        requirements: 'x'.repeat(BRIEF_CLIP + 500),
      });
      gateway.completed.set(elsewhere.id, {
        prUrl: null,
        mergeSha: null,
        changed: [],
        documentsPath: '_rogo/change-requests/CR-1-admin-records-it',
        requirements: 'The admin records who did it.',
      });
      const draft = await linkedCr(request.id, o.repoA);
      await h.store.putChangeRequestOrder(
        o.customerId,
        crRow(draft.id, fix.id, 'Read what the fix changed'),
      );
      await h.store.putChangeRequestOrder(o.customerId, crRow(draft.id, elsewhere.id));
      await h.store.putWorkItemOrder(o.customerId, itemRow(request.id, byHand.id, 'Fixed by hand'));

      const before = signals.of('work_item', request.id).length;
      await port.startLinked(draft.id, { by: person('auth0|starter') }, EVERYONE);

      const start = gateway.starts.get(draft.id);
      expect(start?.by).toEqual({ kind: 'person', sub: 'auth0|starter' });
      const carried = start?.carried ?? [];
      expect(carried.map((c) => [c.from.kind, c.from.id, c.note])).toEqual([
        ['change_request', fix.id, 'Read what the fix changed'],
        ['change_request', elsewhere.id, null],
        ['work_item', byHand.id, 'Fixed by hand'],
      ]);
      const [fromFix, fromElsewhere, fromByHand] = carried;
      expect(fromFix?.from).toEqual({
        kind: 'change_request',
        id: fix.id,
        displayNumber: fix.displayNumber,
        title: 'Fix the login',
      });
      expect(fromFix?.changeRequests).toEqual([
        {
          displayNumber: fix.displayNumber,
          repositoryName: fix.repositoryName,
          title: 'Fix the login',
          prUrl: 'https://github.com/o/r/pull/9',
          mergeSha: 'b'.repeat(40),
          changed: [{ functionalAreaId: 'work-items', files: 2 }],
          sameRepository: true,
          documentsPath: '_rogo/change-requests/CR-9-fix-the-login',
          brief: `${'x'.repeat(BRIEF_CLIP - 1)}…`,
        },
      ]);
      // Another repository: no documents path, the brief whole.
      expect(fromElsewhere?.changeRequests).toMatchObject([
        { sameRepository: false, documentsPath: null, brief: 'The admin records who did it.' },
      ]);
      // A work item Done with no change request: its note, nothing it changed.
      expect(fromByHand).toEqual({
        from: {
          kind: 'work_item',
          id: byHand.id,
          displayNumber: `RQ-${String(byHand.number)}`,
          title: 'A request',
        },
        note: 'Fixed by hand',
        changeRequests: [],
      });
      // Its work item is told.
      expect(signals.of('work_item', request.id).length).toBe(before + 1);
    });

    it('carries the change requests of the work item its work item comes after, to a first-wave draft', async () => {
      const o = org();
      const earlier = await h.store.create(workItemInput(o, 'epic'), null);
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const done = await linkedCr(earlier.id, o.repoA, { status: 'completed' });
      const cancelled = await linkedCr(earlier.id, o.repoA, { status: 'cancelled' });
      await h.store.putWorkItemOrder(o.customerId, itemRow(epic.id, earlier.id, 'After E'));
      const first = await linkedCr(epic.id, o.repoA);
      await port.startLinked(first.id, { by: DISPATCHER }, EVERYONE);
      const start = gateway.starts.get(first.id);
      expect(start?.by).toEqual(DISPATCHER);
      expect(start?.carried).toMatchObject([
        {
          from: { kind: 'work_item', id: earlier.id, displayNumber: `E-${String(earlier.number)}` },
          note: 'After E',
          changeRequests: [{ displayNumber: done.displayNumber }],
        },
      ]);
      expect(JSON.stringify(start?.carried)).not.toContain(cancelled.displayNumber);
    });

    it('starts a CR with no work item with nothing carried, and passes the CR workflow’s refusal on', async () => {
      const o = org();
      const alone = gateway.seed({ id: randomUUID(), repositoryId: o.repoA });
      await port.startLinked(alone.id, { by: person('auth0|p') }, EVERYONE);
      expect(gateway.starts.get(alone.id)).toEqual({ by: { kind: 'person', sub: 'auth0|p' } });
      // Claimed once: a second start is the CR workflow's to refuse.
      await expect(
        port.startLinked(alone.id, { by: person('auth0|q') }, EVERYONE),
      ).rejects.toBeInstanceOf(AlreadyStartedError);
    });

    // ── what the store does beside the port ──

    it("refuses a person's link from an old version, and writes nothing", async () => {
      const o = org();
      const request = await h.store.create(workItemInput(o, 'request'), null);
      const stale = new Date(request.updatedAt.getTime() - 1000);
      await expect(
        h.store.link(request.id, linkInput(), EVERYONE, { expectedUpdatedAt: stale }),
      ).rejects.toBeInstanceOf(StaleWorkItemError);
      expect(await port.ofWorkItem(request.id, EVERYONE)).toEqual([]);
      await h.store.link(request.id, linkInput(), EVERYONE, {
        expectedUpdatedAt: request.updatedAt,
      });
      expect(await port.ofWorkItem(request.id, EVERYONE)).toHaveLength(1);
    });

    it("places a person's link in the Epic's plan, in the wave after what it comes after", async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const c1 = await port.link(epic.id, linkInput({ source: intake() }), EVERYONE);
      const c2 = await port.link(epic.id, linkInput({ source: intake() }), EVERYONE);
      await port.recordPlan(epic.id, plan([c1.changeRequestId], [c2.changeRequestId]), intake());
      const late = await h.store.link(
        epic.id,
        linkInput({ after: [c2.changeRequestId] }),
        EVERYONE,
        {
          placeInPlan: true,
        },
      );
      const alongside = await h.store.link(
        epic.id,
        linkInput({ after: [c1.changeRequestId] }),
        EVERYONE,
        {
          placeInPlan: true,
        },
      );
      const latest = await port.planOf(epic.id);
      expect(latest?.version).toBe(3);
      expect(latest?.plan['goals']).toEqual(['Evidence from every step']);
      expect(latest?.plan.waves.map((w) => w.changeRequests)).toEqual([
        [c1.changeRequestId],
        [c2.changeRequestId, alongside.changeRequestId],
        [late.changeRequestId],
      ]);
    });

    it('refuses to delete a work item with links, unless they are the ones it may drop', async () => {
      const o = org();
      const epic = await h.store.create(workItemInput(o, 'epic'), null);
      const link = await port.link(epic.id, linkInput(), EVERYONE);
      await port.recordPlan(epic.id, plan([link.changeRequestId]), intake());
      await expect(h.store.delete(o.customerId, epic.id, EVERYONE)).rejects.toBeInstanceOf(
        WorkItemHasLinksError,
      );
      expect(await h.store.findById(o.customerId, epic.id, EVERYONE)).not.toBeNull();
      await h.store.delete(o.customerId, epic.id, EVERYONE, [link.changeRequestId]);
      expect(await h.store.findById(o.customerId, epic.id, EVERYONE)).toBeNull();
      expect(await port.ofWorkItem(epic.id, EVERYONE)).toEqual([]);
      expect(await port.planOf(epic.id)).toBeNull();
      expect((await port.workItemsOf([link.changeRequestId], EVERYONE)).size).toBe(0);
    });

    it('makes a work item an Epic in one write: kind, text, projects; the number stays', async () => {
      const o = org();
      const bug = await h.store.create(workItemInput(o, 'bug'), null);
      const epic = await h.store.convertToEpic(
        o.customerId,
        bug.id,
        {
          description: 'What the bug is\n\n## Steps to reproduce\n\n1. Open',
          acceptanceCriteria: 'It logs in\nIt works',
          projectIds: [o.projectA, o.projectB],
        },
        bug.updatedAt,
      );
      expect(epic).toMatchObject({
        id: bug.id,
        kind: 'epic',
        number: bug.number,
        description: 'What the bug is\n\n## Steps to reproduce\n\n1. Open',
        acceptanceCriteria: 'It logs in\nIt works',
        initiativeId: null,
        outOfScope: null,
        status: 'todo',
      });
      expect(epic.projectIds.toSorted(byText)).toEqual([o.projectA, o.projectB].toSorted(byText));
      expect('severity' in epic).toBe(false);
      expect(epic.updatedAt.getTime()).toBeGreaterThan(bug.updatedAt.getTime());
      expect(await h.store.findById(o.customerId, bug.id, EVERYONE)).toEqual(epic);
    });

    it('refuses to make one an Epic from an old version, or while it has a link', async () => {
      const o = org();
      const request = await h.store.create(workItemInput(o, 'request'), null);
      const change = { description: 'd', acceptanceCriteria: null, projectIds: [o.projectA] };
      await expect(
        h.store.convertToEpic(
          o.customerId,
          request.id,
          change,
          new Date(request.updatedAt.getTime() - 1000),
        ),
      ).rejects.toBeInstanceOf(StaleWorkItemError);
      const link = await port.link(request.id, linkInput(), EVERYONE);
      const moved = await h.store.findById(o.customerId, request.id, EVERYONE);
      if (moved === null) throw new Error('the request is there');
      await expect(
        h.store.convertToEpic(o.customerId, request.id, change, moved.updatedAt),
      ).rejects.toBeInstanceOf(WorkItemHasLinksError);
      expect((await h.store.findById(o.customerId, request.id, EVERYONE))?.kind).toBe('request');
      const epic = await h.store.convertToEpic(o.customerId, request.id, change, moved.updatedAt, [
        link.changeRequestId,
      ]);
      expect(epic.kind).toBe('epic');
      expect(await port.ofWorkItem(request.id, EVERYONE)).toEqual([]);
    });

    it("lists each work item's CR ids in order, and an Initiative's through its Epics", async () => {
      const o = org();
      const initiative = await h.store.create(workItemInput(o, 'initiative'), null);
      const epic = await h.store.create(
        workItemInput(o, 'epic', { initiativeId: initiative.id }),
        null,
      );
      const request = await h.store.create(workItemInput(o, 'request'), null);
      const e1 = await port.link(epic.id, linkInput(), EVERYONE);
      const e2 = await port.link(epic.id, linkInput(), EVERYONE);
      const r1 = await port.link(request.id, linkInput(), EVERYONE);
      const page = await h.store.list({ customerId: o.customerId }, EVERYONE);
      const row = (id: string) => page.rows.find((r) => r.id === id);
      expect(row(epic.id)?.changeRequestIds).toEqual([e1.changeRequestId, e2.changeRequestId]);
      expect(row(request.id)?.changeRequestIds).toEqual([r1.changeRequestId]);
      expect(row(initiative.id)?.changeRequestIds).toEqual([]);
      expect(row(initiative.id)?.rollup?.changeRequestCount).toBe(2);
    });
  });
}
