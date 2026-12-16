// A work item's next action as the work tracking tools give it (`WorkNextAction`,
// _plans/next-actions.md 7.4, 8.1): the work item's own offers (`workItemPolicy`) and, for one of
// its change requests, the tool that fits its facts. Read by `features/agent-interface/read-tools.ts`
// and nothing else builds one.

import type { WorkItemStatus, WorkNextAction } from '@rogo/api-schemas';
import { countOf, listOf } from '@rogo/api-schemas/primitives';

import { dispatcherPauseWords } from '../../../shared/core/ports/DispatcherPauses.port.js';
import type { ChangeRequestFacts, WorkItemFacts } from '../agent-interface/facts.js';
import { workItemPolicy } from './work-item.js';

export const STATUS_WORDS: Record<WorkItemStatus, string> = {
  todo: 'To Do',
  in_progress: 'In Progress',
  done: 'Done',
  canceled: 'Canceled',
};

function next(
  tool: string | null,
  server: WorkNextAction['server'],
  says: string,
  options: { changeRequestId?: string; also?: string[] } = {},
): WorkNextAction {
  return {
    tool,
    server: tool === null ? null : server,
    changeRequestId: options.changeRequestId ?? null,
    also: options.also ?? [],
    link: null,
    says,
  };
}

export const nothing = (says: string): WorkNextAction => next(null, null, says);
export const cr = (
  tool: string,
  changeRequestId: string,
  says: string,
  also: string[] = [],
): WorkNextAction => next(tool, 'rogo-cr', says, { changeRequestId, also });
export const work = (tool: string, says: string, also: string[] = []): WorkNextAction =>
  next(tool, 'rogo-work', says, { also });

// "CR-51 failed".
const endedAs = (c: ChangeRequestFacts): string => `${c.displayNumber} ${c.status}`;

export const isDraft = (c: ChangeRequestFacts): boolean => c.status === 'draft' && !c.started;

// What a draft needs next: its readiness says whether it waits, can start, or cannot.
function draftNext(c: ChangeRequestFacts, item: WorkItemFacts): WorkNextAction {
  const { readiness } = c;
  if (readiness.kind === 'ended') {
    const ended = readiness.by.find((p) => p.kind === 'change_request');
    if (ended === undefined) {
      return next(
        'start_anyway',
        'rogo-work',
        `${c.displayNumber} cannot start: a work item it comes after was canceled with no change request. start_anyway starts it anyway once a person approves; or a person cancels it.`,
        { changeRequestId: c.id },
      );
    }
    return next(
      'start_anyway',
      'rogo-work',
      `${c.displayNumber} cannot start: ${ended.displayNumber}, which it comes after, ${ended.status}. explain_cr on ${ended.displayNumber} (rogo-cr) says why; then start_anyway starts ${c.displayNumber} anyway once a person approves, recover_cr recovers ${ended.displayNumber}, or a person cancels it.`,
      { changeRequestId: c.id, also: ['explain_cr', 'recover_cr'] },
    );
  }
  if (readiness.kind === 'waits') {
    const empty = readiness.on.filter((p) => p.kind === 'work_item');
    if (empty.length === 0) {
      return nothing(
        `${c.displayNumber} waits for ${listOf(readiness.on.map((p) => p.displayNumber))} to complete; nothing to do, it starts when its turn comes.`,
      );
    }
    return work(
      'work_chain',
      `${c.displayNumber} waits on ${listOf(empty.map((p) => p.displayNumber))}, which has no change request: nothing starts it until one is linked there or the order is removed. work_chain on ${item.displayNumber} shows the order.`,
    );
  }
  return cr(
    'dispatch_report',
    c.id,
    `${c.displayNumber}'s turn has come: the Dispatcher starts it. dispatch_report says why it has not yet; start_ready_draft starts it where the customer's Dispatcher does not act.`,
    ['start_ready_draft'],
  );
}

