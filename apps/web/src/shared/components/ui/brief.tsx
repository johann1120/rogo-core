// An agent's list, summary first (_plans/reason-lists-headline-first.md).
// Every `facts()` list an agent writes opens with its summary — the one
// sentence a reader who reads nothing else must take away (`SUMMARY` in
// `@rogo/api-schemas` asks for it) — so the page shows that sentence and folds
// the facts behind it: the first entry is the line, the rest sit in a
// `Disclosure` summarised `Details (N)`, closed by default and drawn by
// `Facts`. One entry is just its line and nothing folds; none is nothing.
//
// A plain list that is not an agent's summary-first list — scope paths,
// acceptance criteria, a person's own words read back to them — is `Facts`,
// which draws every entry.
//
// The one-entry line is a `<span>`, as `Facts` draws one fact, so it can sit
// inside a `<p>`; a folded brief is a `<div>`, because a `<details>` cannot.
// `lineClassName` styles the line alone (a dialog's headline), `className`
// the whole brief.

import { cn } from '@/shared/lib/utils';

import { Disclosure } from './disclosure';
import { Facts } from './facts';

function Brief({
  items,
  muted = false,
  className,
  lineClassName,
}: {
  readonly items: readonly string[];
  readonly muted?: boolean;
  readonly className?: string;
  readonly lineClassName?: string;
}) {
  const [line, ...rest] = items;
  if (line === undefined) return null;
  const tone = muted ? 'text-muted-foreground' : undefined;
  if (rest.length === 0) {
    return (
      <span data-slot="brief" data-testid="brief" className={cn(tone, className, lineClassName)}>
        {line}
      </span>
    );
  }
  return (
    // The layout goes last so it wins: a caller's `block` (meant for the
    // one-line `<span>`) must not undo the column.
    <div
      data-slot="brief"
      data-testid="brief"
      className={cn(tone, className, 'flex flex-col gap-0.5')}
    >
      <span data-slot="brief-line" data-testid="brief-line" className={lineClassName}>
        {line}
      </span>
      <Disclosure
        data-testid="brief-details"
        summaryClassName="w-fit text-xs text-muted-foreground hover:text-foreground"
        summary={`Details (${String(rest.length)})`}
      >
        <Facts items={rest} />
      </Disclosure>
    </div>
  );
}

export { Brief };
