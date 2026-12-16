// The work signal watch (_plans/work-tracking-agent-interface.md, 4.2, 4.3, 4.8): from a work
// item's facts, the signals they carry, each under its cause key — `ready_to_close` keyed by the
// work item, the closing change request's terminal transition, the link set and the work item's
// open episode (when it last reopened), so an edit of a ready item signals nothing; `plan_moved` by the Dispatcher's `plan_moved:<crId>:<version>`, started change
// requests only; `stale` by the work item and the start of its quiet spell. Dedupe is the
// outbox's: the same facts give the same keys, so a set of written keys stands in for it here.

import type { CrStatus } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import type {
  ChangeRequestFacts,
  WorkItemFacts,
} from '../../../../src/work-tracking/core/agent-interface/facts.js';
import {
  type WatchedWorkItem,
  type WorkSignalDraft,
  watchWorkItem,
} from '../../../../src/work-tracking/core/agent-interface/watch.js';

const ITEM = '00000000-0000-4000-8000-0000000000aa';
const CUSTOMER = '00000000-0000-4000-8000-0000000000bb';
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2026-10-01T00:00:00.000Z');
const at = (ms: number): string => new Date(ms).toISOString();
const NOW = new Date(T0 + DAY);
const SETTINGS = { staleDays: 7 };

function cr(
  n: number,
  status: CrStatus,
  over: Partial<ChangeRequestFacts> = {},
): ChangeRequestFacts {
  const updatedAt = over.updatedAt ?? at(T0);
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    displayNumber: `CR-${String(n)}`,
    title: `Change ${String(n)}`,
    repositoryId: 'repo',
    repositoryName: 'repo',
    status,
    state: null,
    dispatcherPause: null,
    started: status !== 'draft',
    updatedAt,
    completedAt: status === 'completed' ? updatedAt : null,
    prUrl: null,
    position: n,
    wave: null,
    covers: [],
    after: [],
    readiness: { kind: 'ready', since: at(T0) },
    predecessors: [],
    planVersion: null,
    planMoved: [],
    ...over,
  };
}

const CLOSED: ReadonlySet<CrStatus> = new Set<CrStatus>(['completed', 'failed', 'cancelled']);

// A Request with these change requests; ready to close and its last movement as the facts derive
// them (all closed, one completed; the newest `updatedAt`).
function facts(crs: ChangeRequestFacts[], over: Partial<WorkItemFacts> = {}): WorkItemFacts {
  const status = over.status ?? 'in_progress';
  const open = status === 'todo' || status === 'in_progress';
  const movements = crs.map((c) => Date.parse(c.updatedAt));
  return {
    id: ITEM,
    customerId: CUSTOMER,
    kind: 'request',
    number: 7,
    displayNumber: 'RQ-7',
    title: 'Reopen a closed change request',
    status,
    cancelReason: null,
    updatedAt: at(T0 - DAY),
    reopenedAt: null,
    changeRequests: crs,
    danglingChangeRequestIds: [],
    doneWhen: [{ id: 'DW1', text: 'It reopens' }],
    uncovered: [],
    readyToClose:
      open &&
      crs.length > 0 &&
      crs.every((c) => CLOSED.has(c.status)) &&
      crs.some((c) => c.status === 'completed'),
    planVersion: null,
    lastMovement: movements.length === 0 ? null : at(Math.max(...movements)),
    ...over,
  };
}

// Linked ten days before T0, before any change request here ended, unless named.
function watched(f: WorkItemFacts, over: Partial<WatchedWorkItem> = {}): WatchedWorkItem {
  return {
    facts: f,
    linkedAt: new Map(f.changeRequests.map((c) => [c.id, at(T0 - 10 * DAY)])),
    lastReadyToCloseAt: null,
    ...over,
  };
}

const ofType = (drafts: WorkSignalDraft[], type: WorkSignalDraft['type']) =>
  drafts.filter((d) => d.type === type);

