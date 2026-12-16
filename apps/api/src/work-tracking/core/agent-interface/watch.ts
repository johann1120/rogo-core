// The work signal watch (_plans/work-tracking-agent-interface.md, 4.2 and 4.3): from one open work
// item's facts (`facts.ts`), the time and the stale window, the signals whose causes those facts
// carry, each with its cause key. Pure: no ports, no clock of its own. A signal fires when its
// cause key is not yet in the outbox — the outbox's unique key decides, not a comparison of facts
// before and after — so the consumer and the sweep computing the same facts write one row, and a
// new cause writes a new one.
//
// The cause keys:
//
// - `ready_to_close:<workItemId>:<crId>:<crStatus>:<crTerminalMs>:<linkSet>:<reopenedMs>` — the
//   work item and the transition that made it ready: the closing change request's terminal
//   transition (the one of its change requests that ended last: its `completedAt`, or its row's
//   `updatedAt` for a failure or a cancel; a restarted change request ends again at a new time),
//   the link set as it stands (a digest of each linked change request with its status, so a link
//   or an unlink is a new cause), and the work item's open episode — when it last left Done or
//   Canceled (`reopenedAt`, 0 if it never did), so a reopen and a second close signal again with
//   the same change requests and links. A completion, a link, an unlink and a reopen each signal
//   once; an edit of a work item that stays ready (its title, its text, an approved
//   `edit_work_item`) leaves all three as they were and signals nothing.
// - `plan_moved:<crId>:<version>` — the Dispatcher's key (`dispatch/core/rules/out-of-date.ts`):
//   each newer plan version that moves a started change request (`movedFor`), one signal per
//   version. Not for a change request that completed or was cancelled: nothing is left to redo.
// - `stale:<workItemId>:<quietSinceMs>` — the work item and the start of its quiet spell (its
//   change requests' last movement, or with none its own last write), when it is In Progress and
//   quiet for the stale window; a movement starts a new spell, which signals again once it too is
//   quiet that long. Not while it is ready to close: that signal says what to do.
//
// Readiness to close, the uncovered lines and the plan's moves are the facts' own (`isReadyToClose`,
// `uncoveredLines`, `movedFor`): nothing here re-derives them (rule.readiness-decided-once).

import type {
  CrStatus,
  WorkSignalPlanMovedData,
  WorkSignalReadyToCloseData,
  WorkSignalStaleData,
} from '@rogo/api-schemas';
import { shortDigest } from '../../../shared/core/domain/content-digest.js';
import type { ChangeRequestFacts, WorkItemFacts } from './facts.js';

export const WORK_SIGNAL_PREFIX = 'work.signal.';

const DAY_MS = 24 * 60 * 60 * 1000;

// What the outbox row adds: its id, and the approval request pending on the work item.
type Drafted<T> = Omit<T, 'signalId' | 'approvalRequestId' | 'approveUrl'>;

export type WorkSignalDraft =
  | {
      type: 'work.signal.ready_to_close';
      workItemId: string;
      customerId: string;
      changeRequestId: string | null;
      causeKey: string;
      data: Drafted<WorkSignalReadyToCloseData>;
    }
  | {
      type: 'work.signal.plan_moved';
      workItemId: string;
      customerId: string;
      changeRequestId: string;
      causeKey: string;
      data: Drafted<WorkSignalPlanMovedData>;
    }
  | {
      type: 'work.signal.stale';
      workItemId: string;
      customerId: string;
      changeRequestId: null;
      causeKey: string;
      data: Drafted<WorkSignalStaleData>;
    };

export interface WatchedWorkItem {
  facts: WorkItemFacts;
  // When each of its change requests was linked (ISO), by change request id.
  linkedAt: ReadonlyMap<string, string>;
  // When the newest `ready_to_close` of it was written (ISO); null with none, or not read.
  lastReadyToCloseAt: string | null;
}

export interface WatchSettings {
  // Whole days of quiet that make In Progress work stale; 0 sends no stale signal.
  staleDays: number;
}

const ENDED: ReadonlySet<CrStatus> = new Set<CrStatus>(['completed', 'failed', 'cancelled']);
const FINISHED: ReadonlySet<CrStatus> = new Set<CrStatus>(['completed', 'cancelled']);

// When a change request ended: its completion, or its row's last write for a failure or a cancel.
function endedAtOf(cr: ChangeRequestFacts): number {
  return Date.parse(
    cr.status === 'completed' && cr.completedAt !== null ? cr.completedAt : cr.updatedAt,
  );
}

// The change request that ended last; ties by id, so every reader names the same one.
function closingOf(
  crs: readonly ChangeRequestFacts[],
): { cr: ChangeRequestFacts; at: number } | null {
  let best: { cr: ChangeRequestFacts; at: number } | null = null;
  for (const cr of crs) {
    if (!ENDED.has(cr.status)) continue;
    const at = endedAtOf(cr);
    if (
      best === null ||
      at > best.at ||
      (at === best.at && cr.id.localeCompare(best.cr.id, 'en') > 0)
    ) {
      best = { cr, at };
    }
  }
  return best;
}

