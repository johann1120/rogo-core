// One issue a round's review raised, as a round tab draws it: a card per issue, a column per
// standing (rounds.tsx: fixed / still open / new; CheckpointView.tsx: by concern key).

import type { ReactNode } from 'react';

import { Pill } from '@/shared/components/ui/pill';
import { severityChip } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

export interface Issue {
  // What makes the same issue recognisable across rounds: its first file, else its first words.
  readonly key: string;
  readonly severity: string | null;
  // Its first fact, the heading.
  readonly what: string;
  // The rest of what it says, one fact per entry.
  readonly more: readonly string[];
  readonly toHold: string | null;
  // Where it points, as the reviewer wrote it (`src/retry.ts:14`, a design section, a phase).
  readonly at: string | null;
  readonly files: readonly string[];
}

/** One issue's card; `marks` are drawn beside its severity (a concern's standing). */
export function IssueCard({ issue, marks }: { readonly issue: Issue; readonly marks?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border bg-background p-3">
      {(issue.severity !== null || marks !== undefined) && (
        <span className="flex flex-wrap items-center gap-1.5">
          {issue.severity !== null && (
            <Pill className={cn('w-fit', severityChip(issue.severity))}>{issue.severity}</Pill>
          )}
          {marks}
        </span>
      )}
      {issue.what !== '' && <p className="text-sm font-medium leading-snug">{issue.what}</p>}
      {issue.more.map((fact) => (
        <p key={fact} className="text-xs text-muted-foreground">
          {fact}
        </p>
      ))}
      {issue.toHold !== null && (
        <p className="text-xs text-muted-foreground">To pass: {issue.toHold}</p>
      )}
      {issue.at === null ? (
        issue.files.length > 0 && (
          <p
            className="truncate font-mono text-[11px] text-muted-foreground"
            title={issue.files.join('\n')}
          >
            {issue.files.map((f) => f.split('/').at(-1)).join(' · ')}
          </p>
        )
      ) : (
        <p className="truncate font-mono text-[11px] text-muted-foreground" title={issue.at}>
          {issue.at}
        </p>
      )}
    </div>
  );
}

/** A column of issues under its title and count; `empty` says what none means. */
export function IssueColumn({
  title,
  items,
  tone,
  empty,
  testId,
  children,
}: {
  readonly title: string;
  readonly items: readonly Issue[];
  readonly tone: string;
  readonly empty: string;
  readonly testId?: string;
  // Cards drawn in place of the plain ones (one per item, in order), when the column marks them.
  readonly children?: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2" data-testid={testId}>
      <h3 className={cn('text-xs font-semibold tracking-wide uppercase', tone)}>
        {title} · {items.length}
      </h3>
      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">{empty}</p>
      ) : (
        (children ?? items.map((i) => <IssueCard key={i.key} issue={i} />))
      )}
    </section>
  );
}
