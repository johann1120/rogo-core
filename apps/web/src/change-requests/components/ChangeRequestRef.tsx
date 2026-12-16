// A change request as a chip (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4d): its state's mark, its number — with its repository where a work
// item's CRs span several — and an amber dot when it waits for you. A real
// link to the CR's page; its hover title says it all in words.
//
// The work items list's Change requests column is made of these, and so is
// anything else that names a CR in a line of text.

import type { ChangeRequestSummary } from '@rogo/api-schemas';
import Link from 'next/link';

import { CR_STATE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { CrStateIcon } from './CrStateIcon';

/** `CR-51`, or `rogo-admin CR-12` where the repository has to be said. */
export function crNumber(
  summary: Pick<ChangeRequestSummary, 'displayNumber' | 'repositoryName'>,
  withRepository: boolean,
): string {
  return withRepository
    ? `${summary.repositoryName} ${summary.displayNumber}`
    : summary.displayNumber;
}

/** Whether these CRs span more than one repository: then each names its own. */
export function spansRepositories(
  summaries: readonly Pick<ChangeRequestSummary, 'repositoryId'>[],
): boolean {
  return new Set(summaries.map((s) => s.repositoryId)).size > 1;
}

/** The link to a change request: Delivery, opened on it (its list and Ask beside it). */
export function changeRequestHref(id: string): string {
  return `/delivery?cr=${encodeURIComponent(id)}`;
}

/** What a CR is doing, in words: Waiting for you, or its state. */
export function crStateWords(
  summary: Pick<ChangeRequestSummary, 'status' | 'waitingForYou'>,
): string {
  return summary.waitingForYou ? 'Waiting for you' : CR_STATE[summary.status].label;
}

function ChangeRequestRef({
  summary,
  withRepository = false,
  className,
}: {
  readonly summary: ChangeRequestSummary;
  /** Name the repository before the number. */
  readonly withRepository?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const number = crNumber(summary, withRepository);
  // A CR with no state record: shown, as an error, with why.
  const unreadable = summary.unreadable;
  return (
    <Link
      href={changeRequestHref(summary.id)}
      data-slot="change-request-ref"
      data-unreadable={unreadable === null ? undefined : true}
      title={
        unreadable === null
          ? `${crNumber(summary, true)}: ${summary.title}. ${crStateWords(summary)}.`
          : `${crNumber(summary, true)}: ${summary.title}. Cannot be read: ${unreadable}`
      }
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-sm border bg-card py-0 pr-1.5 pl-1 font-mono text-[11px] leading-4.5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50',
        unreadable === null ? null : 'border-destructive/30 bg-destructive/10 text-destructive',
        className,
      )}
    >
      <CrStateIcon status={summary.status} size={11} />
      {number}
      {summary.waitingForYou ? (
        <>
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-accent" />
          <span className="sr-only">, waiting for you</span>
        </>
      ) : null}
    </Link>
  );
}

export { ChangeRequestRef };
