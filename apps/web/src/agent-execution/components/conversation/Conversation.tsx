'use client';

// The one conversation view (_plans/mvp-rework/02-base-conversation.md, U2): every chat on the base
// looks and behaves the same — a status line saying what the model is doing about your message,
// the thread, each question batch as a `QuestionSet` in its place, each permission ask where it was
// asked, and the composer. It owns every capability chats share (_plans/conversation-windows-and-
// detail-level.md): the status line and its controls, the detail level, question sets, approvals,
// reconnecting and the pop-out; a chat turns capabilities on and adds its own pieces through the
// slots, never by replacing a part of the base, so a capability added here reaches every chat.
// Each purpose renders it through its one registered view (`conversationViews.ts`), docked, in a
// dialog or in its own window. A purpose plugs in only what is its own:
//
// - `renderItem`: its rows (target chat's proposal card), and its own events through the web's
//   purpose-event registry (`purposeEvents.ts`), which the thread renders by itself.
// - `placed`: its rows that are not in the log, each in the thread at its time (a run's ask of the
//   person); one that waits on the person is pinned at the thread's foot while out of view, like
//   an open question batch — what waits is a row of the thread, never a panel stacked beside it.
// - `aside`: beside the thread (intake's proposal panel, in 03); `below`: under it (target chat's
//   earlier proposals).
// - `composer`: replaces the composer — a notice instead (target chat's "No assistant is assigned",
//   a pop-out's "Open the form to keep talking"); null shows none.
// - `statusLine`: a slot in the base's status line, not a replacement — the purpose's own line,
//   fed from the same live state (intake's and the CR step's `ActivityLine`, with their clock, cost,
//   feed and Resume), shown in place of the base's live-state label; the base's controls and the
//   purpose's `actions` stay beside it, and no chat can take them away
//   (_plans/conversation-windows-and-detail-level.md, 2.1). `above`: rows before the thread
//   (intake's rework reason); `composerNote`: the purpose's note on the composer (intake's "The
//   proposal is submitted…").
//
// The pop-out is the base's too, by `placement` (3.2): docked and in a dialog, ⧉ in the status
// line opens the conversation in its own window straight from the click, and while it is out the
// chat is one line with Bring back in place of the thread, the composer and `below`; a blocked
// window is a strip. In a window the base announces itself (`usePopOutWindow`) and offers no ⧉. No
// view wires a pop-out of its own, so a window can never also listen as its own opener.
//
// The detail level is the base's (2.2): the person's one choice (`useDetailLevel`, Focus / Normal /
// Verbose), its control in the status line, the filter and the rows' length. A purpose says only
// how it treats tool calls (2.3): `tools: 'level'` (the default) follows the level; `'hidden'`
// hides tool calls except those selected by showTool and leaves the control out — Verbose only opens tool calls, so it would
// change nothing. `hide` leaves out a purpose's own rows (intake's answers, shown in their batch),
// never a tool call.
//
// The Composer queues on the server (⌥/Alt+Enter is `priority: 'next'`), and a stopped
// conversation keeps it: the next message re-opens it. Banners are `<Banner variant="strip">`.

import type { ReactNode } from 'react';
import { useCallback, useMemo, useState } from 'react';

import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { cn } from '@/shared/lib/utils';
import { AttachmentCustomerProvider } from '@/work-tracking/components/attachments/AttachmentCustomer';

import { ApprovalCard } from '../agent-session/ApprovalCard';
import { Composer, type ComposerAttachments } from '../agent-session/Composer';
import { DetailLevelControl } from '../agent-session/chrome';
import { type PopOut, usePopOut, usePopOutWindow } from '../agent-session/popout';
import type {
  DetailLevel,
  QuestionsItem,
  TimelineItem,
  ToolCallItem,
} from '../agent-session/projection';
import { batchIsOpen, filterForLevel } from '../agent-session/projection';
import { AgentMessage, OwnerMessage } from '../agent-session/rows';
import { type PlacedRow, Thread, type WaitingRow } from '../agent-session/Thread';
import { useDetailLevel } from '../agent-session/useDetailLevel';
import { QuestionSet } from '../interactive-session/QuestionSet';
import type { ConversationPlacement, ConversationTools } from './conversationViews';
import { HELD_PLACEHOLDER, type LiveStateKind } from './live-state';
import { ActMessage, CapturableMessage } from './MessageActions';
import { PermissionAsk } from './PermissionAsk';
import { batchAnswers, questionOf, wireAnswers, withoutFoldedAnswers } from './questions';
import type { ConversationApi } from './useConversation';

