// One renderer for every list of plain strings on a page — scope paths,
// goals, acceptance criteria, what a phase delivers, why a deliverable was
// rejected. The panels used to draw these each their own way (`list-disc
// pl-4` here, a `·` span there, a bare `<li>` elsewhere), so the same kind of
// fact bulleted differently from card to card. Here it is drawn once: two or
// more facts are a list, one fact is a line — a lone bullet reads as a list
// that lost its siblings, not as a sentence — and none is nothing. The single
// fact is a `<span>` on purpose, so it can sit inside a `<p>`.
//
// An agent's `facts()` list opens with its summary and goes on `Brief`
// (`./brief`), which draws the summary as the line and the rest through this,
// folded. `Facts` itself draws every entry, open: a plain list, a person's own
// words read back to them, a server-built list (_plans/reason-lists-headline-first.md).
//
// Keys are positional: a fact has no id, and the same string can legitimately
// occur twice (two review cycles rejecting for the same reason), which a
// text key would throw on.

import { cn } from '@/shared/lib/utils';

function Facts({
  items,
  muted = false,
  className,
}: {
  readonly items: readonly string[];
  readonly muted?: boolean;
  readonly className?: string;
}) {
  if (items.length === 0) return null;
  const tone = muted ? 'text-muted-foreground' : undefined;
  if (items.length === 1) {
    return (
      <span data-slot="facts" data-testid="facts" className={cn(tone, className)}>
        {items[0]}
      </span>
    );
  }
  return (
    <ul data-slot="facts" data-testid="facts" className={cn('space-y-0.5', tone, className)}>
      {items.map((item, i) => (
        <li key={`${String(i)}-${item}`} className="flex gap-2">
          <span aria-hidden="true" className="text-muted-foreground">
            ·
          </span>
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

export { Facts };
