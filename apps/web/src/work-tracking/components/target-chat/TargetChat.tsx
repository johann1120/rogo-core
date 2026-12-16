'use client';

// A conversation about a target, as any page hosts it (_plans/target-chat-and-attachments.md,
// 5.1), on the base conversation's one view (`<Conversation>`, 02-base-conversation U3): the status
// line, the thread, the composer with files, and each proposal in its place. Quiet and narrow: no
// tool calls; the form is where the person looks.
//
// - A proposal renders as the host says (`renderProposal`, a form binding's one line), or as the
//   card's full list with Accept and Dismiss. One the transcript's window no longer holds is still
//   listed under the thread (the `below` slot) while a field of it is open.
// - A file pasted, dropped or picked goes with the next message.
// - No assistant assigned: says so, links to where one is assigned, and takes no messages (the
//   `composer` slot). A host may put its own notice there instead (`composer`).
//
// It is the `target_chat` purpose's one view (_plans/conversation-windows-and-detail-level.md,
// 3.4), wherever it shows: `placement` says where, and the base owns the pop-out by it — docked or
// in a dialog, ⧉ in the status line once the conversation exists (`/conversations/<id>`, 02 U4)
// and one line with Bring back while it is out; in a window, the window's announcement and no ⧉.
// The host hands it the chat it holds: a page with the form docks it over `useTargetChat` (the
// conversation opens on the first message, so there may be no id yet); the registered view
// (`TargetChatView`) loads it by the conversation's id, with the form asked of the window that
// holds it.

import type { AttachmentWire, TargetProposalOutcome } from '@rogo/api-schemas';
import Link from 'next/link';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import {
  Conversation,
  type ConversationPlacement,
} from '@/agent-execution/components/conversation/Conversation';
import { cn } from '@/shared/lib/utils';

import { ProposalCard, type ProposalView, proposalViewOf } from './ProposalCard';
import type { TargetChatApi } from './useTargetChat';

export interface TargetChatProps {
  readonly chat: TargetChatApi;
  // Who answers, as the thread names it.
  readonly roleName?: string;
  readonly emptyMessage?: string;
  // A field's label in the card's full list; its key otherwise.
  readonly labelOf?: (field: string) => string;
  // The host's own rendering of a proposal; null or undefined keeps the card's full list.
  readonly renderProposal?: (proposal: ProposalView) => ReactNode | undefined;
  // Called with an accepted value before its decision is recorded, when the card's full list
  // is what the person accepts from: the host applies it through its own write path.
  readonly onApply?: (field: string, value: unknown) => void;
  // Replaces the composer (a window whose form is closed); undefined keeps it.
  readonly composer?: ReactNode;
  // Where the chat is shown: docked or in a dialog the base offers ⧉, in a window it announces it.
  readonly placement: ConversationPlacement;
  readonly className?: string;
}

function withoutIds(
  list: readonly AttachmentWire[],
  ids: readonly string[],
): readonly AttachmentWire[] {
  return list.filter((f) => !ids.includes(f.id));
}

// Why no chat, as the api said it: nothing assigned, or the assigned agent and how it runs.
function NoAssistant({ reason }: { readonly reason: string | null }) {
  return (
    <p className="border-t p-3 text-muted-foreground text-sm" data-testid="target-chat-none">
      {reason ?? 'No assistant is assigned.'}{' '}
      <Link href="/activities" className="text-foreground underline underline-offset-2">
        Change it in Activities
      </Link>
      .
    </p>
  );
}

export function TargetChat({
  chat,
  roleName = 'Assistant',
  emptyMessage = 'Ask about this, or paste a screenshot.',
  labelOf,
  renderProposal,
  onApply,
  composer,
  placement,
  className,
}: TargetChatProps) {
  const [files, setFiles] = useState<readonly AttachmentWire[]>([]);
  const { projection } = chat.base;

  // The conversation read's proposal, which holds decisions the window may not.
  const stored = useMemo(
    () => new Map(chat.proposals.map((p) => [p.id, proposalViewOf(p)])),
    [chat.proposals],
  );
  const inThread = new Set(
    projection.items.flatMap((item) => (item.kind === 'proposal' ? [item.proposalId] : [])),
  );
  const older = [...stored.values()].filter(
    (p) => p.status === 'pending' && !inThread.has(p.proposalId),
  );

  const { decide } = chat;
  const decideField = useCallback(
    (proposalId: string, field: string, outcome: TargetProposalOutcome, value: unknown): void => {
      if (outcome === 'dismissed') {
        void decide(proposalId, field, outcome);
        return;
      }
      onApply?.(field, value);
      void decide(proposalId, field, outcome, value);
    },
    [decide, onApply],
  );

  const proposalNode = (proposal: ProposalView): ReactNode =>
    renderProposal?.(proposal) ?? (
      <ProposalCard
        proposal={proposal}
        labelOf={labelOf}
        onDecide={(field, outcome, value) => {
          decideField(proposal.proposalId, field, outcome, value);
        }}
      />
    );

  const sendWithFiles = async (text: string, ids: readonly string[]): Promise<void> => {
    if (await chat.send(text, ids)) setFiles((list) => withoutIds(list, ids));
  };
  const send = (text: string): boolean => {
    if (chat.sending || chat.unavailable) return false;
    void sendWithFiles(
      text,
      files.map((f) => f.id),
    );
    return true;
  };

  let composerSlot: ReactNode | undefined = composer;
  if (chat.unavailable) composerSlot = <NoAssistant reason={chat.unavailableReason} />;

  return (
    <div className={cn('flex h-full min-h-0 flex-col', className)} data-testid="target-chat">
      <Conversation
        conversation={chat.base}
        roleName={roleName}
        draftKey={`target-chat:${chat.targetKey}`}
        emptyMessage={emptyMessage}
        tools="hidden"
        renderItem={(item) =>
          item.kind === 'proposal' ? proposalNode(stored.get(item.proposalId) ?? item) : undefined
        }
        below={
          older.length === 0 ? undefined : (
            <ul
              className="flex max-h-48 flex-col gap-3 overflow-y-auto border-t bg-muted p-3"
              aria-label="Earlier proposals"
            >
              {older.map((proposal) => (
                <li key={proposal.proposalId}>{proposalNode(proposal)}</li>
              ))}
            </ul>
          )
        }
        composer={composerSlot}
        onSend={send}
        error={chat.error}
        placement={placement}
        attachments={{
          customerId: chat.customerId,
          files,
          onAdded: (stored_) => {
            setFiles((list) => [...list, stored_]);
          },
          onRemove: (id) => {
            setFiles((list) => withoutIds(list, [id]));
          },
        }}
      />
    </div>
  );
}
