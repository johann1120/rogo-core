// The IWorkItemStore port CONTRACT (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 1): the cases every store must keep, run once against the fake (in
// `pnpm check`, WorkItemStore.fake.spec.ts) and once against the Prisma store
// on the e2e database (in `check:all`, test/e2e/work-tracking/work-item-store.contract.e2e.spec.ts).
//
// Customer and client ids are fresh per case: work items hold them as plain
// ids, so no org rows are needed, and no case sees another's work items.

import { randomUUID } from 'node:crypto';

import {
  type CrStatus,
  type WorkItemInput,
  type WorkItemKind,
  workItemInputSchema,
} from '@rogo/api-schemas';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { person } from '../../src/shared/core/domain/actor.js';
import {
  type CompletionFacts,
  completionFactsOf,
} from '../../src/work-tracking/core/work-items/completion.js';
import { doneWhenLines } from '../../src/work-tracking/core/work-items/done-when.js';
import {
  HasDuplicatesError,
  StaleWorkItemError,
  WorkItemNotFoundError,
} from '../../src/work-tracking/core/work-items/errors.js';
import { MANUAL_SOURCE } from '../../src/work-tracking/core/work-items/links.js';
import type { IWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import type { WorkItem } from '../../src/work-tracking/core/work-items/types.js';
import { byId } from '../../src/work-tracking/core/work-items/work-item-fields.js';
import { EVERYONE } from '../_helpers/tool-call.js';

export interface WorkItemStoreContractHarness {
  port: IWorkItemStore;
  // Removes every work item, link and counter of these customers.
  reset(customerIds: string[]): Promise<void>;
  // A change request in this status, as the CR workflow keeps it: what the guarded completion
  // reads each linked CR's status from (_plans/work-tracking-agent-interface.md, 3.3).
  changeRequest(status: CrStatus): Promise<{ id: string; repositoryId: string }>;
  // Its status moved, as a restart moves it.
  setChangeRequestStatus(id: string, status: CrStatus): Promise<void>;
  teardown?(): Promise<void>;
}

// Each kind's input with its own fields filled, so a round trip proves the
// kind's row is written and read back.
const OWN_FIELDS: Record<WorkItemKind, Record<string, unknown>> = {
  initiative: { successMeasure: 'Churn under 2%' },
  epic: { outOfScope: 'Mobile' },
  request: { requestType: 'feature', why: 'Customers ask for it' },
  bug: {
    severity: 'high',
    expected: 'It logs in',
    steps: '1. Open\n2. Click',
    environment: 'production, v1.4.2 (abc123)',
    evidence: 'corr_abc',
    proposedFix: 'Retry the token refresh',
  },
  tech_debt: {
    cost: 'Every deploy takes an hour',
    proposedFix: 'Cache the build',
    foundIn: 'CR-12',
    category: 'operations',
  },
};

interface Scope {
  clientId: string;
  customerId: string;
}

function input(
  scope: Scope,
  kind: WorkItemKind,
  overrides: Record<string, unknown> = {},
): WorkItemInput {
  const takesProjects = kind !== 'initiative';
  return workItemInputSchema.parse({
    ...scope,
    kind,
    title: `A ${kind}`,
    description: `What the ${kind} is`,
    ...(kind !== 'initiative' && { acceptanceCriteria: 'It works\nIt is fast' }),
    reporter: 'ops@example.com',
    projectIds: takesProjects ? [randomUUID()] : [],
    ...own(kind),
    ...overrides,
  });
}

const OWN = new Map(Object.entries(OWN_FIELDS));
const own = (kind: WorkItemKind): Record<string, unknown> => OWN.get(kind) ?? {};

const KINDS: WorkItemKind[] = ['initiative', 'epic', 'request', 'bug', 'tech_debt'];

const itemOrder = (a: { id: string }, b: { id: string }): number => byId(a.id, b.id);

// Past the millisecond the last write was made in, so an order by update time
// is not a tie.
function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5));
}

