'use client';

// The scrolling conversation. Two jobs beyond rendering rows:
//
//   - **Stick to the bottom, but let go.** New content follows the bottom
//     while you are there and stops the instant you scroll up to read —
//     measured with a scroll listener rather than `overflow-anchor`, which
//     Safari does not implement.
//   - **Prompt on top, reply beneath.** On send, the new owner bubble scrolls
//     to the TOP of the viewport and the reply grows under it (the pattern
//     ChatGPT settled on), so the eye stays where the answer appears instead
//     of chasing the bottom of the page. A thin rail connects the pair.
//
// A host's rows that are not in the log (a run's ask of the person, read from its ticket) sit in
// the thread at their time (`placed`), so what the person says about them comes under them. A row
// that waits on the person (`waiting`: an open question batch, an open ask) is pinned as one line
// at the foot of the thread while it is out of view, with Answer to scroll back to it — no second
// scroller, and nothing waiting is ever out of sight. The pin and the jump to the newest line sit
// under the scroller, never over it, so neither covers a row someone is answering.

import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Pill } from '@/shared/components/ui/pill';
import { cn } from '@/shared/lib/utils';

import { ApprovalRow } from './ApprovalCard';
import type { TimelineItem } from './projection';
import {
  AgentMessage,
  DeliverableMarker,
  OwnerAnswerMessage,
  OwnerMessage,
  PermissionRow,
  ProposalRow,
  PurposeEventRow,
  QuestionsRow,
  SystemRow,
  ToolCall,
} from './rows';

// How close to the bottom still counts as "at the bottom".
const STICK_PX = 48;

interface ThreadProps {
  readonly items: readonly TimelineItem[];
  readonly roleName: string;
  readonly verbose: boolean;
  readonly emptyMessage: string;
  // A host's own rendering of an item, in its place in the thread — intake and
  // the session panels put a question batch here as a `QuestionSet`. Returning
  // undefined keeps the thread's own row for that item. (To leave an item out,
  // filter `items`; a row that renders nothing still takes its gap.)
  readonly renderItem?: ((item: TimelineItem) => ReactNode | undefined) | undefined;
  // A host's rows that are not in the log, each after the log's rows up to its time.
  readonly placed?: readonly PlacedRow[] | undefined;
  // The rows that wait on the person, oldest first, by row id (an item's or a placed row's): the
  // first, while out of view, is pinned at the foot with its label.
  readonly waiting?: readonly WaitingRow[] | undefined;
}

export interface PlacedRow {
  readonly id: string;
  // ISO time it happened: it sits after every log row up to then.
  readonly ts: string;
  readonly node: ReactNode;
}

export interface WaitingRow {
  readonly id: string;
  readonly label: string;
}

// The log's rows in their order, and the host's placed rows each after the last item up to its time.
type Entry =
  | { readonly kind: 'item'; readonly item: TimelineItem; readonly index: number }
  | { readonly kind: 'placed'; readonly row: PlacedRow };

export function entriesOf(
  items: readonly TimelineItem[],
  placed: readonly PlacedRow[],
): readonly Entry[] {
  // Each placed row after the last item up to its time (-1: before them all).
  const after = new Map<number, PlacedRow[]>();
  for (const row of placed.toSorted((x, y) => x.ts.localeCompare(y.ts))) {
    const at = items.findLastIndex((item) => item.ts <= row.ts);
    after.set(at, [...(after.get(at) ?? []), row]);
  }
  const placedAfter = (at: number): Entry[] =>
    (after.get(at) ?? []).map((row) => ({ kind: 'placed', row }));
  return [
    ...placedAfter(-1),
    ...items.flatMap((item, index): Entry[] => [
      { kind: 'item', item, index },
      ...placedAfter(index),
    ]),
  ];
}

const NO_PLACED: readonly PlacedRow[] = [];
const NO_WAITING: readonly WaitingRow[] = [];