export interface ConversationProps {
  readonly conversation: ConversationApi;
  // What the agent is called in the thread: "assistant", "analyst".
  readonly roleName: string;
  // The composer's draft is kept under this key (per conversation, or per target before one).
  readonly draftKey: string;
  readonly emptyMessage?: string;
  // How the chat treats tool calls: `level` (the default) follows the person's detail level;
  // `hidden` shows only showTool matches, and no level control.
  readonly tools?: ConversationTools;
  readonly showTool?: (item: ToolCallItem) => boolean;
  // The purpose's own rows the thread leaves out (intake's answers); never a tool call.
  readonly hide?: (item: TimelineItem) => boolean;
  // A purpose's own row for an item; undefined keeps the base's.
  readonly renderItem?: (item: TimelineItem) => ReactNode | undefined;
  // The purpose's rows that are not in the log, each in the thread at its time (a run's ask of the
  // person); one with `waiting` waits on the person, and is pinned like an open question batch.
  readonly placed?: readonly ConversationPlacedRow[];
  readonly aside?: ReactNode;
  readonly above?: ReactNode;
  readonly below?: ReactNode;
  // The purpose's own line in the status line, in place of the live-state label; the base's
  // controls stay beside it.
  readonly statusLine?: ReactNode;
  // The purpose's note on the composer, said alone; undefined keeps the base's ("Parked.").
  readonly composerNote?: string | null;
  // Nothing here is for this person to write (03: a peek on a step that ended): questions and
  // permission asks read-only, no composer.
  readonly readOnly?: boolean;
  // Replaces the composer; null shows only showTool matches, undefined keeps the base's.
  readonly composer?: ReactNode;
  // What sends a message; the base's `send` otherwise. False keeps the draft.
  readonly onSend?: (text: string, priority?: 'now' | 'next') => boolean;
  readonly attachments?: ComposerAttachments;
  // An error of the purpose's own, shown where the base's would be.
  readonly error?: string | null;
  // The purpose's controls in the status line, beside the base's.
  readonly actions?: ReactNode;
  // Where the chat is shown: docked or in a dialog it offers ⧉, in a window it announces itself.
  readonly placement: ConversationPlacement;
  readonly className?: string;
}

export type { ConversationPlacement, ConversationTools } from './conversationViews';

const DOT_TONE = new Map<LiveStateKind, string>([
  ['failed', 'bg-destructive'],
  ['stalled', 'bg-destructive'],
  ['slow', 'bg-warning'],
  ['reconnecting', 'bg-warning'],
  ['waiting', 'bg-accent'],
  ['held', 'bg-accent'],
  ['parked', 'bg-muted-foreground'],
  ['ended', 'bg-success'],
  ['replied', 'bg-success'],
]);

const MOVING: ReadonlySet<LiveStateKind> = new Set(['received', 'reopening', 'working', 'slow']);

// The base's status line: the purpose's own line or the live state, and the controls beside it —
// the purpose's `actions` and the base's own.
function StatusLine({
  conversation,
  slot,
  actions,
  own,
}: {
  readonly conversation: ConversationApi;
  readonly slot: ReactNode;
  readonly actions: ReactNode;
  // The base's controls (the level); null when the chat shows none.
  readonly own: ReactNode;
}) {
  const { state, label } = conversation.liveState;
  const controlled = actions !== undefined || own !== null;
  if (slot === undefined && state === 'none' && !controlled) return null;
  let lead: ReactNode = null;
  if (slot !== undefined) {
    lead = <div className="min-w-0 flex-1">{slot}</div>;
  } else if (state !== 'none') {
    lead = (
      <>
        <span
          aria-hidden
          className={cn(
            'inline-block size-2 shrink-0 rounded-full',
            DOT_TONE.get(state) ?? 'bg-info',
            MOVING.has(state) && 'motion-safe:animate-pulse',
          )}
        />
        <span role="status" className="truncate text-muted-foreground">
          {label}
        </span>
      </>
    );
  }
  return (
    <div
      className={cn(
        'flex min-h-8 gap-2 border-b text-xs',
        // A purpose's line keeps its own padding, and may grow (its feed): the controls stay on
        // its first row.
        slot === undefined ? 'items-center px-3' : 'items-start pr-3',
      )}
      data-testid="conversation-status"
      data-state={state}
    >
      {lead}
      {controlled ? (
        <div
          className={cn('ml-auto flex shrink-0 items-center gap-2', slot !== undefined && 'py-1.5')}
          data-testid="conversation-controls"
        >
          {actions}
          {own}
        </div>
      ) : null}
    </div>
  );
}

