'use client';

// One finding of the Dispatcher's (_plans/initiatives-and-epics/detailed-design-stage4.md, 7c "On
// the Dashboard"; the prototype's `findingItem`): what it is, on what, its one line of why, the
// judgement when there is one (advice, shaped like stage 1's aids: the verdict in `info`, "Not
// judged:" muted), and what it offers (_plans/next-actions.md 8.1): the finding subject's offers,
// rendered by `<ItemOffers>` and sent through the one act route — its only buttons, Dismiss among
// them. Hovering marks the row it is on (`onHover`); a click anywhere but a button opens that
// row's card (`onOpen`), as a Your turn item does.

import type { ReactNode } from 'react';
import { Button } from '@/shared/components/ui/button';
import { cn } from '@/shared/lib/utils';
import { IntakeIcon, LandedIcon, NextIcon, OverlapIcon } from './DispatchIcons';
import type { JudgementLine } from './dispatchWords';
import { Details as Fold, isLongWhy } from './in-flight/Details';

export type SuggestionGlyph = 'next' | 'intake' | 'out_of_date' | 'overlap';

export interface SuggestionProps {
  readonly glyph: SuggestionGlyph;
  /** In bold: "Start CR-15", "CR-5 is out of date", "CR-5 and CR-13 overlap". */
  readonly what: string;
  /** At the right: how long, or how strongly. */
  readonly aside?: string | null;
  /** The change request or work item it is on, or where two meet. */
  readonly subject?: ReactNode;
  readonly why: string;
  /** Under the why: what it waits for, say, with links. */
  readonly detail?: ReactNode;
  readonly judgement?: JudgementLine | null;
  /** What the finding offers, rendered (`<ItemOffers>`, _plans/next-actions.md 6.3, 8.1). */
  readonly offered?: ReactNode;
  /** The row it is on, on the line: hover marks it, a click opens it. Null: none to go to. */
  readonly rowId?: string | null;
  /** Its row is under the pointer, here or on the line. */
  readonly hot?: boolean;
  /** Under "Judged unaffected". */
  readonly folded?: boolean;
  readonly onHover?: ((id: string | null) => void) | undefined;
  readonly onOpen?: ((id: string) => void) | undefined;
}

function Glyph({ glyph }: { readonly glyph: SuggestionGlyph }) {
  const look = 'mt-1 size-3.25 justify-self-center text-foreground';
  switch (glyph) {
    case 'next': {
      return <NextIcon className={look} />;
    }
    case 'intake': {
      return <IntakeIcon className={look} />;
    }
    case 'out_of_date': {
      return <LandedIcon className={look} />;
    }
    case 'overlap': {
      return <OverlapIcon className={look} />;
    }
  }
}

/** The judgement's line: "Affects  CR-9 stores …", or "Not judged: no model is set for Ask." */
export function JudgementWords({
  line,
  className,
}: {
  readonly line: JudgementLine;
  readonly className?: string | undefined;
}) {
  return (
    <p
      data-slot="judgement"
      data-judged={line.judged}
      className={cn(
        'flex items-baseline gap-1.5 text-xs leading-[1.1rem] text-muted-foreground',
        className,
      )}
    >
      <span
        className={cn(
          'shrink-0',
          line.judged ? 'font-semibold text-info' : 'font-medium text-muted-foreground',
        )}
      >
        {line.label}
      </span>
      {line.text === '' ? null : <span>{line.text}</span>}
    </p>
  );
}

// The first line: what it is (opening its row's card when it has one), and the aside.
function Head({
  what,
  aside,
  rowId,
  onOpen,
}: {
  readonly what: string;
  readonly aside: string | null;
  readonly rowId: string | null;
  readonly onOpen: ((id: string) => void) | undefined;
}) {
  return (
    <div className="flex items-baseline gap-2 text-sm leading-5 font-semibold">
      {rowId === null || onOpen === undefined ? (
        <span data-what className="min-w-0">
          {what}
        </span>
      ) : (
        // The words open the row's card; stretched over the item, so a click anywhere but a
        // button does too.
        <Button
          type="button"
          variant="ghost"
          data-what
          className="h-auto min-w-0 justify-start p-0 text-left text-sm font-semibold whitespace-normal after:absolute after:inset-0 hover:bg-transparent"
          onClick={() => {
            onOpen(rowId);
          }}
        >
          {what}
        </Button>
      )}
      {aside === null ? null : (
        <span className="ml-auto text-xs font-normal whitespace-nowrap text-muted-foreground tabular-nums">
          {aside}
        </span>
      )}
    </div>
  );
}

// The finding's detail, folded: the full why when it is cut, what it waits for, the judgement.
function Details({
  why,
  detail,
  judgement,
}: {
  readonly why: string;
  readonly detail: ReactNode;
  readonly judgement: JudgementLine | null;
}) {
  const long = isLongWhy(why);
  if (!long && detail === null && judgement === null) return null;
  return (
    <Fold className="col-start-2">
      {long ? <p className="break-words text-muted-foreground">{why}</p> : null}
      {detail}
      {judgement === null ? null : <JudgementWords line={judgement} />}
    </Fold>
  );
}

export function Suggestion({
  glyph,
  what,
  aside = null,
  subject = null,
  why,
  detail = null,
  judgement = null,
  offered = null,
  rowId = null,
  hot = false,
  folded = false,
  onHover,
  onOpen,
}: SuggestionProps) {
  return (
    <li
      data-slot="dispatch-suggestion"
      data-glyph={glyph}
      data-hot={hot ? true : undefined}
      data-folded={folded ? true : undefined}
      className={cn(
        'relative grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2.5 gap-y-0.5 px-3.5 py-2.5 hover:bg-muted/45',
        '[&+&]:border-t [&+&]:border-border/70',
        folded && 'bg-muted/20',
        hot && 'bg-muted/45',
      )}
      onMouseEnter={() => {
        if (rowId !== null) onHover?.(rowId);
      }}
      onMouseLeave={() => {
        if (rowId !== null) onHover?.(null);
      }}
    >
      <Glyph glyph={glyph} />
      <Head what={what} aside={aside} rowId={rowId} onOpen={onOpen} />
      {subject === null ? null : (
        <div className="col-start-2 flex min-w-0 items-center gap-1.5 text-[13px]">{subject}</div>
      )}
      <p
        data-slot="why"
        className="col-start-2 line-clamp-2 text-xs leading-[1.1rem] break-words text-muted-foreground"
      >
        {why}
      </p>
      <Details why={why} detail={detail} judgement={judgement} />
      {offered === null ? null : <div className="relative z-[1] col-start-2 mt-1.5">{offered}</div>}
    </li>
  );
}