// The outbox in miniature: a draft is written once per cause key.
function outbox() {
  const keys = new Set<string>();
  return {
    written: [] as WorkSignalDraft[],
    write(drafts: WorkSignalDraft[]): WorkSignalDraft[] {
      const fresh = drafts.filter((d) => !keys.has(d.causeKey));
      for (const d of fresh) keys.add(d.causeKey);
      this.written.push(...fresh);
      return fresh;
    },
  };
}

describe('watch — ready_to_close', () => {
  it('the last change request completing: one signal naming it, keyed by its terminal transition', () => {
    const a = cr(1, 'completed', { updatedAt: at(T0 - 2 * DAY) });
    const b = cr(2, 'completed', { updatedAt: at(T0) });
    const [signal] = ofType(
      watchWorkItem(watched(facts([a, b])), NOW, SETTINGS),
      'work.signal.ready_to_close',
    );
    expect(signal).toMatchObject({
      type: 'work.signal.ready_to_close',
      workItemId: ITEM,
      customerId: CUSTOMER,
      changeRequestId: b.id,
      data: {
        customerId: CUSTOMER,
        workItemId: ITEM,
        workItemNumber: 'RQ-7',
        state: 'in_progress',
        changeRequestId: b.id,
        suggestedTool: 'mark_done',
        changeRequestCount: 2,
        uncoveredCount: 0,
      },
    });
    const [kind, item, closing, status, endedAt, linkSet, episode, ...rest] =
      signal?.causeKey.split(':') ?? [];
    // Never reopened: episode 0.
    expect([kind, item, closing, status, endedAt, episode, rest]).toEqual([
      'ready_to_close',
      ITEM,
      b.id,
      'completed',
      String(T0),
      '0',
      [],
    ]);
    expect(linkSet).toHaveLength(16);
    expect(signal?.data.causeKey).toBe(signal?.causeKey);
    // Short enough for an event id (`work-signal:<key>`, 255 at most).
    expect(`work-signal:${signal?.causeKey ?? ''}`.length).toBeLessThan(255);
  });

  it('nothing while a change request is open, none completed, or the work item is closed', () => {
    expect(
      watchWorkItem(watched(facts([cr(1, 'completed'), cr(2, 'implementation')])), NOW, SETTINGS),
    ).toEqual([]);
    expect(
      watchWorkItem(watched(facts([cr(1, 'failed'), cr(2, 'cancelled')])), NOW, SETTINGS),
    ).toEqual([]);
    expect(
      watchWorkItem(watched(facts([cr(1, 'completed')], { status: 'done' })), NOW, SETTINGS),
    ).toEqual([]);
    expect(
      watchWorkItem(watched(facts([cr(1, 'completed')], { status: 'canceled' })), NOW, SETTINGS),
    ).toEqual([]);
  });

  it('dedupe: the same facts, read by the consumer and the sweep, write one row', () => {
    const box = outbox();
    const f = facts([cr(1, 'completed')]);
    box.write(watchWorkItem(watched(f), NOW, SETTINGS));
    box.write(watchWorkItem(watched(f), new Date(NOW.getTime() + 60_000), SETTINGS));
    expect(box.written.map((d) => d.type)).toEqual(['work.signal.ready_to_close']);
  });

  it('linking an already-completed change request: a new cause, naming no change request', () => {
    const box = outbox();
    const failed = cr(1, 'failed', { updatedAt: at(T0 - 3 * DAY) });
    expect(box.write(watchWorkItem(watched(facts([failed])), NOW, SETTINGS))).toEqual([]);
    const done = cr(2, 'completed', { updatedAt: at(T0 - 2 * DAY) });
    const linked = facts([failed, done]);
    const [signal] = box.write(
      watchWorkItem(
        watched(linked, {
          linkedAt: new Map([
            [failed.id, at(T0 - 4 * DAY)],
            [done.id, at(T0)],
          ]),
        }),
        NOW,
        SETTINGS,
      ),
    );
    expect(signal).toMatchObject({ type: 'work.signal.ready_to_close', changeRequestId: null });
    expect(signal?.data).toMatchObject({ changeRequestId: null, changeRequestCount: 2 });
  });

  it('unlinking a change request: a new cause, naming no change request that ended before the last signal', () => {
    const box = outbox();
    const done = cr(1, 'completed', { updatedAt: at(T0 - 2 * DAY) });
    const failed = cr(2, 'failed', { updatedAt: at(T0 - 3 * DAY) });
    const [first] = box.write(watchWorkItem(watched(facts([done, failed])), NOW, SETTINGS));
    expect(first?.changeRequestId).toBe(done.id);
    // The failed one unlinked: the link set changed, the closing transition did not.
    const [second] = box.write(
      watchWorkItem(
        // The last signal was written just after it completed.
        watched(facts([done]), { lastReadyToCloseAt: at(T0 - 2 * DAY + 1) }),
        NOW,
        SETTINGS,
      ),
    );
    expect(second).toMatchObject({ type: 'work.signal.ready_to_close', changeRequestId: null });
    expect(second?.causeKey).not.toBe(first?.causeKey);
    // Read again: written already.
    expect(
      box.write(
        watchWorkItem(watched(facts([done]), { lastReadyToCloseAt: at(T0) }), NOW, SETTINGS),
      ),
    ).toEqual([]);
  });

  it('an edit of a work item that stays ready signals nothing', () => {
    const box = outbox();
    const done = cr(1, 'completed', { updatedAt: at(T0 - 2 * DAY) });
    const [first] = box.write(watchWorkItem(watched(facts([done])), NOW, SETTINGS));
    expect(first).toBeDefined();
    // Its title, its text (an approved `edit_work_item` writes the same), a move between To Do and
    // In Progress: the work item's version moves, nothing that made it ready does.
    const edits: Partial<WorkItemFacts>[] = [
      { title: 'Reopen a closed change request, and say so' },
      { doneWhen: [{ id: 'DW1', text: 'It reopens, and says who' }] },
      { status: 'todo', readyToClose: true },
    ];
    for (const [n, over] of edits.entries()) {
      const edited = facts([done], { ...over, updatedAt: at(T0 + (n + 1) * 1000) });
      expect(
        box.write(
          watchWorkItem(
            watched(edited, { lastReadyToCloseAt: at(T0 - 2 * DAY + 1) }),
            NOW,
            SETTINGS,
          ),
        ),
      ).toEqual([]);
    }
    expect(box.written).toHaveLength(1);
  });

  it('a reopen and a second close signal again', () => {
    const box = outbox();
    const done = cr(1, 'completed', { updatedAt: at(T0 - 2 * DAY) });
    const [first] = box.write(watchWorkItem(watched(facts([done])), NOW, SETTINGS));
    expect(first).toBeDefined();
    // Marked done: nothing.
    expect(
      box.write(
        watchWorkItem(watched(facts([done], { status: 'done', updatedAt: at(T0) })), NOW, SETTINGS),
      ),
    ).toEqual([]);
    // Reopened with the same change request and links: a new episode, one more signal, of no
    // change request.
    const reopened = facts([done], { updatedAt: at(T0 + 1000), reopenedAt: at(T0 + 1000) });
    const [again] = box.write(
      watchWorkItem(watched(reopened, { lastReadyToCloseAt: at(T0 - 2 * DAY + 1) }), NOW, SETTINGS),
    );
    expect(again).toMatchObject({ type: 'work.signal.ready_to_close', changeRequestId: null });
    expect(again?.causeKey.split(':').at(-1)).toBe(String(T0 + 1000));
    // Edited after the reopen: the same episode, nothing.
    expect(
      box.write(
        watchWorkItem(
          watched(
            facts([done], { title: 'Edited', updatedAt: at(T0 + 1500), reopenedAt: at(T0 + 1000) }),
            { lastReadyToCloseAt: at(T0 + 1001) },
          ),
          NOW,
          SETTINGS,
        ),
      ),
    ).toEqual([]);
    // A second change request linked, run and completed: a second close, naming it.
    const next = cr(2, 'completed', { updatedAt: at(T0 + 2000) });
    const [second] = box.write(
      watchWorkItem(
        watched(facts([done, next], { updatedAt: at(T0 + 1000), reopenedAt: at(T0 + 1000) }), {
          linkedAt: new Map([
            [done.id, at(T0 - 3 * DAY)],
            [next.id, at(T0 + 1500)],
          ]),
          lastReadyToCloseAt: at(T0 + 1000),
        }),
        NOW,
        SETTINGS,
      ),
    );
    expect(second).toMatchObject({ changeRequestId: next.id });
    expect(box.written).toHaveLength(3);
  });

  it('a change request restarted and completing again is a new terminal transition', () => {
    const box = outbox();
    const first = cr(1, 'completed', { updatedAt: at(T0 - 2 * DAY) });
    box.write(watchWorkItem(watched(facts([first])), NOW, SETTINGS));
    // Restarted: not ready, nothing.
    const running = cr(1, 'implementation', { updatedAt: at(T0 - DAY) });
    expect(box.write(watchWorkItem(watched(facts([running])), NOW, SETTINGS))).toEqual([]);
    // Completed again, same change request and links: one more, naming it.
    const again = cr(1, 'completed', { updatedAt: at(T0) });
    const [signal] = box.write(
      watchWorkItem(
        watched(facts([again]), { lastReadyToCloseAt: at(T0 - 2 * DAY + 1) }),
        NOW,
        SETTINGS,
      ),
    );
    expect(signal).toMatchObject({ changeRequestId: again.id });
    expect(box.written).toHaveLength(2);
  });

  it('a failed change request restarted and failing again is a new terminal transition', () => {
    const box = outbox();
    const done = cr(1, 'completed', { updatedAt: at(T0 - 3 * DAY) });
    const firstFail = cr(2, 'failed', { updatedAt: at(T0 - 2 * DAY) });
    box.write(watchWorkItem(watched(facts([done, firstFail])), NOW, SETTINGS));
    const secondFail = { ...firstFail, updatedAt: at(T0) };
    const [again] = box.write(watchWorkItem(watched(facts([done, secondFail])), NOW, SETTINGS));
    expect(again).toMatchObject({ changeRequestId: firstFail.id });
    expect(box.written).toHaveLength(2);
  });
});

