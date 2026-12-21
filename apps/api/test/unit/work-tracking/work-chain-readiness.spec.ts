// Readiness reads the chain (_plans/initiatives-and-epics/detailed-design-stage4.md, 7a,
// "Readiness reads the chain"), pure, over `ChainFacts` built by hand: each row of the plan's
// table, a first-wave change request inheriting its work item's predecessors and a later one
// not, a cancelled change request of the earlier work item left out while a failed one ends,
// and `since`.

import type { CrStatus, WorkItemKind, WorkItemStatus } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import type { ChangeRequestSummary } from '../../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import {
  MANUAL_SOURCE,
  type StoredLink,
} from '../../../src/work-tracking/core/work-items/links.js';
import type {
  StoredChangeRequestOrder,
  StoredWorkItemOrder,
} from '../../../src/work-tracking/core/work-items/order.js';
import {
  type ChainFacts,
  inFirstWave,
  predecessorsOf,
  readinessOf,
  workItemsWaitedOn,
} from '../../../src/work-tracking/core/work-items/readiness.js';
import type { WorkItemListSource } from '../../../src/work-tracking/core/work-items/types.js';

const T0 = new Date('2026-09-01T00:00:00.000Z');
const at = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000);
const iso = (minutes: number): string => at(minutes).toISOString();

// Ids are uuids on the wire; any unique string does here.
function summary(
  id: string,
  number: number,
  status: CrStatus,
  extra: Partial<ChangeRequestSummary> = {},
): ChangeRequestSummary {
  return {
    projection: { generation: 0, seq: 1, updatedAt: new Date(0).toISOString() },
    unreadable: null,
    id,
    number,
    displayNumber: `CR-${String(number)}`,
    repositoryId: 'repo',
    repositoryName: 'rogo-mvp',
    title: `CR ${String(number)}`,
    status,
    state: null,
    stage: null,
    waitingForYou: false,
    prUrl: null,
    completedAt: status === 'completed' ? iso(number) : null,
    updatedAt: iso(number),
    startedBy: null,
    ...extra,
  };
}

function link(changeRequestId: string, workItemId: string, position = 1): StoredLink {
  return {
    workItemId,
    changeRequestId,
    repositoryId: 'repo',
    position,
    covers: [],
    after: [],
    source: MANUAL_SOURCE,
    planVersion: null,
    createdAt: T0,
  };
}

function crOrder(changeRequestId: string, afterId: string, note: string | null = null) {
  const row: StoredChangeRequestOrder = {
    changeRequestId,
    afterId,
    note,
    source: 'manual',
    createdBy: null,
    createdAt: T0,
    updatedAt: T0,
  };
  return row;
}

function itemOrder(workItemId: string, afterWorkItemId: string, note: string | null = null) {
  const row: StoredWorkItemOrder = {
    workItemId,
    afterWorkItemId,
    note,
    createdBy: null,
    createdAt: T0,
    updatedAt: T0,
  };
  return row;
}

function item(
  id: string,
  kind: WorkItemKind,
  number: number,
  status: WorkItemStatus,
  changeRequestIds: string[] = [],
  updatedAt: Date = at(100),
): WorkItemListSource {
  return {
    id,
    kind,
    number,
    title: `Work item ${String(number)}`,
    status,
    cancelReason: status === 'canceled' ? 'wont_do' : null,
    duplicateOfId: null,
    initiativeId: null,
    projectIds: [],
    functionalAreas: [],
    severity: null,
    changeRequestIds,
    createdBy: { kind: 'person', sub: null },
    createdAt: T0,
    updatedAt,
  };
}

function grouped<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) out.set(keyOf(row), [...(out.get(keyOf(row)) ?? []), row]);
  return out;
}

function facts(parts: {
  links?: StoredLink[];
  crAfter?: StoredChangeRequestOrder[];
  itemAfter?: StoredWorkItemOrder[];
  items?: WorkItemListSource[];
  summaries?: ChangeRequestSummary[];
}): ChainFacts {
  return {
    links: new Map((parts.links ?? []).map((l) => [l.changeRequestId, l])),
    comesAfter: grouped(parts.crAfter ?? [], (r) => r.changeRequestId),
    workItemAfter: grouped(parts.itemAfter ?? [], (r) => r.workItemId),
    predecessorItems: new Map((parts.items ?? []).map((i) => [i.id, i])),
    summaries: new Map((parts.summaries ?? []).map((s) => [s.id, s])),
  };
}

