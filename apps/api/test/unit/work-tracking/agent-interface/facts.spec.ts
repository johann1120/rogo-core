// The work tracking agent interface's facts (_plans/work-tracking-agent-interface.md, 1.2, 2.3),
// over the fakes: the batched per-customer read in a fixed number of reads whatever the count,
// one work item's facts (its CRs in wave order with readiness, uncovered lines, ready to close,
// plan moved only for a started CR, last movement), and each act tool's fingerprint and its
// compare at approve.

import { randomUUID } from 'node:crypto';

import type { CrStatus, WorkItemInput } from '@rogo/api-schemas';
import { workItemInputSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type ChangeRequestGateway,
  registerChangeRequestGateway,
  resetChangeRequestGateway,
} from '../../../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import { registerActExecutors } from '../../../../src/change-requests/features/agent-interface/tools.js';
import {
  ApprovalStaleError,
  approvalExecutors,
  resetApprovalExecutors,
} from '../../../../src/platform/core/agent-approvals/executors.js';
import { FakeChangeRequestGateway } from '../../../../src/shared/core/ports/__fakes__/FakeChangeRequestGateway.js';
import {
  registerDispatcherPauses,
  resetDispatcherPauses,
} from '../../../../src/shared/core/ports/DispatcherPauses.port.js';
import {
  factsOf,
  fingerprintOf,
  readinessFingerprint,
  WORK_ACT_TOOL_NAMES,
  type WorkActToolName,
  type WorkItemFacts,
  workFactsOf,
} from '../../../../src/work-tracking/core/agent-interface/facts.js';
import { WorkItemNotFoundError } from '../../../../src/work-tracking/core/work-items/errors.js';
import { MANUAL_SOURCE } from '../../../../src/work-tracking/core/work-items/links.js';
import { FakeWorkItemStore } from '../../../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import {
  type IWorkItemStore,
  registerWorkItemStore,
  resetWorkItemStore,
} from '../../../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import {
  assertWorkFactsUnchanged,
  registerWorkActExecutors,
} from '../../../../src/work-tracking/features/agent-interface/act-tools.js';
import { EVERYONE } from '../../../_helpers/tool-call.js';

// A target of each tool's shape, aimed at `crId`.
function targetOf(tool: WorkActToolName, crId: string): unknown {
  switch (tool) {
    case 'set_status': {
      return { status: 'done' };
    }
    case 'order_after':
    case 'remove_order': {
      return { edge: { kind: 'change_request', changeRequestId: crId, afterId: randomUUID() } };
    }
    case 'start_anyway':
    case 'link_change_request':
    case 'unlink_change_request': {
      return { changeRequestId: crId };
    }
    default: {
      return null;
    }
  }
}

const CLIENT = randomUUID();
const CUSTOMER = randomUUID();
const OTHER = randomUUID();
const REPO = randomUUID();

const T0 = Date.parse('2026-10-01T00:00:00.000Z');
const iso = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();

function input(overrides: Record<string, unknown> = {}): WorkItemInput {
  return workItemInputSchema.parse({
    clientId: CLIENT,
    customerId: CUSTOMER,
    kind: 'request',
    title: 'Reopen a closed change request',
    description: 'Let an operator reopen one.',
    acceptanceCriteria: 'It reopens\nIt says who reopened it',
    projectIds: [randomUUID()],
    ...overrides,
  });
}

// Every read the facts make, by port and method.
function counting<T extends object>(target: T, port: string, calls: string[]): T {
  return new Proxy(target, {
    get(object, key, receiver) {
      const value: unknown = Reflect.get(object, key, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        calls.push(`${port}.${String(key)}`);
        return (value as (...a: unknown[]) => unknown).apply(object, args);
      };
    },
  });
}

