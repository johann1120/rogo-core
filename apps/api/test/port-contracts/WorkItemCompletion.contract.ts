import { randomUUID } from 'node:crypto';
import { type WorkItemInput, type WorkItemKind, workItemInputSchema } from '@rogo/api-schemas';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { EVERYONE } from '../_helpers/tool-call.js';
import type { WorkItemPortsHarness } from './WorkItemPorts.harness.js';

interface Scope {
  clientId: string;
  customerId: string;
}

const KINDS: WorkItemKind[] = ['initiative', 'epic', 'request', 'bug', 'tech_debt'];
const OWN = new Map<WorkItemKind, Record<string, unknown>>([
  ['bug', { severity: 'high', expected: 'It logs in' }],
  ['tech_debt', { cost: 'Every deploy takes an hour' }],
]);

function input(
  scope: Scope,
  kind: WorkItemKind,
  overrides: Record<string, unknown> = {},
): WorkItemInput {
  return workItemInputSchema.parse({
    ...scope,
    kind,
    title: `A ${kind}`,
    description: `What the ${kind} is`,
    projectIds: [randomUUID()],
    ...OWN.get(kind),
    ...overrides,
  });
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5));
}

const byText = (a: string, b: string) => a.localeCompare(b);
const ids = (rows: { item: { id: string } }[]) => rows.map((row) => row.item.id);

export function describeWorkItemCompletionContract(
  name: string,
  factory: () => Promise<WorkItemPortsHarness>,
): void {
  describe(`IWorkItemStore completion — ${name}`, () => {
    let h: WorkItemPortsHarness;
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

    const DONE = { status: 'done', cancelReason: null, duplicateOfId: null } as const;
    const TODO = { status: 'todo', cancelReason: null, duplicateOfId: null } as const;
    const ALL = { kinds: KINDS };

    it('keeps when a work item was completed through edits, and clears it on reopen', async () => {
      const s = scope();
      const projectId = randomUUID();
      const item = await h.store.create(input(s, 'request', { projectIds: [projectId] }), null);
      const read = () => h.store.findCompleted(s.customerId, item.id, EVERYONE);
      expect(await read()).toEqual({ item, completedAt: null });
      await tick();
      const done = await h.store.setStatus(s.customerId, item.id, DONE, item.updatedAt);
      expect((await read())?.completedAt).toEqual(done.updatedAt);
      await tick();
      const edited = await h.store.update(
        s.customerId,
        item.id,
        input(s, 'request', { projectIds: [projectId], status: 'done', title: 'Later' }),
        done.updatedAt,
      );
      expect(await read()).toEqual({ item: edited, completedAt: done.updatedAt });
      await tick();
      const canceled = await h.store.setStatus(
        s.customerId,
        item.id,
        { status: 'canceled', cancelReason: 'wont_do', duplicateOfId: null },
        edited.updatedAt,
      );
      expect((await read())?.completedAt).toEqual(done.updatedAt);
      await tick();
      const reopened = await h.store.setStatus(s.customerId, item.id, TODO, canceled.updatedAt);
      expect(await read()).toEqual({ item: reopened, completedAt: null });
      await tick();
      const again = await h.store.setStatus(s.customerId, item.id, DONE, reopened.updatedAt);
      expect((await read())?.completedAt).toEqual(again.updatedAt);
      expect(await h.store.findCompleted(randomUUID(), item.id, EVERYONE)).toBeNull();
    });

    it('lists open work with what was completed since, and pages older completed work', async () => {
      const s = scope();
      const other = scope();
      const projectId = randomUUID();
      const elsewhere = randomUUID();
      const make = (kind: WorkItemKind, projectIds: string[], at: Scope = s) =>
        h.store.create(input(at, kind, { projectIds }), null);
      const open = await make('request', [projectId]);
      const completed: { id: string; at: Date }[] = [];
      for (const kind of ['request', 'bug', 'tech_debt'] as const) {
        const item = await make(kind, [projectId]);
        await tick();
        const done = await h.store.setStatus(s.customerId, item.id, DONE, item.updatedAt);
        completed.push({ id: item.id, at: done.updatedAt });
      }
      const [first, second, third] = completed;
      if (!first || !second || !third) throw new Error('missing fixture');
      const away = await make('request', [elsewhere]);
      await make('request', [projectId], other);
      const window = { ...ALL, projectIds: [projectId] };
      const current = await h.store.listCurrent(
        s.customerId,
        {
          ...window,
          completedSince: second.at,
        },
        EVERYONE,
      );
      expect(ids(current).toSorted(byText)).toEqual(
        [open.id, second.id, third.id].toSorted(byText),
      );
      expect(current.find((row) => row.item.id === second.id)?.completedAt).toEqual(second.at);
      expect(current.find((row) => row.item.id === open.id)?.completedAt).toBeNull();
      const everything = await h.store.listCurrent(
        s.customerId,
        {
          ...ALL,
          projectIds: [projectId, elsewhere],
          completedSince: first.at,
        },
        EVERYONE,
      );
      expect(ids(everything)).toContain(away.id);
      expect(everything).toHaveLength(5);
      const bugs = await h.store.listCurrent(
        s.customerId,
        {
          kinds: ['bug'],
          projectIds: [projectId],
          completedSince: first.at,
        },
        EVERYONE,
      );
      expect(ids(bugs)).toEqual([second.id]);
      const later = { completedAt: new Date(third.at.getTime() + 1000), id: third.id };
      const page = await h.store.listCompletedBefore(
        s.customerId,
        {
          ...window,
          before: later,
          limit: 2,
        },
        EVERYONE,
      );
      expect(ids(page)).toEqual([third.id, second.id]);
      const next = await h.store.listCompletedBefore(
        s.customerId,
        {
          ...window,
          before: { completedAt: second.at, id: second.id },
          limit: 2,
        },
        EVERYONE,
      );
      expect(ids(next)).toEqual([first.id]);
      expect(next[0]?.completedAt).toEqual(first.at);
      const none = await h.store.listCompletedBefore(
        s.customerId,
        {
          ...window,
          before: { completedAt: first.at, id: '00000000-0000-0000-0000-000000000000' },
          limit: 2,
        },
        EVERYONE,
      );
      expect(none).toEqual([]);
      expect(
        await h.store.listCompletedBefore(
          s.customerId,
          {
            ...ALL,
            projectIds: [randomUUID()],
            before: later,
            limit: 5,
          },
          EVERYONE,
        ),
      ).toEqual([]);
    });
  });
}