// What a started change request needs next: a failed one explained, a closed one nothing, a plan
// that moved it checked, one that waits for a person, is stuck or paused explained.
function startedNext(c: ChangeRequestFacts, item: WorkItemFacts): WorkNextAction {
  if (c.status === 'failed') {
    return cr(
      'explain_cr',
      c.id,
      `${c.displayNumber} failed: explain_cr says why; recover_cr restarts or cancels it.`,
      ['recover_cr'],
    );
  }
  if (c.status === 'completed' || c.status === 'cancelled') {
    return nothing(`${c.displayNumber} is ${c.status}; nothing to do.`);
  }
  const moved = c.planMoved.at(-1);
  if (moved !== undefined) {
    return cr(
      'dispatch_check',
      c.id,
      `${item.displayNumber}'s plan changed ${c.displayNumber} after it started (version ${String(moved.version)}): dispatch_check says whether it is out of date.`,
      ['explain_cr', 'dispatch_report'],
    );
  }
  if (c.state === 'yours') {
    return cr(
      'explain_cr',
      c.id,
      `${c.displayNumber} waits for a person: explain_cr says on what.`,
      ['whats_waiting'],
    );
  }
  if (c.state === 'stuck') {
    return cr('explain_cr', c.id, `${c.displayNumber} is stuck: explain_cr says why.`, [
      'recover_cr',
      'retry_step',
    ]);
  }
  if (c.state === 'paused') {
    if (c.dispatcherPause !== null) {
      const { reason, clears } = dispatcherPauseWords(c.dispatcherPause.waitsFor);
      return cr(
        'explain_cr',
        c.id,
        `${c.displayNumber} is paused by the Dispatcher: ${reason}; ${clears}.`,
        [],
      );
    }
    return cr('explain_cr', c.id, `${c.displayNumber} is paused by a person.`, ['resume_cr']);
  }
  return nothing(`${c.displayNumber} is moving; nothing to do.`);
}

// What one change request of a work item needs next, from its facts.
export function crNext(c: ChangeRequestFacts, item: WorkItemFacts): WorkNextAction {
  return isDraft(c) ? draftNext(c, item) : startedNext(c, item);
}

// What the work item needs next: a closed one nothing; a change request that waits for a person,
// is stuck or failed first; then ready to close; then a draft that cannot start; then a draft
// whose turn has come; else it is moving, or has no change request.
export function itemNext(item: WorkItemFacts): WorkNextAction {
  if (item.status === 'done' || item.status === 'canceled') {
    return nothing(`${item.displayNumber} is ${STATUS_WORDS[item.status]}; nothing to do.`);
  }
  const urgent = item.changeRequests.find(
    (c) =>
      !isDraft(c) &&
      (c.state === 'yours' ||
        c.state === 'stuck' ||
        c.status === 'failed' ||
        c.planMoved.length > 0) &&
      !(c.status === 'completed' || c.status === 'cancelled'),
  );
  if (urgent !== undefined) return crNext(urgent, item);
  // What the work item offers itself (_plans/next-actions.md 7.4): Done once ready to close, an
  // intake when it has no change request.
  const offered = workItemPolicy({ facts: item });
  if (offered.includes('mark_done')) {
    const notCompleted = item.changeRequests.filter((c) => c.status !== 'completed');
    if (item.uncovered.length === 0 && notCompleted.length === 0) {
      return work(
        'mark_done',
        `${item.displayNumber} is ready to close: every change request completed and every “Done when” line is covered. mark_done marks it Done.`,
      );
    }
    const why =
      item.uncovered.length > 0
        ? `${countOf(item.uncovered.length, '“Done when” line')} no change request covers`
        : listOf(notCompleted.map((c) => endedAs(c)));
    return work(
      'mark_done',
      `${item.displayNumber}'s change requests are all closed, at least one completed, but ${why}: mark_done asks a person whether it is Done.`,
    );
  }
  const blocked = item.changeRequests.find(
    (c) =>
      isDraft(c) &&
      (c.readiness.kind === 'ended' ||
        (c.readiness.kind === 'waits' && c.readiness.on.some((p) => p.kind === 'work_item'))),
  );
  if (blocked !== undefined) return crNext(blocked, item);
  const ready = item.changeRequests.find((c) => isDraft(c) && c.readiness.kind === 'ready');
  if (ready !== undefined) return crNext(ready, item);
  if (item.changeRequests.length === 0) {
    if (!offered.includes('start_intake')) {
      return nothing(
        `${item.displayNumber} is an Initiative: its work is in its Epics; nothing to do here.`,
      );
    }
    return next(
      'intake_create',
      'rogo-cr',
      `${item.displayNumber} has no change request: intake_create starts an intake that shapes one.`,
    );
  }
  return nothing(`${item.displayNumber} is moving; nothing to do.`);
}

// A stale work item's next action: its own, else why its open change request has not moved.
export function staleNext(
  item: WorkItemFacts,
  open: ChangeRequestFacts | undefined,
  days: number,
): WorkNextAction {
  const own = itemNext(item);
  if (own.tool !== null || open === undefined) return own;
  return cr(
    'explain_cr',
    open.id,
    `Nothing of ${item.displayNumber} moved in ${countOf(days, 'day')}: explain_cr says why ${open.displayNumber} has not.`,
    ['cr_events'],
  );
}