// The thread's rows: tool calls by the level (or none), then the purpose's own leave-outs — never a
// tool call — and answers folded into their batch.
function shownItems(
  all: readonly TimelineItem[],
  tools: ConversationTools,
  level: DetailLevel,
  hide: ((item: TimelineItem) => boolean) | undefined,
  showTool: ((item: ToolCallItem) => boolean) | undefined,
): readonly TimelineItem[] {
  const byTools =
    tools === 'hidden'
      ? all.filter((item) => item.kind !== 'tool' || showTool?.(item) === true)
      : filterForLevel(all, level);
  if (hide === undefined) return withoutFoldedAnswers(byTools);
  return withoutFoldedAnswers(byTools.filter((item) => item.kind === 'tool' || !hide(item)));
}

// The pop-out by placement: the opener docked and in a dialog, the window in one — never both.
// `offered`: ⧉ is shown (an opener with a conversation); `out`: the window has it now.
function useBasePopOut(
  placement: ConversationPlacement,
  id: string | null,
): { readonly popOut: PopOut; readonly offered: boolean; readonly out: boolean } {
  const opens = placement === 'dock' || placement === 'dialog';
  const popOut = usePopOut(opens ? id : null);
  usePopOutWindow(placement === 'window' ? id : null);
  const offered = opens && id !== null;
  return { popOut, offered, out: offered && popOut.poppedOut };
}

type LevelChoice = {
  readonly value: DetailLevel;
  readonly onChange: (level: DetailLevel) => void;
} | null;

function baseControlsOf(controls: {
  readonly level: LevelChoice;
  readonly onPopOut: (() => void) | null;
}): ReactNode {
  if (controls.level === null && controls.onPopOut === null) return null;
  return <BaseControls level={controls.level} onPopOut={controls.onPopOut} />;
}

// Under the thread: the composer; for a reader, a line saying so (12 A4); nothing when read-only
// or while the conversation is in its own window.
function Footer({
  composer,
  readsOnly,
  hidden,
}: {
  readonly composer: ReactNode;
  readonly readsOnly: boolean;
  readonly hidden: boolean;
}) {
  if (hidden) return null;
  return readsOnly ? (
    <Banner tone="info" variant="strip" className="border-t" data-testid="conversation-read-only">
      You can read this conversation.
    </Banner>
  ) : (
    composer
  );
}

// The base's own controls in the status line: the person's detail level, and ⧉.
function BaseControls({
  level,
  onPopOut,
}: {
  readonly level: LevelChoice;
  readonly onPopOut: (() => void) | null;
}) {
  return (
    <>
      {level === null ? null : <DetailLevelControl value={level.value} onChange={level.onChange} />}
      {onPopOut === null ? null : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-auto px-1.5 py-0.5 text-xs"
          title="Open in another window"
          aria-label="Open in another window"
          // Straight from the click: Safari blocks a `window.open` that happens after an await.
          onClick={onPopOut}
          data-testid="conversation-popout"
        >
          ⧉
        </Button>
      )}
    </>
  );
}

// While the conversation is in its own window: one line in place of the thread, the composer and
// `below`.
function PoppedOutLine({ onBringBack }: { readonly onBringBack: () => void }) {
  return (
    <div
      className="flex min-w-0 flex-1 items-start gap-2 px-3 py-2 text-xs text-muted-foreground"
      data-testid="conversation-popped-out"
    >
      <span className="py-1">Open in another window</span>
      <Button type="button" variant="outline" size="sm" className="ml-auto" onClick={onBringBack}>
        Bring back
      </Button>
    </div>
  );
}

