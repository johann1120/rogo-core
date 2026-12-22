// `mark_done`'s guarded completion (_plans/work-tracking-agent-interface.md, 3.3; Risks,
// "Auto-close race"), over the fakes and deterministically: the facts are read as the agent
// interface reads them (`factsOf`), then a link is added, a "Done when" line edited or a CR
// restarted, then the completion runs — and none of them completes the work item. With nothing
// moved it completes once, on the record and signalled; facts that are no work item ready to
// close are refused before the store is asked.

import { randomUUID } from 'node:crypto';

import type { CrStatus, WorkItemInput } from '@rogo/api-schemas';
import { workItemInputSchema } from '@rogo/api-schemas';
import type { AuditEventInput } from '@rogo/audit-events';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  registerChangeRequestGateway,
  resetChangeRequestGateway,
} from '../../../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import {
  registerWorkSignal,
  resetWorkSignal,
} from '../../../../src/dispatch/core/ports/WorkSignal.port.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../../src/platform/core/ports/AuditEmitter.port.js';
import type { ActionAuditContext } from '../../../../src/shared/core/domain/action-audit.js';
import { person } from '../../../../src/shared/core/domain/actor.js';
import { FakeChangeRequestGateway } from '../../../../src/shared/core/ports/__fakes__/FakeChangeRequestGateway.js';
import { FakeWorkSignal } from '../../../../src/shared/core/ports/__fakes__/FakeWorkSignal.js';
import { factsOf } from '../../../../src/work-tracking/core/agent-interface/facts.js';
import { completeIfStillReady } from '../../../../src/work-tracking/core/work-items/complete-guarded.js';
import {
  type CompletionFacts,
  completionExpectationOf,
} from '../../../../src/work-tracking/core/work-items/completion.js';
import { doneWhenLines } from '../../../../src/work-tracking/core/work-items/done-when.js';
import { WorkItemNotFoundError } from '../../../../src/work-tracking/core/work-items/errors.js';
import { MANUAL_SOURCE } from '../../../../src/work-tracking/core/work-items/links.js';
import { FakeWorkItemStore } from '../../../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import {
  registerWorkItemStore,
  resetWorkItemStore,
} from '../../../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import type { WorkItem } from '../../../../src/work-tracking/core/work-items/types.js';
import { EVERYONE } from '../../../_helpers/tool-call.js';

const CLIENT = randomUUID();
const CUSTOMER = randomUUID();
const REPO = randomUUID();

const ALONE: ActionAuditContext = {
  tool: 'mark_done',
  decision: 'alone',
  reason: 'Every change request completed and every line is covered.',
  requestedBy: 'system:release-bot',
  approvedBy: null,
  requestId: null,
  executionId: null,
};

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