// An Epic of the one change request, on its plan's version 2.
const epic = (c: ChangeRequestFacts) =>
  facts([c], { kind: 'epic', displayNumber: 'E-3', planVersion: 2 });

describe('watch — plan_moved', () => {
  it('two plan versions moving a started change request: one signal each, the Dispatcher’s keys', () => {
    const box = outbox();
    const running = cr(1, 'implementation', {
      planVersion: 1,
      planMoved: [{ version: 2, what: 'Split the API' }],
    });
    const [first] = box.write(watchWorkItem(watched(epic(running)), NOW, SETTINGS));
    expect(first).toMatchObject({
      type: 'work.signal.plan_moved',
      causeKey: `plan_moved:${running.id}:2`,
      changeRequestId: running.id,
      data: {
        workItemNumber: 'E-3',
        changeRequestId: running.id,
        changeRequestNumber: 'CR-1',
        planVersion: 2,
        suggestedTool: 'dispatch_check',
      },
    });
    // The same rework read again: nothing.
    expect(box.write(watchWorkItem(watched(epic(running)), NOW, SETTINGS))).toEqual([]);
    // A third version moves it again.
    const movedTwice = {
      ...running,
      planMoved: [
        { version: 2, what: 'Split the API' },
        { version: 3, what: 'Drop the cache' },
      ],
    };
    expect(
      box.write(watchWorkItem(watched(epic(movedTwice)), NOW, SETTINGS)).map((d) => d.causeKey),
    ).toEqual([`plan_moved:${running.id}:3`]);
  });

  it('nothing for a draft nobody started, or a change request that completed or was cancelled', () => {
    const moved = [{ version: 2, what: 'Reordered' }];
    for (const c of [
      cr(1, 'draft', { started: false, planMoved: moved }),
      cr(2, 'cancelled', { planMoved: moved }),
    ]) {
      const drafts = watchWorkItem(watched(facts([c, cr(9, 'implementation')])), NOW, SETTINGS);
      expect(ofType(drafts, 'work.signal.plan_moved')).toEqual([]);
    }
    const completed = cr(3, 'completed', { planMoved: moved });
    expect(
      ofType(
        watchWorkItem(watched(facts([completed, cr(8, 'design')])), NOW, SETTINGS),
        'work.signal.plan_moved',
      ),
    ).toEqual([]);
  });
});