export function describeWorkItemStoreContract(
  name: string,
  factory: () => Promise<WorkItemStoreContractHarness>,
): void {
  describe(`IWorkItemStore contract — ${name}`, () => {
    let h: WorkItemStoreContractHarness;
    let used: string[] = [];

    function scope(): Scope {
      const s = { clientId: randomUUID(), customerId: randomUUID() };
      used.push(s.customerId);
      return s;
    }

    beforeAll(async () => {
      h = await factory();
    });

    afterEach(async () => {
      await h.reset(used);
      used = [];
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it.each(KINDS)('creates, reads, updates and deletes a %s with its own fields', async (kind) => {
      const s = scope();
      const created = await h.port.create(input(s, kind), person('ops@example.com'));
      expect(created).toMatchObject({
        kind,
        clientId: s.clientId,
        customerId: s.customerId,
        number: 1,
        title: `A ${kind}`,
        status: 'todo',
        cancelReason: null,
        reporter: 'ops@example.com',
        createdBy: { kind: 'person', sub: 'ops@example.com' },
        ...own(kind),
      });
      await expect(h.port.findById(s.customerId, created.id, EVERYONE)).resolves.toEqual(created);

      const changed = await h.port.update(
        s.customerId,
        created.id,
        input(s, kind, { title: 'Renamed', status: 'in_progress' }),
        created.updatedAt,
      );
      expect(changed).toMatchObject({ title: 'Renamed', status: 'in_progress', number: 1 });
      expect(changed.updatedAt.getTime()).toBeGreaterThan(created.updatedAt.getTime());
      expect(changed.createdAt).toEqual(created.createdAt);
      await expect(h.port.findById(s.customerId, created.id, EVERYONE)).resolves.toEqual(changed);

      await h.port.delete(s.customerId, created.id, EVERYONE);
      await expect(h.port.findById(s.customerId, created.id, EVERYONE)).resolves.toBeNull();
    });

    it('reads several work items whole, each as findById does, and none of another customer', async () => {
      const s = scope();
      const items = [];
      for (const kind of KINDS) {
        items.push(await h.port.create(input(s, kind), person('ops@example.com')));
      }
      const other = await h.port.create(input(scope(), 'bug'), person('ops@example.com'));

      const all = await h.port.findByIds(s.customerId, EVERYONE);
      expect(all.toSorted(itemOrder)).toEqual(items.toSorted(itemOrder));
      const [bug, epic] = [items[3], items[1]];
      if (bug === undefined || epic === undefined) throw new Error('missing item');
      const some = await h.port.findByIds(s.customerId, EVERYONE, [
        bug.id,
        epic.id,
        other.id,
        randomUUID(),
      ]);
      expect(some.toSorted(itemOrder)).toEqual([bug, epic].toSorted(itemOrder));
      await expect(h.port.findByIds(s.customerId, EVERYONE, [])).resolves.toEqual([]);
    });

    it('clears an own field an update leaves out', async () => {
      const s = scope();
      const bug = await h.port.create(input(s, 'bug'), null);
      const updated = await h.port.update(
        s.customerId,
        bug.id,
        input(s, 'bug', { steps: null, evidence: undefined, severity: undefined }),
        bug.updatedAt,
      );
      expect(updated).toMatchObject({ steps: null, evidence: null, severity: 'medium' });
    });

    it('keeps a proposed approach through create, read and update; a full update without it clears it', async () => {
      const s = scope();
      const approach = '1. Add the column\n2. Read it in the brief';
      const created = await h.port.create(input(s, 'request', { guidance: approach }), null);
      expect(created.guidance).toBe(approach);
      await expect(h.port.findById(s.customerId, created.id, EVERYONE)).resolves.toMatchObject({
        guidance: approach,
      });
      const renamed = await h.port.update(
        s.customerId,
        created.id,
        input(s, 'request', { title: 'Renamed', guidance: approach }),
        created.updatedAt,
      );
      expect(renamed).toMatchObject({ title: 'Renamed', guidance: approach });
      const cleared = await h.port.update(
        s.customerId,
        created.id,
        input(s, 'request', { title: 'Renamed' }),
        renamed.updatedAt,
      );
      expect(cleared.guidance).toBeNull();
      const bug = await h.port.create(input(s, 'bug'), null);
      expect(bug.guidance).toBeNull();
    });

    it('gives every kind one number sequence per customer, never reused', async () => {
      const s = scope();
      const other = scope();
      const a = await h.port.create(input(s, 'request'), null);
      const b = await h.port.create(input(s, 'bug'), null);
      await h.port.create(input(other, 'bug'), null);
      await h.port.delete(s.customerId, b.id, EVERYONE);
      const c = await h.port.create(input(s, 'tech_debt'), null);
      expect([a.number, b.number, c.number]).toEqual([1, 2, 3]);
    });

    // Meaningful against a database, where the creates really race.
    it('gives concurrent creates of different kinds distinct numbers', async () => {
      const s = scope();
      const kinds: WorkItemKind[] = ['request', 'bug', 'tech_debt', 'epic', 'initiative'];
      const created = await Promise.all(
        [...kinds, ...kinds].map((kind) => h.port.create(input(s, kind), null)),
      );
      const numbers = created.map((item) => item.number).toSorted((x, y) => x - y);
      expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    });

    it('links an Epic to its Initiative, and deleting the Initiative unlinks it', async () => {
      const s = scope();
      const initiative = await h.port.create(input(s, 'initiative'), null);
      const epic = await h.port.create(input(s, 'epic', { initiativeId: initiative.id }), null);
      expect(epic).toMatchObject({ initiativeId: initiative.id });
      expect(await h.port.epicsOf(s.customerId, initiative.id, EVERYONE)).toEqual([
        { id: epic.id, kind: 'epic', number: epic.number, title: epic.title, status: 'todo' },
      ]);
      expect('initiativeId' in initiative).toBe(false);

      await h.port.delete(s.customerId, initiative.id, EVERYONE);
      const after = await h.port.findById(s.customerId, epic.id, EVERYONE);
      expect(after).toMatchObject({ initiativeId: null });
      expect(after?.updatedAt).toEqual(epic.updatedAt);
    });

    it('refuses to delete a work item others duplicate, naming them', async () => {
      const s = scope();
      const survivor = await h.port.create(input(s, 'bug'), null);
      const copy = await h.port.create(
        input(s, 'bug', {
          status: 'canceled',
          cancelReason: 'duplicate',
          duplicateOfId: survivor.id,
        }),
        null,
      );
      const listed = await h.port.list({ customerId: s.customerId }, EVERYONE);
      expect(listed.rows.find((row) => row.id === copy.id)?.duplicateOfId).toBe(survivor.id);
      expect(listed.rows.find((row) => row.id === survivor.id)?.duplicateOfId).toBeNull();

      const refusal = await h.port
        .delete(s.customerId, survivor.id, EVERYONE)
        .catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(HasDuplicatesError);
      expect((refusal as HasDuplicatesError).duplicates.map((d) => d.id)).toEqual([copy.id]);
      await expect(h.port.findById(s.customerId, survivor.id, EVERYONE)).resolves.not.toBeNull();

      // Once the duplicate goes, so can the survivor.
      await h.port.delete(s.customerId, copy.id, EVERYONE);
      await h.port.delete(s.customerId, survivor.id, EVERYONE);
    });

    it('keeps functional areas in order, the first as the primary', async () => {
      const s = scope();
      const repo = randomUUID();
      const areas = [
        { repositoryId: repo, functionalAreaId: 'payments' },
        { repositoryId: repo, functionalAreaId: 'auth' },
        { repositoryId: randomUUID(), functionalAreaId: 'billing' },
      ];
      const item = await h.port.create(input(s, 'request', { functionalAreas: areas }), null);
      expect(item.functionalAreas).toEqual(areas);
      const reordered = [areas[2], areas[0]];
      const updated = await h.port.update(
        s.customerId,
        item.id,
        input(s, 'request', { functionalAreas: reordered }),
        item.updatedAt,
      );
      expect(updated.functionalAreas).toEqual(reordered);
      await expect(h.port.findById(s.customerId, item.id, EVERYONE)).resolves.toMatchObject({
        functionalAreas: reordered,
      });
    });

    it('returns an Epic’s projects by id, whatever order they were given in', async () => {
      const s = scope();
      const projects = [randomUUID(), randomUUID(), randomUUID()];
      const epic = await h.port.create(input(s, 'epic', { projectIds: projects }), null);
      expect(epic.projectIds).toEqual(projects.toSorted(byId));
    });

    it('crosses no customers', async () => {
      const s = scope();
      const other = scope();
      const item = await h.port.create(input(s, 'request'), null);
      await expect(h.port.findById(other.customerId, item.id, EVERYONE)).resolves.toBeNull();
      await expect(
        h.port.update(other.customerId, item.id, input(other, 'request'), item.updatedAt),
      ).rejects.toBeInstanceOf(WorkItemNotFoundError);
      await expect(
        h.port.setStatus(
          other.customerId,
          item.id,
          { status: 'done', cancelReason: null, duplicateOfId: null },
          item.updatedAt,
        ),
      ).rejects.toBeInstanceOf(WorkItemNotFoundError);
      await expect(h.port.delete(other.customerId, item.id, EVERYONE)).rejects.toBeInstanceOf(
        WorkItemNotFoundError,
      );
      expect((await h.port.list({ customerId: other.customerId }, EVERYONE)).rows).toEqual([]);
      await expect(h.port.findById(s.customerId, item.id, EVERYONE)).resolves.toEqual(item);
    });

    it('says whose a work item is, by id alone, and nothing for one that does not exist', async () => {
      const s = scope();
      const item = await h.port.create(input(s, 'bug'), null);
      await expect(h.port.ownerOf(item.id)).resolves.toEqual({
        projectIds: item.projectIds,
        customerId: s.customerId,
        kind: 'bug',
        number: item.number,
      });
      await expect(h.port.ownerOf(randomUUID())).resolves.toBeNull();
    });

    it('refuses an update or a status change from an old version, changing nothing', async () => {
      const s = scope();
      const item = await h.port.create(input(s, 'bug'), null);
      const first = await h.port.setStatus(
        s.customerId,
        item.id,
        { status: 'in_progress', cancelReason: null, duplicateOfId: null },
        item.updatedAt,
      );

      const stale = await h.port
        .update(s.customerId, item.id, input(s, 'bug', { title: 'Lost' }), item.updatedAt)
        .catch((e: unknown) => e);
      expect(stale).toBeInstanceOf(StaleWorkItemError);
      expect((stale as StaleWorkItemError).current).toEqual(first);

      await expect(
        h.port.setStatus(
          s.customerId,
          item.id,
          { status: 'done', cancelReason: null, duplicateOfId: null },
          item.updatedAt,
        ),
      ).rejects.toBeInstanceOf(StaleWorkItemError);
      await expect(h.port.findById(s.customerId, item.id, EVERYONE)).resolves.toEqual(first);
    });

    it('lets only one of two writers from the same version through', async () => {
      const s = scope();
      const item = await h.port.create(input(s, 'request'), null);
      const results = await Promise.allSettled([
        h.port.update(s.customerId, item.id, input(s, 'request', { title: 'One' }), item.updatedAt),
        h.port.update(s.customerId, item.id, input(s, 'request', { title: 'Two' }), item.updatedAt),
      ]);
      const won = results.filter((r) => r.status === 'fulfilled');
      const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(won).toHaveLength(1);
      expect(lost.map((r) => r.reason as unknown)).toEqual([expect.any(StaleWorkItemError)]);
    });

    it('sets a status with its cancel reason', async () => {
      const s = scope();
      const survivor = await h.port.create(input(s, 'bug'), null);
      const item = await h.port.create(input(s, 'bug'), null);
      const canceled = await h.port.setStatus(
        s.customerId,
        item.id,
        { status: 'canceled', cancelReason: 'duplicate', duplicateOfId: survivor.id },
        item.updatedAt,
      );
      expect(canceled).toMatchObject({
        status: 'canceled',
        cancelReason: 'duplicate',
        duplicateOfId: survivor.id,
        title: item.title,
        expected: 'It logs in',
      });
      const reopened = await h.port.setStatus(
        s.customerId,
        item.id,
        { status: 'todo', cancelReason: null, duplicateOfId: null },
        canceled.updatedAt,
      );
      expect(reopened).toMatchObject({ status: 'todo', cancelReason: null, duplicateOfId: null });
    });

    it("lists one customer's work items by section, most recently updated first", async () => {
      const s = scope();
      const other = scope();
      const a = await h.port.create(input(s, 'request'), null);
      const b = await h.port.create(input(s, 'bug', { severity: 'critical' }), null);
      const c = await h.port.create(input(s, 'initiative'), null);
      const r2 = await h.port.create(input(s, 'request'), null);
      await h.port.create(input(other, 'bug'), null);
      await tick();
      await h.port.update(
        s.customerId,
        a.id,
        input(s, 'request', { title: 'Touched', projectIds: a.projectIds }),
        a.updatedAt,
      );

      const page = await h.port.list({ customerId: s.customerId }, EVERYONE);
      expect(page.total).toBe(4);
      expect(page.customerTotal).toBe(4);
      // Initiatives, then Requests (newest first), then Bugs.
      expect(page.rows.map((row) => row.id)).toEqual([c.id, a.id, r2.id, b.id]);
      expect(page.rows[1]).toMatchObject({
        kind: 'request',
        number: 1,
        title: 'Touched',
        status: 'todo',
        projectIds: a.projectIds,
        context: false,
        rollup: null,
        changeRequestIds: [],
        severity: null,
      });
      expect(page.rows[3]).toMatchObject({ kind: 'bug', severity: 'critical' });
      expect(page.counts.kind).toEqual({ request: 2, bug: 1, initiative: 1 });
      expect(page.counts.status).toEqual({ todo: 4 });

      const initiatives = await h.port.list(
        { customerId: s.customerId, kinds: ['initiative'] },
        EVERYONE,
      );
      expect(initiatives.rows.map((row) => row.id)).toEqual([c.id]);
      expect(initiatives.total).toBe(1);
      expect(initiatives.customerTotal).toBe(4);

      const capped = await h.port.list({ customerId: s.customerId, limit: 2 }, EVERYONE);
      expect(capped.rows.map((row) => row.id)).toEqual([c.id, a.id]);
      expect(capped.total).toBe(4);
    });

    it('puts each Initiative before its Epics, then Epics with no Initiative, with roll-ups', async () => {
      const s = scope();
      const repo = randomUUID();
      const [p1, p2] = [randomUUID(), randomUUID()];
      const lone = await h.port.create(input(s, 'epic'), null);
      const old = await h.port.create(input(s, 'initiative', { title: 'Older' }), null);
      const initiative = await h.port.create(input(s, 'initiative'), null);
      const e1 = await h.port.create(
        input(s, 'epic', {
          initiativeId: initiative.id,
          projectIds: [p1],
          functionalAreas: [{ repositoryId: repo, functionalAreaId: 'auth' }],
          status: 'done',
        }),
        null,
      );
      await tick();
      const e2 = await h.port.create(
        input(s, 'epic', {
          initiativeId: initiative.id,
          projectIds: [p1, p2],
          functionalAreas: [
            { repositoryId: repo, functionalAreaId: 'billing' },
            { repositoryId: repo, functionalAreaId: 'auth' },
          ],
          status: 'in_progress',
        }),
        null,
      );

      const page = await h.port.list({ customerId: s.customerId }, EVERYONE);
      expect(page.rows.map((row) => row.id)).toEqual([
        initiative.id,
        e2.id,
        e1.id,
        old.id,
        lone.id,
      ]);
      const head = page.rows[0];
      expect(head?.context).toBe(false);
      expect(head?.rollup).toEqual({
        epicCount: 2,
        statusCounts: { todo: 0, in_progress: 1, done: 1, canceled: 0 },
        // In the order its Epics first name them, newest Epic first.
        functionalAreas: [
          { repositoryId: repo, functionalAreaId: 'billing' },
          { repositoryId: repo, functionalAreaId: 'auth' },
        ],
        projectIds: [p1, p2].toSorted(byId),
        changeRequestCount: 0,
      });
      expect(page.rows.find((row) => row.id === old.id)?.rollup).toMatchObject({ epicCount: 0 });
      expect(page.rows.find((row) => row.id === e1.id)).toMatchObject({
        initiativeId: initiative.id,
        rollup: null,
      });
    });

    it('matches an Initiative through its Epics, and shows it as context for a matching Epic', async () => {
      const s = scope();
      const repo = randomUUID();
      const project = randomUUID();
      const initiative = await h.port.create(
        input(s, 'initiative', { status: 'in_progress' }),
        null,
      );
      const epic = await h.port.create(
        input(s, 'epic', {
          initiativeId: initiative.id,
          projectIds: [project],
          functionalAreas: [{ repositoryId: repo, functionalAreaId: 'auth' }],
        }),
        null,
      );
      const other = await h.port.create(input(s, 'epic', { initiativeId: initiative.id }), null);

      // The area filter: the Initiative matches through its Epics' roll-up.
      const byArea = await h.port.list(
        {
          customerId: s.customerId,
          functionalAreas: [`${repo}:auth`],
        },
        EVERYONE,
      );
      expect(byArea.rows.map((row) => [row.id, row.context])).toEqual([
        [initiative.id, false],
        [epic.id, false],
      ]);
      expect(byArea.total).toBe(2);

      const byProject = await h.port.list(
        { customerId: s.customerId, projectIds: [project] },
        EVERYONE,
      );
      expect(byProject.rows.map((row) => row.id)).toEqual([initiative.id, epic.id]);

      // `kind=epic`: the Epics, each under its Initiative as a context row.
      const epics = await h.port.list({ customerId: s.customerId, kinds: ['epic'] }, EVERYONE);
      expect(epics.rows.map((row) => [row.id, row.context])).toEqual([
        [initiative.id, true],
        [other.id, false],
        [epic.id, false],
      ]);
      expect(epics.total).toBe(2);

      // A status only the Epics have: the Initiative is context.
      const todo = await h.port.list({ customerId: s.customerId, statuses: ['todo'] }, EVERYONE);
      expect(todo.rows[0]).toMatchObject({ id: initiative.id, context: true });
    });

    it('filters by status, project and text, by number or by the words of a title', async () => {
      const s = scope();
      const project = randomUUID();
      const login = await h.port.create(
        input(s, 'bug', { title: 'Login fails on Safari', projectIds: [project] }),
        null,
      );
      const logout = await h.port.create(input(s, 'bug', { title: 'Logout is slow' }), null);
      const done = await h.port.create(
        input(s, 'request', { title: 'Safari support', status: 'done' }),
        null,
      );
      const ids = async (query: Record<string, unknown>): Promise<string[]> =>
        (await h.port.list({ customerId: s.customerId, ...query }, EVERYONE)).rows.map(
          (row) => row.id,
        );

      expect(await ids({ statuses: ['todo', 'in_progress'] })).toEqual([logout.id, login.id]);
      expect(await ids({ statuses: ['done'] })).toEqual([done.id]);
      expect(await ids({ projectIds: [project] })).toEqual([login.id]);
      expect(await ids({ q: 'safari' })).toEqual([done.id, login.id]);
      expect(await ids({ q: 'login SAFARI' })).toEqual([login.id]);
      expect(await ids({ q: `B-${String(logout.number)}` })).toEqual([logout.id]);
      expect(await ids({ q: `#${String(done.number)}` })).toEqual([done.id]);
      expect(await ids({ q: String(login.number) })).toEqual([login.id]);
      expect(await ids({ q: 'nothing like it' })).toEqual([]);
      expect(await ids({ kinds: ['bug'], q: 'safari' })).toEqual([login.id]);
    });

    it('counts each filter value over every work item of the customer', async () => {
      const s = scope();
      const other = scope();
      const repo = randomUUID();
      const project = randomUUID();
      await h.port.create(
        input(s, 'bug', {
          projectIds: [project],
          functionalAreas: [{ repositoryId: repo, functionalAreaId: 'auth' }],
        }),
        null,
      );
      await h.port.create(
        input(s, 'request', {
          status: 'done',
          functionalAreas: [{ repositoryId: repo, functionalAreaId: 'auth' }],
        }),
        null,
      );
      await h.port.create(input(other, 'bug', { projectIds: [project] }), null);

      const page = await h.port.list({ customerId: s.customerId, kinds: ['bug'] }, EVERYONE);
      expect(page.counts).toEqual({
        kind: { bug: 1, request: 1 },
        status: { todo: 1, done: 1 },
        functionalArea: { [`${repo}:auth`]: 2 },
        project: expect.objectContaining({ [project]: 1 }),
        createdBy: { people: 2 },
      });
    });

    // Stage 4, 11: a work item records whether a person or a system created it, and which.
    it('records who created it, and the list reads and filters by it', async () => {
      const s = scope();
      const systemId = randomUUID();
      const byPerson = await h.port.create(input(s, 'bug'), person('auth0|alice'));
      const bySystem = await h.port.create(input(s, 'request'), {
        kind: 'system',
        systemId,
        name: 'Postmortems',
        customerId: s.customerId,
      });
      const byNobody = await h.port.create(input(s, 'tech_debt'), null);

      expect(byPerson.createdBy).toEqual({ kind: 'person', sub: 'auth0|alice' });
      expect(bySystem.createdBy).toEqual({ kind: 'system', systemId });
      expect(byNobody.createdBy).toEqual({ kind: 'person', sub: null });
      await expect(h.port.findById(s.customerId, bySystem.id, EVERYONE)).resolves.toEqual(bySystem);
      // An update keeps it.
      const changed = await h.port.update(
        s.customerId,
        bySystem.id,
        input(s, 'request', { title: 'Renamed' }),
        bySystem.updatedAt,
      );
      expect(changed.createdBy).toEqual({ kind: 'system', systemId });

      const all = await h.port.list({ customerId: s.customerId }, EVERYONE);
      expect(all.counts.createdBy).toEqual({ people: 2, [systemId]: 1 });
      const rows = new Map(all.rows.map((row) => [row.id, row.createdBy]));
      expect(rows.get(bySystem.id)).toEqual({ kind: 'system', systemId });
      expect(rows.get(byPerson.id)).toEqual({ kind: 'person', sub: 'auth0|alice' });

      const people = await h.port.list(
        { customerId: s.customerId, createdBy: ['people'] },
        EVERYONE,
      );
      expect(new Set(people.rows.map((row) => row.id))).toEqual(
        new Set([byPerson.id, byNobody.id]),
      );
      const system = await h.port.list(
        { customerId: s.customerId, createdBy: [systemId] },
        EVERYONE,
      );
      expect(system.rows.map((row) => row.id)).toEqual([bySystem.id]);
    });

    // ── the guarded completion (_plans/work-tracking-agent-interface.md, 3.3) ──

    // A Request with a completed CR covering both its lines: In Progress from the link, and the
    // facts `mark_done`'s policy would decide on, with the statuses the test set.
    async function closable(s: Scope): Promise<{
      item: WorkItem;
      cr: { id: string; repositoryId: string };
      statuses: Map<string, CrStatus>;
      expected: CompletionFacts;
    }> {
      const created = await h.port.create(input(s, 'request'), person('ops@example.com'));
      const cr = await h.changeRequest('completed');
      await h.port.link(
        created.id,
        {
          changeRequestId: cr.id,
          repositoryId: cr.repositoryId,
          covers: doneWhenLines(created),
          after: [],
          source: MANUAL_SOURCE,
        },
        EVERYONE,
      );
      const item = await h.port.findById(s.customerId, created.id, EVERYONE);
      if (item === null) throw new Error('missing item');
      const statuses = new Map<string, CrStatus>([[cr.id, 'completed']]);
      return { item, cr, statuses, expected: await factsNow(s, item.id, statuses) };
    }

    async function factsNow(
      s: Scope,
      id: string,
      statuses: ReadonlyMap<string, CrStatus>,
    ): Promise<CompletionFacts> {
      const item = await h.port.findById(s.customerId, id, EVERYONE);
      if (item === null) throw new Error('missing item');
      return completionFactsOf(item, await h.port.linksOf([id], EVERYONE), statuses);
    }

    it('completes a work item still as its facts were read, once', async () => {
      const s = scope();
      const { item, expected } = await closable(s);
      expect(item.status).toBe('in_progress');

      const result = await h.port.completeIfStill(s.customerId, item.id, expected, EVERYONE);
      if (!result.completed) throw new Error(`refused: ${result.moved.join(', ')}`);
      expect(result.item).toMatchObject({
        status: 'done',
        cancelReason: null,
        duplicateOfId: null,
      });
      expect(result.item.updatedAt.getTime()).toBeGreaterThan(item.updatedAt.getTime());
      await expect(h.port.findById(s.customerId, item.id, EVERYONE)).resolves.toEqual(result.item);

      // The same facts again: it is Done now, and nothing is written.
      const again = await h.port.completeIfStill(s.customerId, item.id, expected, EVERYONE);
      expect(again).toMatchObject({ completed: false, moved: ['version', 'status'] });
      await expect(h.port.findById(s.customerId, item.id, EVERYONE)).resolves.toEqual(result.item);
    });

    it('refuses after a link was added, which leaves an In Progress version as it was', async () => {
      const s = scope();
      const { item, statuses, expected } = await closable(s);
      const second = await h.changeRequest('implementation');
      await h.port.link(
        item.id,
        {
          changeRequestId: second.id,
          repositoryId: second.repositoryId,
          covers: [],
          after: [],
          source: MANUAL_SOURCE,
        },
        EVERYONE,
      );
      statuses.set(second.id, 'implementation');
      // Why the version check alone does not catch it.
      const linked = await h.port.findById(s.customerId, item.id, EVERYONE);
      expect(linked?.updatedAt).toEqual(item.updatedAt);

      const result = await h.port.completeIfStill(s.customerId, item.id, expected, EVERYONE);
      expect(result).toEqual({
        completed: false,
        moved: ['links'],
        current: await factsNow(s, item.id, statuses),
      });
      await expect(h.port.findById(s.customerId, item.id, EVERYONE)).resolves.toEqual(linked);
    });

    it('refuses after a "Done when" line was edited', async () => {
      const s = scope();
      const { item, statuses, expected } = await closable(s);
      const edited = await h.port.update(
        s.customerId,
        item.id,
        input(s, 'request', {
          acceptanceCriteria: 'It works\nIt is fast\nIt says so',
          status: 'in_progress',
          projectIds: item.projectIds,
        }),
        item.updatedAt,
      );

      const result = await h.port.completeIfStill(s.customerId, item.id, expected, EVERYONE);
      expect(result).toEqual({
        completed: false,
        moved: ['version', 'done_when'],
        current: await factsNow(s, item.id, statuses),
      });
      await expect(h.port.findById(s.customerId, item.id, EVERYONE)).resolves.toEqual(edited);
    });

    it("refuses after a linked change request's status moved", async () => {
      const s = scope();
      const { item, cr, statuses, expected } = await closable(s);
      await h.setChangeRequestStatus(cr.id, 'implementation');
      statuses.set(cr.id, 'implementation');

      const result = await h.port.completeIfStill(s.customerId, item.id, expected, EVERYONE);
      expect(result).toEqual({
        completed: false,
        moved: ['change_requests'],
        current: await factsNow(s, item.id, statuses),
      });
      await expect(h.port.findById(s.customerId, item.id, EVERYONE)).resolves.toEqual(item);
    });

    it('finds no work item of another customer to complete', async () => {
      const s = scope();
      const { item, expected } = await closable(s);
      await expect(
        h.port.completeIfStill(scope().customerId, item.id, expected, EVERYONE),
      ).rejects.toBeInstanceOf(WorkItemNotFoundError);
      await expect(h.port.findById(s.customerId, item.id, EVERYONE)).resolves.toEqual(item);
    });
  });
}