const LINKED_AT = at(-60);

describe('readinessOf — a change request it comes after', () => {
  it('completed: done, ready since it completed', () => {
    const f = facts({
      links: [link('x', 'W')],
      crAfter: [crOrder('x', 'p')],
      summaries: [summary('p', 9, 'completed', { completedAt: iso(30) })],
    });
    expect(readinessOf('x', LINKED_AT, f)).toEqual({ kind: 'ready', since: iso(30) });
  });

  it.each(['failed', 'cancelled'] as const)('%s: ended, naming it and when', (status) => {
    const f = facts({
      links: [link('x', 'W')],
      crAfter: [crOrder('x', 'p')],
      summaries: [summary('p', 9, status, { updatedAt: iso(45) })],
    });
    expect(readinessOf('x', LINKED_AT, f)).toEqual({
      kind: 'ended',
      by: [{ kind: 'change_request', id: 'p', displayNumber: 'CR-9', status, endedAt: iso(45) }],
    });
  });

  it.each([
    'draft',
    'design',
    'implementation',
    'blocked',
    'paused',
  ] as const)('%s: open, it waits on it', (status) => {
    const f = facts({
      links: [link('x', 'W')],
      crAfter: [crOrder('x', 'p')],
      summaries: [summary('p', 9, status)],
    });
    expect(readinessOf('x', LINKED_AT, f)).toEqual({
      kind: 'waits',
      on: [{ kind: 'change_request', id: 'p', displayNumber: 'CR-9', status }],
    });
  });

  it('ended outranks waits, and waits names every open one', () => {
    const f = facts({
      links: [link('x', 'W')],
      crAfter: [crOrder('x', 'p'), crOrder('x', 'q'), crOrder('x', 'r')],
      summaries: [summary('p', 1, 'design'), summary('q', 2, 'draft'), summary('r', 3, 'failed')],
    });
    expect(readinessOf('x', LINKED_AT, f)).toMatchObject({
      kind: 'ended',
      by: [{ id: 'r' }],
    });
    const open = facts({
      links: [link('x', 'W')],
      crAfter: [crOrder('x', 'p'), crOrder('x', 'q'), crOrder('x', 's')],
      summaries: [
        summary('p', 1, 'design'),
        summary('q', 2, 'draft'),
        summary('s', 4, 'completed'),
      ],
    });
    expect(readinessOf('x', LINKED_AT, open)).toEqual({
      kind: 'waits',
      on: [
        { kind: 'change_request', id: 'p', displayNumber: 'CR-1', status: 'design' },
        { kind: 'change_request', id: 'q', displayNumber: 'CR-2', status: 'draft' },
      ],
    });
  });

  it('counts one that no longer exists for nothing', () => {
    const f = facts({ links: [link('x', 'W')], crAfter: [crOrder('x', 'gone')] });
    expect(readinessOf('x', LINKED_AT, f)).toEqual({
      kind: 'ready',
      since: LINKED_AT.toISOString(),
    });
  });

  it('reads the order of a change request with no work item too', () => {
    const f = facts({ crAfter: [crOrder('x', 'p')], summaries: [summary('p', 9, 'design')] });
    expect(inFirstWave('x', f)).toBe(true);
    expect(readinessOf('x', LINKED_AT, f)).toMatchObject({ kind: 'waits', on: [{ id: 'p' }] });
  });
});

// A draft whose work item comes after B-7, which has no change request.
function afterBug7(status: WorkItemStatus): ChainFacts {
  return facts({
    links: [link('x', 'W')],
    itemAfter: [itemOrder('W', 'B7')],
    items: [item('B7', 'bug', 7, status, [], at(20))],
  });
}

