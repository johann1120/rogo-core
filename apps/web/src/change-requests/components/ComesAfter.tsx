// What a change request or a work item comes after
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 7a "Screens"): the earlier ones, in
// any work item and any repository, each with the note to the later one. Read from the work
// item's order (`GET /api/work-items/:id/order`), never worked out here.
//
// - `ComesAfterChips`: one chip per earlier one, its number (and its work item when that is
//   another), the first words of its note; a click edits the link while the later one is a
//   draft, and Add adds one. The Work Items pane's change request rows and its properties.
// - `ComesAfterList`: each earlier one on its own lines, its state and its whole note; a change
//   request with nothing before it in its own work item also lists what its work item comes
//   after ("through E-3"). The Dashboard's flight card.

import type {
  ChangeRequestSummary,
  OrderSource,
  PredecessorRef,
  WorkItemOrderView,
  WorkItemRef,
} from '@rogo/api-schemas';
import { collapseWhitespace } from '@rogo/api-schemas/primitives';

import { Button } from '@/shared/components/ui/button';
import { PlusIcon } from '@/shared/components/ui/icons';
import { cn } from '@/shared/lib/utils';
import { KindIcon } from '@/work-tracking/components/work-items/KindIcon';
import { StatusIcon } from '@/work-tracking/components/work-items/StatusIcon';

import { crStateWords } from './ChangeRequestRef';
import { CrStateIcon } from './CrStateIcon';

/** One earlier change request or work item, and the note to the later one. */
export interface ComesAfterItem {
  readonly kind: 'change_request' | 'work_item';
  readonly id: string;
  readonly displayNumber: string;
  readonly title: string;
  readonly note: string | null;
  /** A change request's row: written by a plan (an intake) or by a person. */
  readonly source: OrderSource | null;
  /** The earlier change request; null for a work item. */
  readonly changeRequest: ChangeRequestSummary | null;
  /** The earlier change request's work item (null when it has none), or the work item itself. */
  readonly workItem: WorkItemRef | null;
  /** A change request of another work item than the later one's. */
  readonly elsewhere: boolean;
}

// ── the model ───────────────────────────────────────────────────────────────

/** A note's first words, for a chip: "read what CR-9 changed and…"; "no note" without one. */
export function firstWords(note: string | null, count = 6): string {
  const text = collapseWhitespace(note ?? '');
  if (text === '') return 'no note';
  const words = text.split(' ');
  return words.length > count ? `${words.slice(0, count).join(' ')}…` : text;
}

/** What each of the work item's change requests comes after, by its id. */
export function changeRequestsComeAfter(
  order: WorkItemOrderView,
  workItemId: string,
): ReadonlyMap<string, readonly ComesAfterItem[]> {
  return new Map(
    order.changeRequests.map((entry) => [
      entry.changeRequestId,
      entry.comesAfter.map(
        (after): ComesAfterItem => ({
          kind: 'change_request',
          id: after.changeRequest.id,
          displayNumber: after.changeRequest.displayNumber,
          title: after.changeRequest.title,
          note: after.note,
          source: after.source,
          changeRequest: after.changeRequest,
          workItem: after.workItem,
          elsewhere: after.workItem?.id !== workItemId,
        }),
      ),
    ]),
  );
}

/** What the work item itself comes after. */
export function workItemComesAfter(order: WorkItemOrderView): readonly ComesAfterItem[] {
  return order.comesAfter.map((after) => ({
    kind: 'work_item',
    id: after.workItem.id,
    displayNumber: after.workItem.displayNumber,
    title: after.workItem.title,
    note: after.note,
    source: null,
    changeRequest: null,
    workItem: after.workItem,
    elsewhere: false,
  }));
}

/**
 * What one change request comes after, for its flight card: its own, then — when none of those
 * is in its own work item (it is in its work item's first wave) — what its work item comes
 * after, which it waits on too.
 */
export function flightComesAfter(
  order: WorkItemOrderView,
  changeRequestId: string,
  workItemId: string,
): { readonly own: readonly ComesAfterItem[]; readonly through: readonly ComesAfterItem[] } {
  const own = changeRequestsComeAfter(order, workItemId).get(changeRequestId) ?? [];
  const firstWave = own.every((item) => item.elsewhere);
  return { own, through: firstWave ? workItemComesAfter(order) : [] };
}

// ── the chips ───────────────────────────────────────────────────────────────

const CHIP = 'h-5.5 min-w-0 max-w-full justify-start gap-1.5 rounded-sm px-1.5 text-xs font-normal';

function ItemIcon({ item }: { readonly item: ComesAfterItem }) {
  if (item.changeRequest !== null) {
    return <CrStateIcon status={item.changeRequest.status} size={11} labelled />;
  }
  if (item.workItem !== null)
    return <StatusIcon status={item.workItem.status} size={11} labelled />;
  return null;
}

// "CR-9 of B-7: read what CR-9 changed and adapt (from the plan)".
function chipTitle(item: ComesAfterItem): string {
  const of = item.elsewhere && item.workItem !== null ? ` of ${item.workItem.displayNumber}` : '';
  const from = item.source === 'plan' ? ' (from the plan)' : '';
  return `${item.displayNumber}${of} ${item.title}: ${item.note ?? 'no note'}${from}`;
}

function ChipBody({ item, words }: { readonly item: ComesAfterItem; readonly words: number }) {
  return (
    <>
      <ItemIcon item={item} />
      <span className="shrink-0 font-mono text-[11px]">{item.displayNumber}</span>
      {item.elsewhere && item.workItem !== null ? (
        <span className="shrink-0 text-[11px] text-muted-foreground">
          {item.workItem.displayNumber}
        </span>
      ) : null}
      <span className="min-w-0 max-w-56 truncate text-muted-foreground">
        {firstWords(item.note, words)}
      </span>
    </>
  );
}

