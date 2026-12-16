'use client';

// A copy of a running headless step (_plans/mvp-rework/04-join-any-session.md, "Ask a copy"): the
// copy's own conversation — a fork of the run's session, its first answer saying where the run is
// and what it is unsure of — and, while the run runs, "Send it a note": the run takes the note at
// its next boundary, and its thread shows it as it lands. The run itself is never stopped. Close
// ends the copy.
//
// The body of the copy's one view (`RunCopyView`, which reads what it shows), docked under the
// run's thread or in its own window (`placement`: the pop-out is the base's). A closed copy keeps
// its thread to read, and nothing more to send.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { useId, useState } from 'react';

import { Conversation } from '@/agent-execution/components/conversation/Conversation';
import type { ConversationPlacement } from '@/agent-execution/components/conversation/conversationViews';
import { useConversation } from '@/agent-execution/components/conversation/useConversation';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Field, FieldHint } from '@/shared/components/ui/field';
import { Label } from '@/shared/components/ui/label';
import { Textarea } from '@/shared/components/ui/textarea';
import { cn } from '@/shared/lib/utils';

import { runCopyKey } from '../../../lib/stepInClient';

export interface RunCopyPanelProps {
  // The copy's own conversation.
  readonly conversationId: string;
  // Who the run is ("Solution architect").
  readonly roleName: string;
  // The run still runs: a note can reach it.
  readonly runRunning: boolean;
  // The copy was closed: its thread stays to read.
  readonly closed?: boolean;
  readonly placement: ConversationPlacement;
  readonly onNote: (text: string) => Promise<void>;
  readonly onClose: () => Promise<void>;
}

export function RunCopyPanel({
  conversationId,
  roleName,
  runRunning,
  closed = false,
  placement,
  onNote,
  onClose,
}: RunCopyPanelProps) {
  const conversation = useConversation({
    id: conversationId,
    sessionKey: runCopyKey(conversationId),
    roleName: `copy of the ${roleName.toLowerCase()}`,
  });
  const [closeError, setCloseError] = useState<string | null>(null);
  const inWindow = placement === 'window';
  return (
    <section
      aria-label="Copy of the run"
      className={cn(
        'flex flex-col gap-3 rounded-md border bg-card p-3',
        inWindow && 'min-h-0 flex-1',
      )}
      data-testid="run-copy-panel"
    >
      <header className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {closed
            ? 'A copy of the run, closed.'
            : 'A copy of the run — the run goes on without it.'}
        </span>
        {closed ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setCloseError(null);
              onClose().catch((error_: unknown) => {
                setCloseError(errorMessage(error_, 'The copy was not closed'));
              });
            }}
          >
            Close the copy
          </Button>
        )}
      </header>
      {closeError === null ? null : (
        <Banner tone="destructive" role="alert">
          {closeError}
        </Banner>
      )}
      <Conversation
        conversation={conversation}
        roleName={`Copy of the ${roleName.toLowerCase()}`}
        draftKey={conversationId}
        placement={placement}
        emptyMessage="The copy is reading where the run is…"
        readOnly={closed}
        className={inWindow ? 'min-h-0 flex-1' : 'max-h-96 min-h-48'}
      />
      {closed ? null : <NoteForm runRunning={runRunning} onNote={onNote} />}
    </section>
  );
}

function NoteForm({
  runRunning,
  onNote,
}: {
  readonly runRunning: boolean;
  readonly onNote: (text: string) => Promise<void>;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!runRunning) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="run-copy-ended">
        The run has ended: notes have nowhere to go. The copy stays to talk with.
      </p>
    );
  }
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim() === '') return;
        setSending(true);
        setError(null);
        onNote(text.trim()).then(
          () => {
            setText('');
            setSent(true);
            setSending(false);
          },
          (error_: unknown) => {
            setError(errorMessage(error_, 'The note was not sent'));
            setSending(false);
          },
        );
      }}
    >
      <Field>
        <Label htmlFor={id}>Send the run a note</Label>
        <Textarea
          id={id}
          rows={2}
          value={text}
          disabled={sending}
          onChange={(event) => {
            setText(event.target.value);
            setSent(false);
          }}
        />
        <FieldHint>The run reads it at its next tool boundary; nothing stops it.</FieldHint>
      </Field>
      {error === null ? null : (
        <Banner tone="destructive" role="alert">
          {error}
        </Banner>
      )}
      <div className="flex items-center justify-end gap-2">
        {sent && (
          <span role="status" className="text-xs text-success">
            Sent.
          </span>
        )}
        <Button type="submit" size="sm" variant="outline" disabled={sending || text.trim() === ''}>
          Send it a note
        </Button>
      </div>
    </form>
  );
}