// The link set as it stands: each linked change request with its status, sorted, digested so the
// key stays short whatever the count.
function linkSetOf(crs: readonly ChangeRequestFacts[]): string {
  const entries = crs
    .map((cr) => `${cr.id}:${cr.status}`)
    .toSorted((a, b) => a.localeCompare(b, 'en'))
    .join(',');
  return shortDigest(entries, 16);
}

function readyToClose(item: WatchedWorkItem): WorkSignalDraft | null {
  const { facts } = item;
  if (!facts.readyToClose) return null;
  const closing = closingOf(facts.changeRequests);
  if (closing === null) return null;
  const episode = facts.reopenedAt === null ? 0 : Date.parse(facts.reopenedAt);
  const causeKey = `ready_to_close:${facts.id}:${closing.cr.id}:${closing.cr.status}:${String(closing.at)}:${linkSetOf(facts.changeRequests)}:${String(episode)}`;
  // The closing change request made it true unless a link came after it ended (linking an already
  // completed one), or it had ended before the last signal was written (so an unlink or a reopen
  // since made it true again).
  const linkedLast = facts.changeRequests.some((cr) => {
    const at = item.linkedAt.get(cr.id);
    return at !== undefined && Date.parse(at) > closing.at;
  });
  const endedBefore =
    item.lastReadyToCloseAt !== null && closing.at <= Date.parse(item.lastReadyToCloseAt);
  const changeRequestId = linkedLast || endedBefore ? null : closing.cr.id;
  return {
    type: 'work.signal.ready_to_close',
    workItemId: facts.id,
    customerId: facts.customerId,
    changeRequestId,
    causeKey,
    data: {
      customerId: facts.customerId,
      causeKey,
      workItemId: facts.id,
      workItemNumber: facts.displayNumber,
      state: facts.status,
      changeRequestId,
      suggestedTool: 'mark_done',
      changeRequestCount: facts.changeRequests.length,
      uncoveredCount: facts.uncovered.length,
    },
  };
}

function planMoved(facts: WorkItemFacts): WorkSignalDraft[] {
  return facts.changeRequests.flatMap((cr) => {
    if (!cr.started || FINISHED.has(cr.status)) return [];
    return cr.planMoved.map((moved): WorkSignalDraft => {
      const causeKey = `plan_moved:${cr.id}:${String(moved.version)}`;
      return {
        type: 'work.signal.plan_moved',
        workItemId: facts.id,
        customerId: facts.customerId,
        changeRequestId: cr.id,
        causeKey,
        data: {
          customerId: facts.customerId,
          causeKey,
          workItemId: facts.id,
          workItemNumber: facts.displayNumber,
          state: facts.status,
          changeRequestId: cr.id,
          changeRequestNumber: cr.displayNumber,
          planVersion: moved.version,
          // The change request interface's: whether the started change request is out of date.
          suggestedTool: 'dispatch_check',
        },
      };
    });
  });
}

function stale(facts: WorkItemFacts, now: Date, settings: WatchSettings): WorkSignalDraft | null {
  if (settings.staleDays <= 0 || facts.status !== 'in_progress' || facts.readyToClose) return null;
  const quietSince = facts.lastMovement ?? facts.updatedAt;
  const since = Date.parse(quietSince);
  const days = Math.floor((now.getTime() - since) / DAY_MS);
  if (days < settings.staleDays) return null;
  const causeKey = `stale:${facts.id}:${String(since)}`;
  return {
    type: 'work.signal.stale',
    workItemId: facts.id,
    customerId: facts.customerId,
    changeRequestId: null,
    causeKey,
    data: {
      customerId: facts.customerId,
      causeKey,
      workItemId: facts.id,
      workItemNumber: facts.displayNumber,
      state: facts.status,
      quietSince: new Date(since).toISOString(),
      days,
      changeRequestCount: facts.changeRequests.length,
      suggestedTool: 'explain_work_item',
    },
  };
}

// The signals one work item's facts carry now. Only an open work item (To Do or In Progress) has
// any.
export function watchWorkItem(
  item: WatchedWorkItem,
  now: Date,
  settings: WatchSettings,
): WorkSignalDraft[] {
  const { facts } = item;
  if (facts.status !== 'todo' && facts.status !== 'in_progress') return [];
  const out: WorkSignalDraft[] = [];
  const ready = readyToClose(item);
  if (ready !== null) out.push(ready);
  out.push(...planMoved(facts));
  const quiet = stale(facts, now, settings);
  if (quiet !== null) out.push(quiet);
  return out;
}
