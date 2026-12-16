'use client';

// A headless step's run, as one conversation on the step's card
// (_plans/mvp-rework/04-join-any-session.md, "Watching a headless run";
// _plans/run-thread-as-conversation.md): its tool steps and its text as they happen, read from the
// record's `headless_run` conversation and followed on the step's session room — and, the same
// thread throughout, the person's messages and the stopped run's answers. Typing steps in: the
// composer follows the step-in (`useStepInConversation`'s mode), and nothing is swapped when the
// run parks.
//
// The thread sits in the run's one box (`RUN_BOX_CLASS`): bounded, so `Thread` follows the newest
// line until the reader scrolls up, and the step's other panels stay in view under it. Tool calls
// follow the person's one detail level, the base conversation's (its control in the status line).
//
// The thread folds to its header: the header line and the run's latest line, the choice kept per
// conversation. It opens by default, and on its own when the run parks or asks the person — what
// the run says once stopped must not be hidden.
//
// While the run asks the person (05-asking-the-person), its ask's panel is a row in the thread at the
// time it asked (the base's `placed`), like any chat's question batch: what the person says about
// it comes under it, the base pins it at the thread's foot while it is out of view, and the
// composer talks with the asking session — the base's own send; the server
// decides whether a message is taken (the ask's chat holds). The pop-out is the base's
// (`placement`): ⧉ in its status line docked, and the run's view in its own window.

import type { ReactNode } from 'react';
import { useEffect } from 'react';

import type { TimelineItem } from '@/agent-execution/components/agent-session/projection';
import { OwnerMessage } from '@/agent-execution/components/agent-session/rows';
import { Conversation } from '@/agent-execution/components/conversation/Conversation';
import type { ConversationPlacement } from '@/agent-execution/components/conversation/conversationViews';
import { Button } from '@/shared/components/ui/button';
import { useStoredString, writeStoredString } from '@/shared/hooks/useStoredString';
import { cn } from '@/shared/lib/utils';

import { RUN_BOX_CLASS } from './runBox';
import type { ComposerMode, StepInConversation } from './useStepInConversation';

// Whether the thread is folded, per conversation (`'1'` folded; nothing open).
export function collapsedKey(conversationId: string): string {
  return `rogo.run.collapsed.${conversationId}`;
}

// The run's latest line, for the folded header: what it did or said last.
export function latestLine(items: readonly TimelineItem[]): string | null {
  const last = items.at(-1);
  if (last === undefined) return null;
  switch (last.kind) {
    case 'tool': {
      return `${last.toolName} ${last.label}`.trim();
    }
    case 'agent.text':
    case 'owner.text': {
      return last.text.split('\n', 1)[0] ?? null;
    }
    default: {
      return null;
    }
  }
}

// Folded or open, remembered per conversation; opened whenever the run parks or asks.
function useCollapsed(
  conversationId: string,
  stopped: boolean,
): readonly [boolean, (next: boolean) => void] {
  const [stored, setStored] = useStoredString(collapsedKey(conversationId), 'local');
  useEffect(() => {
    if (stopped) writeStoredString(collapsedKey(conversationId), null);
  }, [stopped, conversationId]);
  const set = (next: boolean): void => {
    setStored(next ? '1' : null);
  };
  return [stored === '1' && !stopped, set] as const;
}

// The composer's note in each mode; null in a mode with no composer.
const COMPOSER_NOTE = new Map<ComposerMode, string | null>([
  ['step_in', 'Message the run — it stops at its next step and answers.'],
  ['chat', 'The run has stopped for you: ask it anything, then Continue.'],
  ['carry_on', 'This run cannot answer once stopped: what you send is what it carries on with.'],
  ['read_only', null],
]);

export interface RunAsk {
  readonly id: string;
  readonly at: string;
  readonly waiting?: string;
  readonly panel: ReactNode;
}

