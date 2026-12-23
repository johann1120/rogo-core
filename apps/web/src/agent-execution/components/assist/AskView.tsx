'use client';

// The `assist` purpose's one view (_plans/intake-reruns-and-ask-about-intake.md, 4.8; the CR
// assistant's before it, conversation-windows-and-detail-level 4.3): every Ask, whatever it starts
// from, read from its conversation alone — the ref names the start and the window's title ("Ask
// about CR-<n>"; the window's and the dialog's own frame say it there, docked the view does). The
// base's thread, level and approval cards, and End / Start a new one beside the status line. Asking
// leaves any run alone: the Ask is its own session, takes no slot, and every act it proposes is a
// card the person approves.
//
// In a window it is named by its conversation and says so on its start's channel
// (`useAskWindowHints`), so the page's button focuses it rather than opening a second. Start a new
// one opens the person's next Ask on the same start (the server's) and follows it here.

import type { AttachmentWire } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useEffect, useState } from 'react';

import { Conversation } from '@/agent-execution/components/conversation/Conversation';
import { fetchConversation } from '@/agent-execution/components/conversation/conversationClient';
import type { ConversationViewProps } from '@/agent-execution/components/conversation/conversationViews';
import { useConversation } from '@/agent-execution/components/conversation/useConversation';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { cn } from '@/shared/lib/utils';

import { closeConversation, openAsk } from './askClient';
import { type AskRef, askRefOf, askTitle } from './askRef';
import { useAskWindowHints } from './useAskWindow';

// What an empty thread says, per kind: asking about a CR leaves its run alone.
const EMPTY = new Map([
  ['cr', 'Ask checks this CR when the conversation starts. Type /cr why to check again.'],
  ['intake', 'Ask about this intake — every act asks you first.'],
  ['work_item', 'Ask about this work item, or what to change in it — every act asks you first.'],
  ['ask', 'Ask about your work in Rogo. Type /cr why 7 to diagnose CR-7.'],
]);
export const ASK_EMPTY = 'Ask what you want to know — every act asks you first.';

export function askEmptyOf(ref: AskRef | null): string {
  return (ref === null ? undefined : EMPTY.get(ref.kind)) ?? ASK_EMPTY;
}

const BOX = new Map([
  ['dock', 'min-h-0 flex-1'],
  ['dialog', 'h-[min(70vh,40rem)]'],
  ['window', 'min-h-0 flex-1'],
]);

// The start a ref names, as the window's channel and Start a new one take it: plain Ask's with the
// customer its conversation runs under (decision 3), as its button names it.
function startOf(ref: AskRef | null, customerId: string | null) {
  if (ref === null) return null;
  return {
    kind: ref.kind,
    ...(ref.subjectId !== null && { subjectId: ref.subjectId }),
    ...(ref.kind === 'ask' && customerId !== null && { customerId }),
  };
}

export function AskView({ conversationId, placement }: ConversationViewProps) {
  const api = useBrowserApi();
  // The conversation shown: the one given, then the next one Start a new one opens.
  const [current, setCurrent] = useState(conversationId);
  const [ref, setRef] = useState<AskRef | null>(null);
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [endedHere, setEndedHere] = useState(false);
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState<readonly AttachmentWire[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    fetchConversation(api, current, controller.signal).then(
      (view) => {
        setRef(askRefOf(view.ref));
        setCustomerId(view.customerId);
      },
      (error_: unknown) => {
        if (!controller.signal.aborted) {
          setError(errorMessage(error_, 'The assistant could not be read.'));
        }
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, current]);

  const conversation = useConversation({ id: current, roleName: 'assistant' });
  const start = startOf(ref, customerId);
  useAskWindowHints(placement === 'window' ? start : null, current);
  const ended = endedHere || conversation.state === 'closed';
  const title = askTitle(ref);

  const end = (): void => {
    setBusy(true);
    closeConversation(api, current).then(
      () => {
        setEndedHere(true);
        setBusy(false);
      },
      (error_: unknown) => {
        setError(errorMessage(error_, 'It could not be ended.'));
        setBusy(false);
      },
    );
  };
  const sendWithFiles = async (
    text: string,
    priority: 'now' | 'next' | undefined,
    ids: readonly string[],
  ): Promise<void> => {
    const taken = await conversation.send(text, {
      attachmentIds: ids,
      ...(priority !== undefined && { priority }),
    });
    if (taken) setFiles((list) => list.filter((file) => !ids.includes(file.id)));
  };
  const send = (text: string, priority?: 'now' | 'next'): boolean => {
    void sendWithFiles(
      text,
      priority,
      files.map((file) => file.id),
    );
    return true;
  };
  const startNew = (): void => {
    if (start === null) return;
    setBusy(true);
    // Plain Ask runs under the customer its conversation had (decision 3, in `start`); a subject's
    // own says.
    openAsk(api, start).then(
      (view) => {
        setCurrent(view.id);
        setFiles([]);
        setEndedHere(false);
        setError(null);
        setBusy(false);
      },
      (error_: unknown) => {
        setError(errorMessage(error_, 'A new one could not be opened.'));
        setBusy(false);
      },
    );
  };

  return (
    <div className={cn('flex flex-col gap-2', placement !== 'dialog' && 'min-h-0 flex-1')}>
      {placement === 'dock' && (
        <h2 className="font-medium text-sm" data-testid="ask-title">
          {title}
        </h2>
      )}
      <Conversation
        conversation={conversation}
        roleName="Assistant"
        draftKey={`assist:${current}`}
        placement={placement}
        emptyMessage={askEmptyOf(ref)}
        className={cn('rounded-md border bg-card', BOX.get(placement))}
        error={error}
        onSend={send}
        attachments={{
          customerId,
          files,
          onAdded: (stored) => {
            setFiles((list) => [...list, stored]);
          },
          onRemove: (id) => {
            setFiles((list) => list.filter((file) => file.id !== id));
          },
        }}
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs"
            disabled={busy || (ended && start === null)}
            onClick={ended ? startNew : end}
            data-testid="ask-end"
          >
            {ended ? 'Start a new one' : 'End the conversation'}
          </Button>
        }
        {...(ended && {
          composer: (
            <Banner tone="info" variant="strip" className="border-t">
              This conversation has ended.
            </Banner>
          ),
        })}
      />
    </div>
  );
}