export function Conversation({
  conversation,
  roleName,
  draftKey,
  emptyMessage,
  tools = 'level',
  showTool,
  hide,
  renderItem,
  placed,
  aside,
  above,
  below,
  statusLine,
  composerNote,
  readOnly = false,
  composer,
  onSend,
  attachments,
  error,
  actions,
  placement,
  className,
}: ConversationProps) {
  const { projection, session } = conversation;
  // The thread names the agent as given; a sentence names it in lower case.
  const spoken = roleName.toLowerCase();
  // The person's one detail level, shared by every chat (a choice here shows in each one mounted).
  const [level, setLevel] = useDetailLevel();
  const { popOut, offered, out } = useBasePopOut(placement, conversation.id);
  const items = useMemo(
    () => shownItems(projection.items, tools, level, hide, showTool),
    [projection.items, tools, level, hide, showTool],
  );
  const answered = useMemo(() => batchAnswers(projection.items), [projection.items]);
  const asking = projection.items.some((item) => item.kind === 'questions' && batchIsOpen(item));
  // What waits on the person, oldest first: open question batches and the purpose's waiting rows.
  const waiting = useMemo(() => waitingRows(items, placed ?? []), [items, placed]);
  const live = !session.stopped && !projection.paused;
  // 12 A4: a person who may only read sees the thread and no way to write in it.
  const readsOnly = conversation.access?.write === false;
  const locked = readOnly || readsOnly;
  // Permission asks answered from this tab step aside for the thread's own row until the log says
  // they were decided (03: the CR step's panel kept this; every chat has it now).
  const [decidedHere, setDecidedHere] = useState<ReadonlySet<string>>(new Set());
  const { answerPermission } = session;
  const decide = useCallback(
    (refId: string, decision: 'allow' | 'deny'): void => {
      answerPermission(refId, decision);
      setDecidedHere((current) => new Set(current).add(refId));
    },
    [answerPermission],
  );

  const answer = async (
    batch: QuestionsItem,
    answers: Parameters<typeof wireAnswers>[1],
  ): Promise<void> => {
    await conversation.answer(batch.refId, wireAnswers(batch, answers));
  };
  const skip = async (batch: QuestionsItem, message: string): Promise<void> => {
    await conversation.answer(batch.refId, [], message);
  };

  // The base's own rows: a question set, a permission ask, an act's card, a message not sent.
  const baseRow = (item: TimelineItem): ReactNode | undefined => {
    if (item.kind === 'act')
      return <ActMessage item={item} conversationId={conversation.id} locked={locked} />;
    if (item.kind === 'questions') {
      const given = answered.get(item.refId);
      return (
        <QuestionSet
          questions={item.questions.map((q) => questionOf(q, given?.get(q.id)))}
          sent={!batchIsOpen(item)}
          disabled={session.reconnecting || locked}
          onSend={(answers) => answer(item, answers)}
          onSkip={(message) => skip(item, message)}
        />
      );
    }
    if (
      item.kind === 'permission' &&
      item.decision === null &&
      live &&
      !locked &&
      !decidedHere.has(item.refId)
    ) {
      return <PermissionAsk item={item} onDecide={decide} />;
    }
    // An act the model asked for (11): a card anyone in the room sees; whether this person may
    // click it is `/access`'s word on its tool (12 B5).
    if (item.kind === 'approval') {
      return (
        <ApprovalCard
          item={item}
          conversationId={conversation.id}
          mayDecide={conversation.access?.tools[`${item.toolset}.${item.tool}`]}
          locked={locked}
          viewer={conversation.access?.you}
        />
      );
    }
    if (item.kind === 'owner.text' && item.localId !== undefined) {
      const reason = conversation.failed.get(item.localId);
      if (reason !== undefined) {
        const localId = item.localId;
        return (
          <OwnerMessage
            item={item}
            failed={reason}
            onRetry={() => {
              void conversation.retry(localId);
            }}
          />
        );
      }
    }
    if (item.kind === 'owner.text' || item.kind === 'agent.text')
      return (
        <CapturableMessage
          conversationId={conversation.id}
          source={{ refId: item.id, seq: item.seq }}
          locked={locked || (item.kind === 'agent.text' && item.streaming)}
        >
          {item.kind === 'owner.text' ? (
            <OwnerMessage item={item} />
          ) : (
            <AgentMessage item={item} roleName={roleName} />
          )}
        </CapturableMessage>
      );
    return undefined;
  };

  const rowOf = (item: TimelineItem): ReactNode | undefined => {
    const own = renderItem?.(item);
    return own === undefined ? baseRow(item) : own;
  };

  const send =
    onSend ??
    ((text: string, priority?: 'now' | 'next'): boolean => {
      void conversation.send(text, priority === undefined ? {} : { priority });
      return true;
    });

  const shownError = error ?? conversation.error;
  const parkedNote = projection.paused ? 'Parked.' : null;
  const baseComposer = (
    <Composer
      ticketId={draftKey}
      roleName={spoken}
      onSend={send}
      answering={asking ? HELD_PLACEHOLDER : null}
      note={composerNote === undefined ? parkedNote : composerNote}
      noteAction={composerNote === undefined ? 'Your next message starts it again.' : null}
      queueOnServer
      starters
      {...(attachments !== undefined && { attachments })}
    />
  );
  // A purpose's replacement (null: none), else the base's.
  const shownComposer = composer === undefined ? baseComposer : composer;

  const controls = baseControlsOf({
    level: tools === 'level' && !out ? { value: level, onChange: setLevel } : null,
    onPopOut: offered ? popOut.open : null,
  });

  return (
    <AttachmentCustomerProvider
      customerId={attachments?.customerId ?? conversation.customerId ?? null}
    >
      <section
        aria-label={`Conversation with the ${spoken}`}
        // While out the chat is one line: the box a view sized for its thread gives way to it.
        className={cn(
          'flex h-full min-h-0 flex-col',
          className,
          out && 'h-auto max-h-none flex-none',
        )}
        data-testid="conversation"
        data-popped-out={out ? 'true' : undefined}
      >
        <StatusLine
          conversation={conversation}
          slot={statusLine}
          actions={actions}
          own={controls}
        />
        {offered && popOut.blocked && (
          <Banner tone="warning" variant="strip" data-testid="popout-blocked">
            Your browser blocked the pop-out window. The conversation is still here.
          </Banner>
        )}
        {conversation.liveState.state === 'reconnecting' && (
          <Banner tone="warning" variant="strip" data-testid="conversation-reconnecting">
            Reconnecting…
          </Banner>
        )}
        <div className="flex min-h-0 flex-1">
          {out ? (
            <PoppedOutLine onBringBack={popOut.bringBack} />
          ) : (
            <div className="flex min-w-0 flex-1 flex-col">
              {above}
              <Thread
                items={items}
                roleName={roleName}
                verbose={tools === 'level' && level === 'verbose'}
                emptyMessage={emptyMessage ?? `Ask the ${spoken} something.`}
                renderItem={rowOf}
                placed={placed}
                waiting={waiting}
              />
              {below}
            </div>
          )}
          {aside}
        </div>
        {shownError === null ? null : (
          <Banner tone="destructive" variant="strip" role="alert" className="border-t">
            {shownError}
          </Banner>
        )}
        <Footer composer={shownComposer} readsOnly={readsOnly} hidden={readOnly || out} />
      </section>
    </AttachmentCustomerProvider>
  );
}

export interface ConversationPlacedRow extends PlacedRow {
  // The one line pinned at the thread's foot while the row is out of view; absent: not waiting.
  readonly waiting?: string;
}

// The rows that wait on the person, oldest first: each open question batch (its first question)
// and each placed row that says it waits.
function waitingRows(
  items: readonly TimelineItem[],
  placed: readonly ConversationPlacedRow[],
): readonly WaitingRow[] {
  const batches = items.flatMap((item) =>
    item.kind === 'questions' && batchIsOpen(item)
      ? [{ id: item.id, ts: item.ts, label: item.questions[0]?.question ?? 'A question' }]
      : [],
  );
  const own = placed.flatMap((row) =>
    row.waiting === undefined ? [] : [{ id: row.id, ts: row.ts, label: row.waiting }],
  );
  return [...batches, ...own]
    .toSorted((a, b) => a.ts.localeCompare(b.ts))
    .map(({ id, label }) => ({ id, label }));
}
