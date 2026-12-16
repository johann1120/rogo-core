// An Initiative's Epics at a glance (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2): a thin bar split in proportion to how many are done, in progress
// and to do, always in that order, so the position of a segment says what it
// counts. Canceled Epics count toward the whole but draw nothing: they leave
// the track showing. Nothing at all when there are no Epics.
//
// The counts are the list's `rollup.statusCounts`. The words beside it ("2 of
// 5 done") are the caller's; the bar is decorative unless `labelled`, and its
// hover title says the counts either way.

import type { WorkItemStatus } from '@rogo/api-schemas';

import { WORK_ITEM_STATUS } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

export type StatusCounts = Readonly<Record<WorkItemStatus, number>>;

// The segments drawn, left to right.
const SEGMENTS = ['done', 'in_progress', 'todo'] as const;

function summary(counts: StatusCounts): string {
  const parts = [
    `${String(counts.done)} done`,
    `${String(counts.in_progress)} in progress`,
    `${String(counts.todo)} to do`,
  ];
  if (counts.canceled > 0) parts.push(`${String(counts.canceled)} canceled`);
  return parts.join(', ');
}

function StatusStrip({
  counts,
  labelled = false,
  className,
}: {
  readonly counts: StatusCounts;
  /** Name the bar by its counts; otherwise it is hidden from assistive tech. */
  readonly labelled?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const total = counts.todo + counts.in_progress + counts.done + counts.canceled;
  if (total === 0) return null;
  const text = summary(counts);
  return (
    <span
      data-slot="status-strip"
      title={text}
      className={cn(
        'inline-flex h-1.25 w-13 shrink-0 gap-px overflow-hidden rounded-full bg-muted-foreground/18',
        className,
      )}
      {...(labelled ? { role: 'img', 'aria-label': text } : { 'aria-hidden': true })}
    >
      {SEGMENTS.map((status) => {
        // eslint-disable-next-line security/detect-object-injection -- closed literal map
        const count = counts[status];
        if (count === 0) return null;
        // eslint-disable-next-line security/detect-object-injection -- closed literal map
        const { strip } = WORK_ITEM_STATUS[status];
        return (
          <span
            key={status}
            data-status={status}
            className={cn('block h-full', strip)}
            style={{ width: `${String((count / total) * 100)}%` }}
          />
        );
      })}
    </span>
  );
}

export { StatusStrip };