export function RunThread({
  run,
  roleName,
  placement,
  ask,
  boxClassName = RUN_BOX_CLASS,
}: {
  // The run's conversation and its step-in (`useStepInConversation`).
  readonly run: StepInConversation;
  // Who the agent is in the thread ("Solution architect").
  readonly roleName: string;
  // Docked on the card, or in the run's own window (the base's pop-out).
  readonly placement: ConversationPlacement;
  // The run's ask of the person: its panel, a row in the thread at `at`; `waiting` (its first
  // question) while it is open. The composer talks with the asking session.
  readonly ask?: RunAsk;
  // The open box in place of the card's bounded one (the window's full height).
  readonly boxClassName?: string;
}) {
  const { conversation, conversationId } = run;
  const { items } = conversation.projection;
  const asking = ask !== undefined;
  const [collapsed, setCollapsed] = useCollapsed(
    conversationId,
    run.state.kind === 'parked' || asking,
  );
  const latest = collapsed ? latestLine(items) : null;
  const { outbox } = run;
  // While the run asks: its ask in the thread, and the base's own send. Otherwise the step-in's
  // composer, in its mode.
  const own = asking
    ? {
        emptyMessage:
          'Ask the agent about its question: more detail, a simpler form, what it would do.',
        placed: [
          {
            id: `ask-${ask.id}`,
            ts: ask.at,
            node: ask.panel,
            ...(ask.waiting !== undefined && { waiting: ask.waiting }),
          },
        ],
      }
    : {
        emptyMessage: "Nothing yet — the run's steps show here as they happen.",
        readOnly: run.mode === 'read_only',
        composerNote: COMPOSER_NOTE.get(run.mode) ?? null,
        onSend: (text: string) => run.send(text),
      };

  // The outbox's bubble, while it waits for the run to stop (or is offered as the carry-on
  // message): the person's message, saying where it is.
  const pendingRow = (item: TimelineItem): ReactNode | undefined => {
    if (!run.pending || outbox === null || item.kind !== 'owner.text') return undefined;
    if (item.id !== outbox.localId) return undefined;
    const offered = outbox.refused !== undefined || run.mode === 'carry_on';
    return (
      <div className="flex flex-col items-end gap-1" data-testid="step-in-outbox">
        <OwnerMessage item={item} />
        <p className="text-xs text-muted-foreground">
          {offered
            ? 'The run cannot answer this: Continue carries it on with it.'
            : 'Sent when the run stops…'}
        </p>
      </div>
    );
  };

  return (
    <section
      aria-label="Run thread"
      className={cn(
        'flex flex-col overflow-hidden',
        collapsed ? 'rounded-md border bg-card' : boxClassName,
      )}
      data-testid="run-thread"
      data-collapsed={collapsed ? 'true' : undefined}
      data-mode={run.mode}
    >
      <header
        className={cn(
          'flex min-w-0 items-center gap-2 px-3 py-1.5 text-xs text-muted-foreground',
          !collapsed && 'border-b',
        )}
      >
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-auto px-1 py-0.5 text-xs"
          aria-expanded={!collapsed}
          aria-label={collapsed ? 'Open the run’s thread' : 'Fold the run’s thread'}
          onClick={() => {
            setCollapsed(!collapsed);
          }}
          data-testid="run-thread-toggle"
        >
          <span aria-hidden>{collapsed ? '▸' : '▾'}</span>
        </Button>
        <span className="shrink-0">Watching the run</span>
        <span aria-hidden>·</span>
        <span className="shrink-0">{conversation.session.connected ? 'Live' : 'Connecting…'}</span>
        {latest !== null && (
          <span className="min-w-0 truncate" data-testid="run-thread-latest">
            {latest}
          </span>
        )}
      </header>
      {collapsed ? null : (
        <Conversation
          conversation={conversation}
          roleName={roleName}
          draftKey={conversationId}
          placement={placement}
          className="min-h-0 flex-1"
          renderItem={pendingRow}
          {...own}
        />
      )}
    </section>
  );
}