describe('work tracking agent interface facts', () => {
  let store: FakeWorkItemStore;
  let gateway: FakeChangeRequestGateway;
  let calls: string[];

  beforeEach(() => {
    calls = [];
    store = new FakeWorkItemStore();
    gateway = new FakeChangeRequestGateway();
    registerWorkItemStore(counting<IWorkItemStore>(store, 'store', calls));
    registerChangeRequestGateway(counting<ChangeRequestGateway>(gateway, 'gateway', calls));
  });

  afterEach(() => {
    resetWorkItemStore();
    resetChangeRequestGateway();
    resetApprovalExecutors();
  });

  function cr(status: CrStatus, minutes: number, extra: Record<string, unknown> = {}) {
    return gateway.seed({
      repositoryId: REPO,
      status,
      updatedAt: iso(minutes),
      completedAt: status === 'completed' ? iso(minutes) : null,
      startedBy: status === 'draft' ? null : 'ops@example.com',
      ...extra,
    });
  }

  async function link(
    workItemId: string,
    changeRequestId: string,
    covers: { id: string; text: string }[] = [],
    after: string[] = [],
  ): Promise<void> {
    await store.link(
      workItemId,
      {
        changeRequestId,
        repositoryId: REPO,
        covers,
        after,
        source: MANUAL_SOURCE,
      },
      EVERYONE,
    );
  }

  async function closable(): Promise<{ facts: WorkItemFacts; crId: string; itemId: string }> {
    const item = await store.create(input({ acceptanceCriteria: 'It reopens' }), null);
    const done = cr('completed', 1);
    await link(item.id, done.id, [{ id: 'DW1', text: 'It reopens' }]);
    return { facts: await factsOf(CUSTOMER, item.id, EVERYONE), crId: done.id, itemId: item.id };
  }

  it('reads a Request whose one CR completed and covers every line as ready to close', async () => {
    const item = await store.create(input(), null);
    const done = cr('completed', 5);
    await link(item.id, done.id, [
      { id: 'DW1', text: 'It reopens' },
      { id: 'DW2', text: 'It says who reopened it' },
    ]);

    const facts = await factsOf(CUSTOMER, item.id, EVERYONE);
    expect(facts).toMatchObject({
      id: item.id,
      customerId: CUSTOMER,
      kind: 'request',
      displayNumber: 'RQ-1',
      title: 'Reopen a closed change request',
      status: 'in_progress',
      doneWhen: [
        { id: 'DW1', text: 'It reopens' },
        { id: 'DW2', text: 'It says who reopened it' },
      ],
      uncovered: [],
      readyToClose: true,
      planVersion: null,
      lastMovement: iso(5),
      danglingChangeRequestIds: [],
    });
    expect(facts.changeRequests).toEqual([
      expect.objectContaining({
        id: done.id,
        displayNumber: done.displayNumber,
        status: 'completed',
        started: true,
        position: 1,
        wave: null,
        readiness: { kind: 'ready', since: expect.any(String) as string },
        planMoved: [],
      }),
    ]);
  });

  it('names the lines no CR that may still deliver covers, and is not ready while one is open', async () => {
    const item = await store.create(input(), null);
    const failed = cr('failed', 1);
    await link(item.id, failed.id, [{ id: 'DW2', text: 'It says who reopened it' }]);
    const open = cr('implementation', 3);
    await link(item.id, open.id, [{ id: 'DW1', text: 'It reopens' }]);

    const facts = await factsOf(CUSTOMER, item.id, EVERYONE);
    expect(facts.uncovered).toEqual([{ id: 'DW2', text: 'It says who reopened it' }]);
    expect(facts.readyToClose).toBe(false);
    expect(facts.lastMovement).toBe(iso(3));
  });

  it('has no uncovered line and is not ready to close while it has no CR', async () => {
    const item = await store.create(input(), null);
    const facts = await factsOf(CUSTOMER, item.id, EVERYONE);
    expect(facts).toMatchObject({
      changeRequests: [],
      uncovered: [],
      readyToClose: false,
      lastMovement: null,
    });
    expect(facts.doneWhen).toHaveLength(2);
  });

  it("lists an Epic's CRs in wave order, each with its readiness from the chain", async () => {
    const epic = await store.create(input({ kind: 'epic', title: 'Reopening' }), null);
    const first = cr('completed', 1);
    const ended = cr('failed', 2);
    const next = cr('draft', 3);
    const blocked = cr('draft', 4);
    await link(epic.id, first.id);
    await link(epic.id, ended.id);
    await link(epic.id, blocked.id, [], [ended.id]);
    await link(epic.id, next.id, [], [first.id]);
    await store.recordPlan(
      epic.id,
      {
        waves: [
          { changeRequests: [first.id, ended.id], why: 'first' },
          { changeRequests: [next.id, blocked.id], why: 'then' },
        ],
      },
      MANUAL_SOURCE,
    );

    const facts = await factsOf(CUSTOMER, epic.id, EVERYONE);
    expect(facts.displayNumber).toBe('E-1');
    expect(facts.planVersion).toBe(1);
    expect(facts.changeRequests.map((c) => [c.id, c.wave, c.position])).toEqual([
      [first.id, 1, 1],
      [ended.id, 1, 2],
      [blocked.id, 2, 3],
      [next.id, 2, 4],
    ]);
    const byId = new Map(facts.changeRequests.map((c) => [c.id, c]));
    expect(byId.get(next.id)?.readiness).toEqual({ kind: 'ready', since: iso(1) });
    expect(byId.get(next.id)?.predecessors).toEqual([first.id]);
    expect(byId.get(blocked.id)?.readiness).toMatchObject({
      kind: 'ended',
      by: [{ kind: 'change_request', id: ended.id, status: 'failed' }],
    });
    expect(facts.readyToClose).toBe(false);
  });

  it("names a plan's move for a started CR only", async () => {
    const epic = await store.create(input({ kind: 'epic' }), null);
    const running = cr('implementation', 1);
    const draft = cr('draft', 2);
    await link(epic.id, running.id);
    await link(epic.id, draft.id);
    const both = [running.id, draft.id];
    await store.recordPlan(epic.id, { waves: [{ changeRequests: both, why: 'w' }] }, MANUAL_SOURCE);
    await store.recordPlanVersion(running.id, 1);
    await store.recordPlanVersion(draft.id, 1);
    await store.recordPlan(
      epic.id,
      {
        waves: [{ changeRequests: both, why: 'w' }],
        affected: [
          { changeRequestId: running.id, what: 'Reads the new column' },
          { changeRequestId: draft.id, what: 'Drops the old one' },
        ],
      },
      MANUAL_SOURCE,
    );

    const facts = await factsOf(CUSTOMER, epic.id, EVERYONE);
    const byId = new Map(facts.changeRequests.map((c) => [c.id, c]));
    expect(facts.planVersion).toBe(2);
    expect(byId.get(running.id)?.planMoved).toEqual([{ version: 2, what: 'Reads the new column' }]);
    expect(byId.get(draft.id)?.started).toBe(false);
    expect(byId.get(draft.id)?.planMoved).toEqual([]);
  });

  it('leaves a CR that no longer exists out, naming it dangling', async () => {
    const item = await store.create(input(), null);
    const gone = randomUUID();
    await link(item.id, gone);
    const facts = await factsOf(CUSTOMER, item.id, EVERYONE);
    expect(facts.changeRequests).toEqual([]);
    expect(facts.danglingChangeRequestIds).toEqual([gone]);
  });

  it("refuses a work item the customer does not have, and leaves out another customer's", async () => {
    const theirs = await store.create(input({ customerId: OTHER }), null);
    await expect(factsOf(CUSTOMER, theirs.id, EVERYONE)).rejects.toBeInstanceOf(
      WorkItemNotFoundError,
    );
    await expect(factsOf(CUSTOMER, randomUUID(), EVERYONE)).rejects.toBeInstanceOf(
      WorkItemNotFoundError,
    );
    const mine = await store.create(input(), null);
    const all = await workFactsOf(CUSTOMER, EVERYONE);
    expect(all.map((f) => f.id)).toEqual([mine.id]);
    await expect(workFactsOf(CUSTOMER, EVERYONE, [])).resolves.toEqual([]);
  });

  it("reads every work item of the customer, by number, with each one's facts", async () => {
    const a = await store.create(input({ title: 'A' }), null);
    const b = await store.create(input({ kind: 'bug', title: 'B', expected: 'It works' }), null);
    const done = cr('completed', 1);
    await link(b.id, done.id, [{ id: 'DW1', text: 'It works' }]);
    const all = await workFactsOf(CUSTOMER, EVERYONE);
    expect(all.map((f) => [f.displayNumber, f.readyToClose])).toEqual([
      ['RQ-1', false],
      ['B-2', true],
    ]);
    // Ready to close reads the CRs alone; a Bug's What should happen is its first line, and the
    // other two are not covered.
    expect(all[1]?.uncovered.map((line) => line.id)).toEqual(['DW2', 'DW3']);
    const one = await workFactsOf(CUSTOMER, EVERYONE, [a.id, a.id]);
    expect(one.map((f) => f.id)).toEqual([a.id]);
  });

  // _plans/dispatcher-keeps-work-moving.md 5.3: a change request the Dispatcher paused carries its
  // pause, what it waits for named by display number; one a person paused carries none.
  it('carries the Dispatcher’s pause of a change request, and none for a person’s', async () => {
    const item = await store.create(input({ title: 'A' }), null);
    const first = cr('design', 1);
    const paused = cr('paused', 2);
    await link(item.id, first.id, []);
    await link(item.id, paused.id, []);
    registerDispatcherPauses({
      liveOf: (ids) =>
        Promise.resolve(
          new Map(
            ids
              .filter((id) => id === paused.id)
              .map((id) => [
                id,
                { changeRequestId: id, waitsFor: [first.id], pausedAt: new Date() },
              ]),
          ),
        ),
    });
    try {
      const [facts] = await workFactsOf(CUSTOMER, EVERYONE, [item.id]);
      const byId = new Map(facts?.changeRequests.map((c) => [c.id, c]));
      expect(byId.get(paused.id)?.dispatcherPause).toEqual({ waitsFor: ['CR-1'] });
      expect(byId.get(first.id)?.dispatcherPause).toBeNull();
    } finally {
      resetDispatcherPauses();
    }
  });

  it('reads in a fixed number of reads whatever the count, with one read of the CR summaries', async () => {
    async function seedEpic(n: number): Promise<void> {
      const epic = await store.create(input({ kind: 'epic', title: `Epic ${String(n)}` }), null);
      const earlier = cr('completed', n);
      const later = cr('draft', n + 1);
      await link(epic.id, earlier.id);
      await link(epic.id, later.id, [], [earlier.id]);
      await store.recordPlan(
        epic.id,
        { waves: [{ changeRequests: [earlier.id, later.id], why: 'w' }] },
        MANUAL_SOURCE,
      );
      const request = await store.create(input({ title: `Request ${String(n)}` }), null);
      await link(request.id, cr('implementation', n).id);
      await store.putWorkItemOrder(CUSTOMER, {
        workItemId: request.id,
        afterWorkItemId: epic.id,
        note: null,
        by: null,
      });
    }

    await seedEpic(1);
    calls.length = 0;
    const few = await workFactsOf(CUSTOMER, EVERYONE);
    const fewCalls = [...calls];

    for (let n = 2; n <= 8; n++) await seedEpic(n * 10);
    calls.length = 0;
    const many = await workFactsOf(CUSTOMER, EVERYONE);

    expect(few).toHaveLength(2);
    expect(many).toHaveLength(16);
    expect(calls).toEqual(fewCalls);
    expect(calls.filter((call) => call === 'gateway.summaries')).toHaveLength(1);
    expect(calls.filter((call) => call.startsWith('gateway.'))).toEqual(['gateway.summaries']);
    expect(calls).not.toContain('store.findById');
    expect(calls.length).toBeLessThanOrEqual(9);
  });

  describe('fingerprints', () => {
    it('carries what the approval page reads, the link set and the target, for every tool', async () => {
      const { facts, crId } = await closable();
      for (const tool of WORK_ACT_TOOL_NAMES) {
        const target = targetOf(tool, crId);
        const fingerprint = fingerprintOf(tool, facts, target as never);
        expect(fingerprint).toMatchObject({
          tool,
          workItemId: facts.id,
          customerId: CUSTOMER,
          displayNumber: 'RQ-1',
          title: 'Reopen a closed change request',
          status: 'in_progress',
          updatedAt: facts.updatedAt,
          links: [{ changeRequestId: crId, status: 'completed' }],
          target,
        });
      }
    });

    it("mark_done's moves when a CR is linked, a CR restarts or a line changes", async () => {
      const { facts, itemId, crId } = await closable();
      const before = fingerprintOf('mark_done', facts, null);
      expect(before).toMatchObject({ readyToClose: true, doneWhen: ['It reopens'], uncovered: [] });

      // A link to an In Progress item does not move its `updatedAt`; the link set catches it.
      await link(itemId, cr('draft', 2).id);
      const linked = fingerprintOf('mark_done', await factsOf(CUSTOMER, itemId, EVERYONE), null);
      expect(linked.updatedAt).toBe(before.updatedAt);
      expect(linked).not.toEqual(before);

      gateway.setStatus(crId, 'implementation');
      const restarted = fingerprintOf('mark_done', await factsOf(CUSTOMER, itemId, EVERYONE), null);
      expect(restarted.links).not.toEqual(linked.links);

      const item = await store.findById(CUSTOMER, itemId, EVERYONE);
      if (item === null) throw new Error('no work item');
      await store.update(
        CUSTOMER,
        itemId,
        input({ acceptanceCriteria: 'It reopens on Tuesdays', projectIds: item.projectIds }),
        item.updatedAt,
      );
      const edited = fingerprintOf('mark_done', await factsOf(CUSTOMER, itemId, EVERYONE), null);
      expect(edited).toMatchObject({ doneWhen: ['It reopens on Tuesdays'] });
      expect(edited.updatedAt).not.toBe(restarted.updatedAt);
    });

    it('records readiness by kind and whom it names, never its times', () => {
      expect(
        readinessFingerprint({
          kind: 'ended',
          by: [
            {
              kind: 'change_request',
              id: 'b',
              displayNumber: 'CR-2',
              status: 'failed',
              endedAt: iso(1),
            },
            {
              kind: 'work_item',
              id: 'a',
              displayNumber: 'RQ-1',
              status: 'canceled',
              endedAt: iso(2),
            },
          ],
        }),
      ).toEqual({ kind: 'ended', refs: ['change_request:b:failed', 'work_item:a:canceled'] });
      expect(readinessFingerprint({ kind: 'ready', since: iso(3) })).toEqual({
        kind: 'ready',
        refs: [],
      });
    });

    it("start_anyway's carries the draft's readiness, and an order tool's the plan version", async () => {
      const epic = await store.create(input({ kind: 'epic' }), null);
      const ended = cr('failed', 1);
      const draft = cr('draft', 2);
      await link(epic.id, ended.id);
      await link(epic.id, draft.id, [], [ended.id]);
      const facts = await factsOf(CUSTOMER, epic.id, EVERYONE);
      expect(fingerprintOf('start_anyway', facts, { changeRequestId: draft.id })).toMatchObject({
        readiness: { kind: 'ended', refs: [`change_request:${ended.id}:failed`] },
      });
      const edge = {
        kind: 'change_request' as const,
        changeRequestId: draft.id,
        afterId: ended.id,
      };
      expect(fingerprintOf('remove_order', facts, { edge })).toMatchObject({
        readiness: { kind: 'ended' },
        planVersion: null,
      });
      const workEdge = { kind: 'work_item' as const, workItemId: epic.id, afterWorkItemId: 'x' };
      expect(fingerprintOf('order_after', facts, { edge: workEdge })).toMatchObject({
        readiness: null,
      });
    });

    it('compares at approve: unchanged passes with the facts now, a move is STALE', async () => {
      const { facts, itemId } = await closable();
      const request = {
        subject: { kind: 'work_item' as const, id: itemId },
        facts: fingerprintOf('mark_done', facts, null),
      };
      await expect(
        assertWorkFactsUnchanged(request, 'mark_done', null, EVERYONE),
      ).resolves.toMatchObject({
        id: itemId,
        readyToClose: true,
      });

      await link(itemId, cr('draft', 9).id);
      await expect(
        assertWorkFactsUnchanged(request, 'mark_done', null, EVERYONE),
      ).rejects.toBeInstanceOf(ApprovalStaleError);
      await expect(
        assertWorkFactsUnchanged(
          { subject: { kind: 'change_request', id: itemId }, facts: request.facts },
          'mark_done',
          null,
          EVERYONE,
        ),
      ).rejects.toThrow(/work item/);
    });
  });

  it("registers beside the change request interface's executors, sharing no tool name", () => {
    registerActExecutors();
    const crTools = approvalExecutors().tools();
    expect(crTools.length).toBeGreaterThan(0);
    const work: readonly string[] = WORK_ACT_TOOL_NAMES;
    expect(crTools.filter((tool) => work.includes(tool))).toEqual([]);
    expect(() => {
      registerWorkActExecutors();
      registerWorkActExecutors();
    }).not.toThrow();
    // The default table holds every act tool; one entry on its own, on an empty registry.
    expect(approvalExecutors().tools()).toEqual(expect.arrayContaining([...WORK_ACT_TOOL_NAMES]));
    resetApprovalExecutors();
    const executor = {
      describe: () => 'Mark it Done',
      run: () => Promise.resolve(null),
      effectOf: () => Promise.resolve({ status: 'not_done' as const }),
    };
    registerWorkActExecutors([{ tool: 'mark_done', executor }]);
    registerWorkActExecutors([{ tool: 'mark_done', executor }]);
    expect(approvalExecutors().get('mark_done')).toBe(executor);
    expect(() => {
      registerWorkActExecutors([{ tool: 'mark_done', executor: { ...executor } }]);
    }).toThrow(/already registered/);
  });
});