describe('readinessOf — a work item its work item comes after, with no change request', () => {
  it('Done: done, ready since it last changed', () => {
    expect(readinessOf('x', LINKED_AT, afterBug7('done'))).toEqual({
      kind: 'ready',
      since: iso(20),
    });
  });

  it('Canceled: ended, naming it', () => {
    expect(readinessOf('x', LINKED_AT, afterBug7('canceled'))).toEqual({
      kind: 'ended',
      by: [
        {
          kind: 'work_item',
          id: 'B7',
          displayNumber: 'B-7',
          status: 'canceled',
          endedAt: iso(20),
        },
      ],
    });
  });

  it.each(['todo', 'in_progress'] as const)('%s: it waits on the work item', (status) => {
    expect(readinessOf('x', LINKED_AT, afterBug7(status))).toEqual({
      kind: 'waits',
      on: [{ kind: 'work_item', id: 'B7', displayNumber: 'B-7', status }],
    });
  });

  it('names the open work item it waits on for the Dispatcher; done, canceled or through CRs, none', () => {
    expect(workItemsWaitedOn(readinessOf('x', LINKED_AT, afterBug7('todo')))).toEqual(['B7']);
    expect(workItemsWaitedOn(readinessOf('x', LINKED_AT, afterBug7('done')))).toEqual([]);
    expect(workItemsWaitedOn(readinessOf('x', LINKED_AT, afterBug7('canceled')))).toEqual([]);
    const throughCrs = facts({
      links: [link('x', 'W')],
      itemAfter: [itemOrder('W', 'E3')],
      items: [item('E3', 'epic', 3, 'in_progress', ['v1'])],
      summaries: [summary('v1', 1, 'implementation')],
    });
    expect(workItemsWaitedOn(readinessOf('x', LINKED_AT, throughCrs))).toEqual([]);
  });

  it('a work item that no longer exists counts for nothing', () => {
    const f = facts({ links: [link('x', 'W')], itemAfter: [itemOrder('W', 'gone')] });
    expect(readinessOf('x', LINKED_AT, f)).toEqual({
      kind: 'ready',
      since: LINKED_AT.toISOString(),
    });
  });
});