describe('watch — stale', () => {
  it('In Progress and quiet for the window: one signal from the start of the quiet spell', () => {
    const quiet = cr(1, 'implementation', { updatedAt: at(T0) });
    const now = new Date(T0 + 8 * DAY);
    const [signal] = ofType(
      watchWorkItem(watched(facts([quiet])), now, SETTINGS),
      'work.signal.stale',
    );
    expect(signal).toMatchObject({
      causeKey: `stale:${ITEM}:${String(T0)}`,
      changeRequestId: null,
      data: {
        quietSince: at(T0),
        days: 8,
        changeRequestCount: 1,
        suggestedTool: 'explain_work_item',
        state: 'in_progress',
      },
    });
    // Not yet quiet long enough.
    expect(
      ofType(
        watchWorkItem(watched(facts([quiet])), new Date(T0 + 6 * DAY), SETTINGS),
        'work.signal.stale',
      ),
    ).toEqual([]);
  });

  it('a second quiet spell after movement signals again; the same spell does not', () => {
    const box = outbox();
    const first = cr(1, 'implementation', { updatedAt: at(T0) });
    box.write(watchWorkItem(watched(facts([first])), new Date(T0 + 8 * DAY), SETTINGS));
    box.write(watchWorkItem(watched(facts([first])), new Date(T0 + 9 * DAY), SETTINGS));
    expect(box.written).toHaveLength(1);
    // It moved on day 10, then went quiet again.
    const moved = { ...first, updatedAt: at(T0 + 10 * DAY) };
    expect(
      box.write(watchWorkItem(watched(facts([moved])), new Date(T0 + 12 * DAY), SETTINGS)),
    ).toEqual([]);
    const [second] = box.write(
      watchWorkItem(watched(facts([moved])), new Date(T0 + 17 * DAY), SETTINGS),
    );
    expect(second?.causeKey).toBe(`stale:${ITEM}:${String(T0 + 10 * DAY)}`);
    expect(box.written).toHaveLength(2);
  });

  it('with no change request, from the work item’s own last write', () => {
    const empty = facts([], { updatedAt: at(T0) });
    const [signal] = watchWorkItem(watched(empty), new Date(T0 + 7 * DAY), SETTINGS);
    expect(signal).toMatchObject({
      type: 'work.signal.stale',
      causeKey: `stale:${ITEM}:${String(T0)}`,
      data: { changeRequestCount: 0, days: 7 },
    });
  });

  it('not for To Do work, not while ready to close, and never with a window of 0', () => {
    const quiet = cr(1, 'implementation', { updatedAt: at(T0) });
    const later = new Date(T0 + 30 * DAY);
    expect(watchWorkItem(watched(facts([quiet], { status: 'todo' })), later, SETTINGS)).toEqual([]);
    expect(watchWorkItem(watched(facts([quiet])), later, { staleDays: 0 })).toEqual([]);
    const closable = watchWorkItem(
      watched(facts([cr(2, 'completed', { updatedAt: at(T0) })])),
      later,
      SETTINGS,
    );
    expect(closable.map((d) => d.type)).toEqual(['work.signal.ready_to_close']);
  });
});