export interface ComesAfterChipsProps {
  readonly items: readonly ComesAfterItem[];
  /** The later one, by number: "CR-8", "TD-2". */
  readonly subject: string;
  /** Its links may change: a change request that is a draft, or a work item. */
  readonly editable: boolean;
  /** Edit one link: its earlier one's id. */
  readonly onEdit?: ((afterId: string) => void) | undefined;
  /** Add what it comes after; absent where it cannot be offered. */
  readonly onAdd?: (() => void) | undefined;
  /** "Comes after" before the chips, where nothing else labels them. */
  readonly label?: string | undefined;
  /** How many words of each note a chip shows. */
  readonly words?: number | undefined;
  readonly busy?: boolean | undefined;
  readonly className?: string | undefined;
}

export function ComesAfterChips({
  items,
  subject,
  editable,
  onEdit,
  onAdd,
  label,
  words = 6,
  busy = false,
  className,
}: ComesAfterChipsProps) {
  return (
    <div
      data-slot="comes-after"
      className={cn('flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1', className)}
    >
      {label === undefined ? null : (
        <span className="mr-0.5 text-xs text-muted-foreground">{label}</span>
      )}
      {items.length === 0 && label !== undefined ? (
        <span className="text-xs text-muted-foreground">nothing</span>
      ) : null}
      {items.map((item) =>
        editable && onEdit !== undefined ? (
          <Button
            key={item.id}
            type="button"
            variant="outline"
            size="sm"
            className={CHIP}
            title={chipTitle(item)}
            disabled={busy}
            onClick={() => {
              onEdit(item.id);
            }}
          >
            <ChipBody item={item} words={words} />
            <span className="sr-only">{`, edit what ${subject} comes after`}</span>
          </Button>
        ) : (
          <span
            key={item.id}
            data-slot="comes-after-chip"
            title={`${chipTitle(item)}. ${subject} has started: what it comes after is history now.`}
            className={cn('inline-flex items-center border', CHIP)}
          >
            <ChipBody item={item} words={words} />
          </span>
        ),
      )}
      {editable && onAdd !== undefined ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Add what ${subject} comes after`}
          className="h-5.5 gap-1 rounded-sm border-dashed px-1.5 text-xs font-normal text-muted-foreground hover:text-foreground"
          disabled={busy}
          onClick={onAdd}
        >
          <PlusIcon className="size-2.75" />
          Add
        </Button>
      ) : null}
    </div>
  );
}

// ── the list ────────────────────────────────────────────────────────────────

function Note({ note, sayNone }: { readonly note: string | null; readonly sayNone: boolean }) {
  if (note === null || note.trim() === '') {
    return sayNone ? (
      <p className="ml-0.5 border-l-2 pl-4 text-xs leading-5 text-muted-foreground">No note.</p>
    ) : null;
  }
  return (
    <p className="ml-0.5 border-l-2 pl-4 text-xs leading-5 whitespace-pre-line text-muted-foreground">
      {note}
    </p>
  );
}

export interface ComesAfterListProps {
  readonly own: readonly ComesAfterItem[];
  /** What its work item comes after, which it waits on too. */
  readonly through: readonly ComesAfterItem[];
  /** Its work item's number: "through E-3, which comes after B-7". */
  readonly workItemNumber: string | null;
  /** What it still waits on, from the wire: a work item there has no change request yet. */
  readonly waitsOn: readonly PredecessorRef[];
  readonly className?: string | undefined;
}

export function ComesAfterList({
  own,
  through,
  workItemNumber,
  waitsOn,
  className,
}: ComesAfterListProps) {
  if (own.length === 0 && through.length === 0) return null;
  return (
    <ul data-slot="comes-after-list" className={cn('flex w-full flex-col gap-2', className)}>
      {own.map((item) => (
        <li key={item.id} className="flex min-w-0 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
            <ItemIcon item={item} />
            <span className="shrink-0 font-mono text-xs text-muted-foreground">
              {item.displayNumber}
            </span>
            <span className="min-w-0 truncate">{item.title}</span>
            <span className="ml-auto shrink-0 pl-2 text-xs whitespace-nowrap text-muted-foreground">
              {item.changeRequest === null ? '' : crStateWords(item.changeRequest)}
              {item.elsewhere && item.workItem !== null ? `, ${item.workItem.displayNumber}` : ''}
            </span>
          </div>
          <Note note={item.note} sayNone />
        </li>
      ))}
      {through.map((item) => {
        const none = waitsOn.some((ref) => ref.kind === 'work_item' && ref.id === item.id);
        return (
          <li key={item.id} className="flex min-w-0 flex-col gap-0.5">
            <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
              {item.workItem === null ? null : (
                <KindIcon kind={item.workItem.kind} size={13} labelled />
              )}
              <span className="shrink-0 font-mono text-xs text-muted-foreground">
                {item.displayNumber}
              </span>
              <span className="min-w-0 truncate">{item.title}</span>
              {none ? (
                <span className="ml-auto shrink-0 pl-2 text-xs whitespace-nowrap text-muted-foreground">
                  no change request yet
                </span>
              ) : null}
            </div>
            <Note note={item.note} sayNone={false} />
            {workItemNumber === null ? null : (
              <span className="text-[11px] text-muted-foreground">
                {`through ${workItemNumber}, which comes after ${item.displayNumber}`}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