describe('readinessOf — what a work item comes after, through its change requests', () => {
  it('a first-wave change request waits on every change request of the earlier work item', () => {
    const f = facts({
      links: [link('x', 'W')],
      itemAfter: [itemOrder('W', 'E3')],
      items: [item('E3', 'epic', 3, 'in_progress', ['v1', 'v2'])],
      summaries: [summary('v1', 1, 'completed'), summary('v2', 2, 'implementation')],
    });
    expect(readinessOf('x', LINKED_AT, f)).toEqual({
      kind: 'waits',
      on: [{ kind: 'change_request', id: 'v2', displayNumber: 'CR-2', status: 'implementation' }],
    });
  });

  it('a first-wave change request inherits them, and a later one of its work item does not', () => {
    const f = facts({
      links: [link('x1', 'W', 1), link('x2', 'W', 2)],
      crAfter: [crOrder('x2', 'x1')],
      itemAfter: [itemOrder('W', 'E3')],
      items: [item('E3', 'epic', 3, 'in_progress', ['v'])],
      summaries: [summary('v', 5, 'design'), summary('x1', 6, 'draft')],
    });
    expect(inFirstWave('x1', f)).toBe(true);
    expect(inFirstWave('x2', f)).toBe(false);
    expect(readinessOf('x1', LINKED_AT, f)).toEqual({
      kind: 'waits',
      on: [{ kind: 'change_request', id: 'v', displayNumber: 'CR-5', status: 'design' }],
    });
    // x2 waits on x1 only: x1 carries the work item's order for it.
    expect(readinessOf('x2', LINKED_AT, f)).toEqual({
      kind: 'waits',
      on: [{ kind: 'change_request', id: 'x1', displayNumber: 'CR-6', status: 'draft' }],
    });
  });

  it('one after a change request of another work item only is still in its first wave', () => {
    const f = facts({
      links: [link('x', 'W'), link('o', 'Other')],
      crAfter: [crOrder('x', 'o')],
      itemAfter: [itemOrder('W', 'E3')],
      items: [item('E3', 'epic', 3, 'in_progress', ['v'])],
      summaries: [summary('o', 1, 'completed'), summary('v', 2, 'design')],
    });
    expect(inFirstWave('x', f)).toBe(true);
    expect(readinessOf('x', LINKED_AT, f)).toMatchObject({ kind: 'waits', on: [{ id: 'v' }] });
  });

  it('leaves out a cancelled change request of the earlier work item', () => {
    const f = facts({
      links: [link('x', 'W')],
      itemAfter: [itemOrder('W', 'E3')],
      items: [item('E3', 'epic', 3, 'in_progress', ['v1', 'v2'])],
      summaries: [
        summary('v1', 1, 'cancelled', { updatedAt: iso(50) }),
        summary('v2', 2, 'completed', { completedAt: iso(40) }),
      ],
    });
    expect(readinessOf('x', LINKED_AT, f)).toEqual({ kind: 'ready', since: iso(40) });
  });

  it('is ended by a failed change request of the earlier work item, even with a replacement done', () => {
    const f = facts({
      links: [link('x', 'W')],
      itemAfter: [itemOrder('W', 'E3')],
      items: [item('E3', 'epic', 3, 'in_progress', ['v1', 'v2'])],
      summaries: [
        summary('v1', 1, 'failed', { updatedAt: iso(50) }),
        summary('v2', 2, 'completed', { completedAt: iso(60) }),
      ],
    });
    expect(readinessOf('x', LINKED_AT, f)).toEqual({
      kind: 'ended',
      by: [
        {
          kind: 'change_request',
          id: 'v1',
          displayNumber: 'CR-1',
          status: 'failed',
          endedAt: iso(50),
        },
      ],
    });
  });

  it('reads the work item itself when every change request of it was cancelled', () => {
    const f = facts({
      links: [link('x', 'W')],
      itemAfter: [itemOrder('W', 'RQ4')],
      items: [item('RQ4', 'request', 4, 'in_progress', ['v'])],
      summaries: [summary('v', 1, 'cancelled')],
    });
    expect(readinessOf('x', LINKED_AT, f)).toEqual({
      kind: 'waits',
      on: [{ kind: 'work_item', id: 'RQ4', displayNumber: 'RQ-4', status: 'in_progress' }],
    });
  });

  it('names a predecessor once when it comes after it both ways', () => {
    const f = facts({
      links: [link('x', 'W')],
      crAfter: [crOrder('x', 'v')],
      itemAfter: [itemOrder('W', 'E3')],
      items: [item('E3', 'epic', 3, 'in_progress', ['v'])],
      summaries: [summary('v', 1, 'design')],
    });
    expect(predecessorsOf('x', f)).toHaveLength(1);
    expect(readinessOf('x', LINKED_AT, f)).toMatchObject({ kind: 'waits', on: [{ id: 'v' }] });
  });
});

describe('readinessOf — since', () => {
  it('is the newest completion of what it comes after', () => {
    const f = facts({
      links: [link('x', 'W')],
      crAfter: [crOrder('x', 'p'), crOrder('x', 'q')],
      itemAfter: [itemOrder('W', 'B7')],
      items: [item('B7', 'bug', 7, 'done', [], at(25))],
      summaries: [
        summary('p', 1, 'completed', { completedAt: iso(10) }),
        summary('q', 2, 'completed', { completedAt: iso(35) }),
      ],
    });
    expect(readinessOf('x', LINKED_AT, f)).toEqual({ kind: 'ready', since: iso(35) });
  });

  it('falls back to when a completed one last changed when it names no completion', () => {
    const f = facts({
      links: [link('x', 'W')],
      crAfter: [crOrder('x', 'p')],
      summaries: [summary('p', 1, 'completed', { completedAt: null, updatedAt: iso(70) })],
    });
    expect(readinessOf('x', LINKED_AT, f)).toEqual({ kind: 'ready', since: iso(70) });
  });

  it('is when it was linked when it comes after nothing', () => {
    const f = facts({ links: [link('x', 'W')] });
    expect(readinessOf('x', LINKED_AT, f)).toEqual({
      kind: 'ready',
      since: LINKED_AT.toISOString(),
    });
  });
});