export function Thread({
  items,
  roleName,
  verbose,
  emptyMessage,
  renderItem,
  placed = NO_PLACED,
  waiting = NO_WAITING,
}: ThreadProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const entries = entriesOf(items, placed);
  const pinned = usePinned(scrollRef, waiting[0]?.id ?? null);
  const pin = pinned ? waiting[0] : undefined;
  const [flashed, setFlashed] = useState<string | null>(null);
  const answer = (id: string): void => {
    const row = scrollRef.current?.querySelector(`[data-item-id="${cssEscape(id)}"]`);
    if (!(row instanceof HTMLElement)) return;
    row.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setFlashed(id);
    globalThis.setTimeout(() => {
      setFlashed((current) => (current === id ? null : current));
    }, 1200);
  };
  const [stuck, setStuck] = useState(true);
  // How many items have been "seen". Only matters while not stuck — `unread`
  // below is exactly what has landed since the reader scrolled away.
  const [seenCount, setSeenCount] = useState(items.length);
  const unread = stuck ? 0 : items.length - seenCount;
  // Text grew under the reader while they read above it (a streaming reply adds no row): says so,
  // like `unread`, until they are back at the bottom.
  const [grewBelow, setGrewBelow] = useState(false);

  // The id of the owner turn that opened the current exchange, so the reply
  // streams UNDER it rather than pushing it off the top of the viewport. A
  // NEW owner turn re-pins the view — decided here, during render, by
  // comparing against the previous one (the sanctioned way to adjust state in
  // response to a prop change); the effect below only moves the scrollbar.
  const [lastOwnerId, setLastOwnerId] = useState<string | null>(null);
  const newestOwnerId = items.findLast((item) => isOwnerTurn(item))?.id ?? null;
  if (newestOwnerId !== null && newestOwnerId !== lastOwnerId) {
    setLastOwnerId(newestOwnerId);
    setStuck(true);
    setSeenCount(items.length);
  }

  // Which owner id the DOM has already been scrolled to, so a reply growing
  // under the SAME pinned turn falls through to the normal bottom-follow
  // below instead of re-pinning on every new row.
  const pinnedIdRef = useRef<string | null>(null);

  // Follow the bottom only while the reader is there.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `placed` is a trigger — a placed row arriving (a run's ask) is followed like a new item
  useEffect(() => {
    const node = scrollRef.current;
    if (node === null || items.length === 0) return;

    // Turn pairing: a NEW owner turn pins itself to the top of the viewport.
    // Everything after it is that turn's reply and follows the bottom
    // normally — so a long answer scrolls while its prompt stays in view.
    if (lastOwnerId !== null && lastOwnerId !== pinnedIdRef.current) {
      pinnedIdRef.current = lastOwnerId;
      const row = node.querySelector(`[data-item-id="${cssEscape(lastOwnerId)}"]`);
      if (row instanceof HTMLElement) {
        node.scrollTop = row.offsetTop - node.offsetTop;
        return;
      }
    }

    if (stuck) node.scrollTop = node.scrollHeight;
    else if (node.scrollHeight - node.scrollTop - node.clientHeight > STICK_PX) setGrewBelow(true);
  }, [items, placed, stuck, lastOwnerId]);

  // A row that starts waiting is brought into view once, at the top, so the person sees what is
  // asked before the chat under it; after that the pin keeps it in reach.
  const shownWaiting = useRef<string | null>(null);
  const firstWaiting = waiting[0]?.id ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `entries.length` is a trigger — the row may arrive after the id does
  useEffect(() => {
    const node = scrollRef.current;
    if (firstWaiting === null || node === null || shownWaiting.current === firstWaiting) return;
    const row = node.querySelector(`[data-item-id="${cssEscape(firstWaiting)}"]`);
    if (!(row instanceof HTMLElement)) return;
    shownWaiting.current = firstWaiting;
    node.scrollTop = row.offsetTop - node.offsetTop - 12;
    setStuck(false);
  }, [firstWaiting, entries.length]);

  const onScroll = (): void => {
    const node = scrollRef.current;
    if (node === null) return;
    const atBottom = node.scrollHeight - node.scrollTop - node.clientHeight <= STICK_PX;
    setStuck(atBottom);
    if (atBottom) setGrewBelow(false);
    // At the bottom, or just leaving it: whatever is on screen counts as seen.
    if (atBottom || stuck) setSeenCount(items.length);
  };

  const jumpToBottom = (): void => {
    const node = scrollRef.current;
    if (node === null) return;
    node.scrollTop = node.scrollHeight;
    setStuck(true);
    setGrewBelow(false);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        // `log` is the live region for an append-only transcript: assistive
        // tech announces new rows without focus ever moving on its own.
        role="log"
        aria-label={`Conversation with the ${roleName}`}
        aria-live="polite"
        className="relative flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto bg-muted p-3"
        data-testid="session-thread"
      >
        {entries.length === 0 ? (
          <p className="m-auto text-center text-muted-foreground text-sm">{emptyMessage}</p>
        ) : (
          entries.map((entry) =>
            entry.kind === 'placed' ? (
              <div
                key={entry.row.id}
                data-item-id={entry.row.id}
                className={cn(
                  'scroll-mt-3 rounded-lg',
                  flashed === entry.row.id && 'ring-2 ring-accent',
                )}
              >
                {entry.row.node}
              </div>
            ) : (
              <div
                key={entry.item.id}
                data-item-id={entry.item.id}
                // A thin left rail on everything the agent produced in reply to
                // the owner turn above it — the pair reads as one exchange.
                className={cn(
                  'scroll-mt-3 rounded-lg',
                  repliesToOwner(items, entry.index) && 'border-primary/20 border-l-2 pl-3',
                  flashed === entry.item.id && 'ring-2 ring-accent',
                )}
              >
                <HostOrOwnRow
                  item={entry.item}
                  roleName={roleName}
                  verbose={verbose}
                  renderItem={renderItem}
                />
              </div>
            ),
          )
        )}
      </div>

      {(unread > 0 || grewBelow) && (
        <div className="flex justify-center border-t bg-muted py-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shadow-sm"
            onClick={jumpToBottom}
            data-testid="thread-jump"
          >
            {jumpLabel(unread)}
          </Button>
        </div>
      )}

      {pin !== undefined && (
        <div
          className="flex shrink-0 items-center gap-2 border-info/40 border-t bg-card px-3 py-2 text-[13px]"
          data-testid="thread-waiting"
        >
          <Pill className="shrink-0 bg-info/15 text-info">Waiting for you</Pill>
          <span className="min-w-0 truncate">{pin.label}</span>
          <Button
            type="button"
            size="sm"
            className="ml-auto shrink-0"
            onClick={() => {
              answer(pin.id);
            }}
            data-testid="thread-waiting-answer"
          >
            Answer
          </Button>
        </div>
      )}
    </div>
  );
}

