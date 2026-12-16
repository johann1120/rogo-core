'use client';

// What the pane has to tell the person above or between its fields
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 2,
// "Behaviour"), each in the soft `Banner`:
//
// - **Changed elsewhere:** a save refused as STALE keeps the draft and says
//   so, with Reload (take theirs, drop the draft) and Keep mine (save the
//   draft over theirs).
// - **Not saved:** a save that failed for a reason no field owns.
// - **Functional areas removed:** a change of projects took the areas of
//   repositories no longer chosen; the notice names them, with Undo.
// - **Ready to close** (stage 2, chunk 4d): every change request is closed
//   and one completed; Mark done offers what is never set on its own.

import type { ChangeRequestSummary, WorkItem, WorkItemFunctionalArea } from '@rogo/api-schemas';

import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';

const ROW = 'flex flex-wrap items-center gap-2 text-[13px]';

export function StaleNotice({
  current,
  onReload,
  onKeepMine,
}: {
  // The version saved elsewhere.
  readonly current: WorkItem;
  readonly onReload: () => void;
  readonly onKeepMine: () => void;
}) {
  return (
    <Banner tone="warning" role="alert" className={ROW}>
      <span className="min-w-0 flex-1">
        {`${current.displayNumber} was saved elsewhere while you were editing it. Your changes are still here: Reload takes the saved version, Keep mine saves yours over it.`}
      </span>
      <Button type="button" size="sm" variant="outline" onClick={onReload}>
        Reload
      </Button>
      <Button type="button" size="sm" onClick={onKeepMine}>
        Keep mine
      </Button>
    </Banner>
  );
}

export function FailureNotice({ message }: { readonly message: string | null | undefined }) {
  if (message === null || message === undefined) return null;
  return (
    <Banner tone="destructive" role="alert" className="text-[13px]">
      {message}
    </Banner>
  );
}

export function AreasRemoved({
  removed,
  areaName,
  repositoryName,
  onUndo,
}: {
  readonly removed: readonly WorkItemFunctionalArea[];
  readonly areaName: (area: WorkItemFunctionalArea) => string;
  readonly repositoryName: (area: WorkItemFunctionalArea) => string;
  readonly onUndo: () => void;
}) {
  const names = removed.map((area) => areaName(area)).join(', ');
  const repositories = [...new Set(removed.map((area) => repositoryName(area)))].join(', ');
  const belong = removed.length > 1 ? 'they belong' : 'it belongs';
  return (
    <Banner tone="warning" role="status" className={ROW}>
      <span className="min-w-0">{`Removed ${names}: ${belong} to ${repositories}.`}</span>
      <Button type="button" variant="link" className="h-auto p-0 text-[13px]" onClick={onUndo}>
        Undo
      </Button>
    </Banner>
  );
}

// Mark done itself is the pane's main action, in its header.
export function MarkDoneNotice({
  displayNumber,
  changeRequests,
}: {
  readonly displayNumber: string;
  readonly changeRequests: readonly Pick<ChangeRequestSummary, 'status'>[];
}) {
  const total = changeRequests.length;
  const completed = changeRequests.filter((cr) => cr.status === 'completed').length;
  const closed =
    total === 1
      ? 'Its change request is closed and completed.'
      : `All ${String(total)} change requests are closed, ${String(completed)} completed.`;
  return (
    <Banner tone="success" role="status" className={ROW}>
      <span className="min-w-0 flex-1 text-foreground">{`${closed} Mark ${displayNumber} done, top right.`}</span>
    </Banner>
  );
}
