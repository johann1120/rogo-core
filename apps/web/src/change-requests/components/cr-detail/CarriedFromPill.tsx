// The mark on a word carried from an earlier record (obligation-list-review-and-scoped-revision
// 3.3, 4.3): a judge call or an answer a revise carried from its base delivery — made in that
// record's run, on the same answer, not by this run — and a confirm a reviewer carried from an
// earlier round of its gate run. The one definition every view of a carried word shows it with.

import { Pill } from '@/shared/components/ui/pill';
import { CARRIED_CHIP } from '@/shared/lib/status';

/** A record id short enough for a chip: a long id's first eight characters. */
export function shortRecordId(id: string): string {
  return id.length > 12 ? id.slice(0, 8) : id;
}

export function CarriedFromPill({
  from,
  label,
  title,
  testId = 'judge-carried-from',
}: {
  // The record the word was given in.
  readonly from: string;
  // Default: "carried from <short id>".
  readonly label?: string;
  // Default: a judge call's — judged in that record's run.
  readonly title?: string;
  readonly testId?: string;
}) {
  return (
    <Pill
      className={CARRIED_CHIP}
      title={title ?? `Judged in record ${from}'s run and carried by this revise`}
      data-testid={testId}
      data-from={from}
    >
      {label ?? `carried from ${shortRecordId(from)}`}
    </Pill>
  );
}