function jumpLabel(unread: number): string {
  if (unread === 0) return 'More below ↓';
  return unread === 1 ? '1 new message ↓' : `${String(unread)} new ↓`;
}

// Whether the row waiting on the person is out of the thread's view (and so pinned at its foot).
// Without an IntersectionObserver (jsdom) nothing is pinned.
function usePinned(scrollRef: RefObject<HTMLDivElement | null>, id: string | null): boolean {
  const [out, setOut] = useState(false);
  useEffect(() => {
    const root = scrollRef.current;
    if (id === null || root === null || typeof IntersectionObserver === 'undefined') {
      setOut(false);
      return;
    }
    const row = root.querySelector(`[data-item-id="${cssEscape(id)}"]`);
    if (row === null) {
      setOut(false);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        setOut(entry !== undefined && !entry.isIntersecting);
      },
      { root, threshold: 0.15 },
    );
    observer.observe(row);
    return () => {
      observer.disconnect();
    };
  }, [scrollRef, id]);
  return out;
}

// True when this row is part of the agent's reply to an owner turn earlier in
// the SAME turnId — the rail marks the reply, never the prompt.
function repliesToOwner(items: readonly TimelineItem[], index: number): boolean {
  const item = items.at(index);
  if (item === undefined || isOwnerTurn(item)) return false;
  return items
    .slice(0, index)
    .some((earlier) => isOwnerTurn(earlier) && earlier.turnId === item.turnId);
}

function isOwnerTurn(item: TimelineItem): boolean {
  return item.kind === 'owner.text' || item.kind === 'owner.answer';
}

// `CSS.escape` is not in jsdom and not worth a polyfill for an id we minted
// ourselves — quote-escaping is the whole exposure in an attribute selector.
function cssEscape(value: string): string {
  return value.replaceAll(/["\\]/g, String.raw`\$&`);
}

function HostOrOwnRow({
  item,
  roleName,
  verbose,
  renderItem,
}: {
  readonly item: TimelineItem;
  readonly roleName: string;
  readonly verbose: boolean;
  readonly renderItem: ThreadProps['renderItem'];
}) {
  const hosted = renderItem?.(item);
  return hosted === undefined ? <Row item={item} roleName={roleName} verbose={verbose} /> : hosted;
}

function Row({
  item,
  roleName,
  verbose,
}: {
  readonly item: TimelineItem;
  readonly roleName: string;
  readonly verbose: boolean;
}) {
  switch (item.kind) {
    case 'owner.text': {
      return <OwnerMessage item={item} />;
    }
    case 'owner.answer': {
      return <OwnerAnswerMessage item={item} />;
    }
    case 'agent.text': {
      return <AgentMessage item={item} roleName={roleName} />;
    }
    case 'questions': {
      return <QuestionsRow item={item} />;
    }
    case 'permission': {
      return <PermissionRow item={item} />;
    }
    case 'approval': {
      return <ApprovalRow item={item} />;
    }
    case 'act': {
      return <p className="text-sm text-muted-foreground">{item.summary}</p>;
    }
    case 'tool': {
      return <ToolCall item={item} verbose={verbose} />;
    }
    case 'system': {
      return <SystemRow item={item} />;
    }
    case 'deliverable': {
      return <DeliverableMarker item={item} />;
    }
    case 'proposal': {
      return <ProposalRow item={item} />;
    }
    case 'purpose': {
      return <PurposeEventRow item={item} roleName={roleName} />;
    }
  }
}
