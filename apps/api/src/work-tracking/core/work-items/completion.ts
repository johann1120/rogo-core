// The facts a guarded completion re-checks (_plans/work-tracking-agent-interface.md, 3.3; Risks,
// "Auto-close race"): `mark_done` closes a work item only if, in the transaction that writes Done,
// the work item still is what its policy decided on — its version and status, its "Done when"
// lines, its links with the lines each covers, and every linked CR's status.
//
// The version alone does not catch it: a link to an In Progress work item does not move its
// `updatedAt` (`statusOnLink` writes only To Do's move), and a CR restarted is not the work item's
// write at all. So the store reads each of them under the work item's row lock, the CRs' rows held
// for share, and compares them here.
//
// Pure, so the Prisma store and the fake compare the same way.

import { CR_TERMINAL_STATUSES, type CrStatus, type WorkItemStatus } from '@rogo/api-schemas';

import { doneWhenLines } from './done-when.js';
import type { StoredLink } from './links.js';
import type { WorkItem } from './types.js';

export interface CompletionChangeRequest {
  id: string;
  status: CrStatus;
  // The texts of the "Done when" lines its link covers, as written when it was linked.
  covers: string[];
}

export interface CompletionFacts {
  updatedAt: Date;
  status: WorkItemStatus;
  // Its "Done when" lines' texts, in order (`doneWhenLines`).
  doneWhen: string[];
  // Each linked CR that still exists, by id.
  changeRequests: CompletionChangeRequest[];
  // Linked CRs that no longer exist, by id; they count for nothing, but a new one is a change.
  danglingChangeRequestIds: string[];
}

// What moved between the facts decided on and the facts read under the lock.
export type CompletionDrift = 'version' | 'status' | 'done_when' | 'links' | 'change_requests';

const byText = (a: string, b: string): number => a.localeCompare(b);

// The facts in one order whatever order they were read in: CRs and dangling ids by id.
function normalised(facts: CompletionFacts): CompletionFacts {
  return {
    updatedAt: facts.updatedAt,
    status: facts.status,
    doneWhen: [...facts.doneWhen],
    changeRequests: facts.changeRequests
      .map((cr) => ({ id: cr.id, status: cr.status, covers: [...cr.covers] }))
      .toSorted((a, b) => byText(a.id, b.id)),
    danglingChangeRequestIds: [...facts.danglingChangeRequestIds].toSorted(byText),
  };
}

// The facts of a work item read whole, its links and the statuses of its CRs that still exist.
export function completionFactsOf(
  item: WorkItem,
  links: readonly StoredLink[],
  statuses: ReadonlyMap<string, CrStatus>,
): CompletionFacts {
  const changeRequests: CompletionChangeRequest[] = [];
  const dangling: string[] = [];
  for (const link of links) {
    const status = statuses.get(link.changeRequestId);
    if (status === undefined) dangling.push(link.changeRequestId);
    else {
      changeRequests.push({
        id: link.changeRequestId,
        status,
        covers: link.covers.map((line) => line.text),
      });
    }
  }
  return normalised({
    updatedAt: item.updatedAt,
    status: item.status,
    doneWhen: doneWhenLines(item).map((line) => line.text),
    changeRequests,
    danglingChangeRequestIds: dangling,
  });
}

// The expectation from facts as the agent interface reads them (`WorkItemFacts`, whose shape this
// takes without naming it): what `mark_done`'s policy decided on.
export function completionExpectationOf(facts: {
  updatedAt: string | Date;
  status: WorkItemStatus;
  doneWhen: readonly { text: string }[];
  changeRequests: readonly { id: string; status: CrStatus; covers: readonly { text: string }[] }[];
  danglingChangeRequestIds: readonly string[];
}): CompletionFacts {
  return normalised({
    updatedAt: new Date(facts.updatedAt),
    status: facts.status,
    doneWhen: facts.doneWhen.map((line) => line.text),
    changeRequests: facts.changeRequests.map((cr) => ({
      id: cr.id,
      status: cr.status,
      covers: cr.covers.map((line) => line.text),
    })),
    danglingChangeRequestIds: [...facts.danglingChangeRequestIds],
  });
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b.at(index));
}

// Each fact that differs; empty when the completion may go ahead.
export function completionDrift(
  expected: CompletionFacts,
  current: CompletionFacts,
): CompletionDrift[] {
  const e = normalised(expected);
  const c = normalised(current);
  const drift: CompletionDrift[] = [];
  if (e.updatedAt.getTime() !== c.updatedAt.getTime()) drift.push('version');
  if (e.status !== c.status) drift.push('status');
  if (!sameList(e.doneWhen, c.doneWhen)) drift.push('done_when');
  // The link set and what each link covers; a CR gone or come back is the link set's change too.
  const linkKey = (f: CompletionFacts): string[] => [
    ...f.changeRequests.map((cr) => `${cr.id}:${JSON.stringify(cr.covers)}`),
    ...f.danglingChangeRequestIds.map((id) => `${id}:gone`),
  ];
  if (!sameList(linkKey(e).toSorted(byText), linkKey(c).toSorted(byText))) drift.push('links');
  // The status of each CR both read.
  const now = new Map(c.changeRequests.map((cr) => [cr.id, cr.status]));
  if (e.changeRequests.some((cr) => now.has(cr.id) && now.get(cr.id) !== cr.status)) {
    drift.push('change_requests');
  }
  return drift;
}

// Whether the facts are a work item that may close (as `isReadyToClose` reads it): open, at least
// one CR that still exists, every one ended, and at least one completed.
export function closableOn(facts: CompletionFacts): boolean {
  return (
    (facts.status === 'todo' || facts.status === 'in_progress') &&
    facts.changeRequests.length > 0 &&
    facts.changeRequests.every((cr) => CR_TERMINAL_STATUSES.has(cr.status)) &&
    facts.changeRequests.some((cr) => cr.status === 'completed')
  );
}