describe("mark_done's guarded completion", () => {
  let store: FakeWorkItemStore;
  let gateway: FakeChangeRequestGateway;
  let signal: FakeWorkSignal;
  let audit: AuditEventInput[];

  beforeEach(() => {
    store = new FakeWorkItemStore();
    gateway = new FakeChangeRequestGateway();
    signal = new FakeWorkSignal();
    audit = [];
    registerWorkItemStore(store);
    registerChangeRequestGateway(gateway);
    registerWorkSignal(signal);
    registerAuditEmitter({ emit: (event) => audit.push(event) });
  });

  afterEach(() => {
    resetWorkItemStore();
    resetChangeRequestGateway();
    resetWorkSignal();
    resetAuditEmitter();
  });

  function cr(status: CrStatus): string {
    return gateway.seed({
      repositoryId: REPO,
      status,
      completedAt: status === 'completed' ? new Date().toISOString() : null,
      startedBy: status === 'draft' ? null : 'ops@example.com',
    }).id;
  }

  async function link(item: WorkItem, changeRequestId: string, covers = doneWhenLines(item)) {
    await store.link(
      item.id,
      {
        changeRequestId,
        repositoryId: REPO,
        covers,
        after: [],
        source: MANUAL_SOURCE,
      },
      EVERYONE,
    );
  }

  async function current(id: string): Promise<WorkItem> {
    const item = await store.findById(CUSTOMER, id, EVERYONE);
    if (item === null) throw new Error('missing item');
    return item;
  }

  // A Request whose one CR completed and covers both lines: what `mark_done` closes alone, with
  // the facts it decides on, read as the interface reads them.
  async function closable(): Promise<{ item: WorkItem; crId: string; expected: CompletionFacts }> {
    const created = await store.create(input(), person('ops@example.com'));
    const crId = cr('completed');
    await link(created, crId);
    const facts = await factsOf(CUSTOMER, created.id, EVERYONE);
    expect(facts).toMatchObject({ readyToClose: true, uncovered: [] });
    return { item: await current(created.id), crId, expected: completionExpectationOf(facts) };
  }

  it('completes once when nothing moved, on the record and signalled', async () => {
    const { item, expected } = await closable();

    const result = await completeIfStillReady(CUSTOMER, item.id, expected, EVERYONE, ALONE);
    if (!result.completed) throw new Error(`refused: ${result.reason}`);
    expect(result.item.status).toBe('done');
    expect((await current(item.id)).status).toBe('done');
    expect(signal.of('work_item', item.id)).toHaveLength(1);
    expect(audit).toEqual([
      expect.objectContaining({
        type: 'agent.action_taken',
        payload: expect.objectContaining({
          tool: 'mark_done',
          subject: { kind: 'work_item', id: item.id },
          agent: expect.objectContaining({
            decision: 'alone',
            requestedBy: 'system:release-bot',
            approvedBy: null,
            outcome: 'done',
          }),
        }),
      }),
    ]);

    // The same facts again: Done is no longer what they say.
    const again = await completeIfStillReady(CUSTOMER, item.id, expected, EVERYONE, ALONE);
    expect(again).toMatchObject({
      completed: false,
      reason: 'moved',
      moved: ['version', 'status'],
    });
    expect(audit).toHaveLength(1);
  });

  it('a person without the audit context writes no line', async () => {
    const { item, expected } = await closable();
    await expect(
      completeIfStillReady(CUSTOMER, item.id, expected, EVERYONE),
    ).resolves.toMatchObject({
      completed: true,
    });
    expect(audit).toEqual([]);
  });

  it('facts read, then a link added: it does not complete', async () => {
    const { item, expected } = await closable();
    await link(item, cr('draft'), []);
    // The link left the In Progress version as it was: the version check alone would let it by.
    expect((await current(item.id)).updatedAt).toEqual(item.updatedAt);

    const result = await completeIfStillReady(CUSTOMER, item.id, expected, EVERYONE, ALONE);
    expect(result).toMatchObject({ completed: false, reason: 'moved', moved: ['links'] });
    expect((await current(item.id)).status).toBe('in_progress');
    expect(signal.signals).toEqual([]);
    expect(audit).toEqual([]);
  });

  it('facts read, then a "Done when" line edited: it does not complete', async () => {
    const { item, expected } = await closable();
    await store.update(
      CUSTOMER,
      item.id,
      input({
        acceptanceCriteria: 'It reopens\nIt says who reopened it\nIt keeps the history',
        status: 'in_progress',
        projectIds: item.projectIds,
      }),
      item.updatedAt,
    );

    const result = await completeIfStillReady(CUSTOMER, item.id, expected, EVERYONE, ALONE);
    expect(result).toMatchObject({
      completed: false,
      reason: 'moved',
      moved: ['version', 'done_when'],
    });
    expect((await current(item.id)).status).toBe('in_progress');
    expect(audit).toEqual([]);
  });

  it('facts read, then the change request restarted: it does not complete', async () => {
    const { item, crId, expected } = await closable();
    gateway.setStatus(crId, 'implementation');

    const result = await completeIfStillReady(CUSTOMER, item.id, expected, EVERYONE, ALONE);
    expect(result).toMatchObject({ completed: false, reason: 'moved', moved: ['change_requests'] });
    expect((await current(item.id)).status).toBe('in_progress');
    expect(audit).toEqual([]);
  });

  it('returns the facts as they are now, which are the facts the interface reads again', async () => {
    const { item, crId, expected } = await closable();
    gateway.setStatus(crId, 'implementation');

    const result = await completeIfStillReady(CUSTOMER, item.id, expected, EVERYONE);
    if (result.completed || result.reason !== 'moved') throw new Error('expected a move');
    expect(result.current).toEqual(
      completionExpectationOf(await factsOf(CUSTOMER, item.id, EVERYONE)),
    );
  });

  it('of two completions from the same facts, exactly one completes', async () => {
    const { item, expected } = await closable();
    const results = await Promise.all([
      completeIfStillReady(CUSTOMER, item.id, expected, EVERYONE, ALONE),
      completeIfStillReady(CUSTOMER, item.id, expected, EVERYONE, ALONE),
    ]);
    expect(results.filter((r) => r.completed)).toHaveLength(1);
    expect(audit).toHaveLength(1);
    expect(signal.of('work_item', item.id)).toHaveLength(1);
  });

  it('refuses facts that are no work item ready to close, before asking the store', async () => {
    const created = await store.create(input(), person('ops@example.com'));
    const crId = cr('implementation');
    await link(created, crId);
    const expected = completionExpectationOf(await factsOf(CUSTOMER, created.id, EVERYONE));
    // Whatever the store would say: it is not asked.
    gateway.setStatus(crId, 'completed');

    await expect(
      completeIfStillReady(CUSTOMER, created.id, expected, EVERYONE, ALONE),
    ).resolves.toEqual({
      completed: false,
      reason: 'not_ready',
    });
    expect((await current(created.id)).status).toBe('in_progress');
    expect(audit).toEqual([]);
  });

  it('finds no work item by an unknown id', async () => {
    const { expected } = await closable();
    await expect(
      completeIfStillReady(CUSTOMER, randomUUID(), expected, EVERYONE),
    ).rejects.toBeInstanceOf(WorkItemNotFoundError);
  });
});
