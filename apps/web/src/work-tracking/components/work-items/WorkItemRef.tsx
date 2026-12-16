// Another work item, named (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2): its kind's icon, its number and its title, and its status mark when
// asked — an Epic's Initiative, what a duplicate points at, "Already in the
// list?". Always a real link to `/work-items?item=<number>`, so it can be
// copied or opened in a new tab; with `onOpen`, a plain click opens it in place
// instead (the pane) and a modified click still does what the browser does.
//
// A work item that no longer exists (a duplicate's target, deleted) reads
// "deleted work item".

import type { WorkItemRef as WorkItemRefData } from '@rogo/api-schemas';
import Link from 'next/link';
import type { MouseEvent } from 'react';

import { cn } from '@/shared/lib/utils';

import { KindIcon } from './KindIcon';
import { StatusIcon } from './StatusIcon';

/** What a reference shows: every source of one (a list row, an aid's suggestion) has these. */
export type WorkItemRefItem = Pick<
  WorkItemRefData,
  'id' | 'kind' | 'displayNumber' | 'title' | 'status'
>;

/** The link to a work item: the Work Items screen with it open in the pane. */
export function workItemHref(displayNumber: string): string {
  return `/work-items?item=${encodeURIComponent(displayNumber)}`;
}

// A click the browser would open elsewhere (new tab, new window, download).
function isModified(event: MouseEvent<HTMLAnchorElement>): boolean {
  return event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

function WorkItemRef({
  item,
  withStatus = false,
  onOpen,
  className,
}: {
  /** Null or undefined for a work item that is gone. */
  readonly item: WorkItemRefItem | null | undefined;
  /** Show its status mark after the title. */
  readonly withStatus?: boolean | undefined;
  /** Open it in place, by id, on a plain click. */
  readonly onOpen?: ((id: string) => void) | undefined;
  readonly className?: string | undefined;
}) {
  if (item === null || item === undefined) {
    return (
      <span data-slot="work-item-ref" className={cn('text-warning', className)}>
        deleted work item
      </span>
    );
  }
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (onOpen === undefined || isModified(event)) return;
    event.preventDefault();
    onOpen(item.id);
  };
  return (
    <Link
      href={workItemHref(item.displayNumber)}
      data-slot="work-item-ref"
      className={cn(
        'group inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        className,
      )}
      onClick={handleClick}
    >
      {/* The spaces are for the link's accessible name; a flex row lays them out as nothing. */}
      <KindIcon kind={item.kind} size={13} labelled />{' '}
      <span className="shrink-0 font-mono text-xs text-muted-foreground">{item.displayNumber}</span>{' '}
      <span className="min-w-0 truncate group-hover:underline">{item.title}</span>
      {withStatus ? (
        <>
          {' '}
          <StatusIcon status={item.status} size={12} labelled />
        </>
      ) : null}
    </Link>
  );
}

export { WorkItemRef };
