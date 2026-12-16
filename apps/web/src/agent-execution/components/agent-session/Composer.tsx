'use client';

// The one actionable element in the session, and the only raised one: a
// sticky bar with a resting shadow over the sunken thread.
//
// Three behaviours it owes the owner:
//   - **Enter sends.** Shift+Enter is a newline. ⌥/Alt+Enter queues the
//     message for after the current turn instead of steering into it.
//   - **The draft survives.** Per-ticket in localStorage, mirrored across
//     windows (and same-tab callers) by `useStoredString`, so a reload or a
//     pop-out never eats a half-written message.
//   - **It says what it will do.** While a question card is open the
//     placeholder says so: a message typed then is a normal message, HELD by
//     the server until the questions are answered or skipped (the base
//     conversation's rule, 02-base-conversation) — surfaced instead of hidden.
//
// Steer vs queue is the one deliberate two-key rule: Enter steers into the
// current turn, ⌥/Alt+Enter waits for it to finish. Queued lines are visible
// chips above the composer — editable, removable, sendable now — because a
// message you cannot see or take back is not a queue, it is a gamble. With
// `queueOnServer` (a base conversation, `useConversation`) there is no chip:
// ⌥/Alt+Enter sends at once with priority 'next', and the server queues it
// behind the turn in progress, in the thread for everyone to see.
//
// Files are opt-in (`attachments`, target chat 5.1): a file pasted or dropped on the box, or
// picked with "Attach a file", is uploaded and held in a tray above it until the host sends it
// with the next message. Without the prop the composer takes no files at all.
//
// A host whose send goes to the api (03 4.1: the retro's follow-up) returns a promise: Send waits
// on it (`sendingLabel`), the draft goes once it resolves true and stays otherwise, and a refusal
// is said on an error line under the box. The box may carry a visible `label`, the button its own
// words (`sendLabel`), and the draft its own key (`draftKey`) where there is no ticket yet.

import { ASK_STARTER_PROMPTS, type AttachmentWire, expandAskStarter } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useCallback, useId, useRef, useState } from 'react';
import { Button } from '@/shared/components/ui/button';
import { FieldHint } from '@/shared/components/ui/field';
import { Label } from '@/shared/components/ui/label';
import { Textarea } from '@/shared/components/ui/textarea';
import { useStoredString } from '@/shared/hooks/useStoredString';
import { cn } from '@/shared/lib/utils';
import { AttachmentTray } from '@/work-tracking/components/attachments/AttachmentTray';
import { usePasteDrop } from '@/work-tracking/components/attachments/usePasteDrop';

import { composerDraftKey } from './composerDraft';

interface ComposerProps {
  // The draft's key: the ticket's (or the session key) — or `draftKey` where there is none.
  readonly ticketId?: string;
  readonly draftKey?: string;
  // Returns false when the session refused the message; the draft survives. A promise: Send waits
  // on it; true lets the draft go, false keeps it, a rejection keeps it and shows why.
  readonly onSend: (text: string, priority?: 'now' | 'next') => boolean | Promise<boolean>;
  // A visible label for the box (a form's field); none in a chat.
  readonly label?: string;
  // The button's words ("Send"), and while an async send is on its way ("Sending…").
  readonly sendLabel?: string;
  readonly sendingLabel?: string;
  readonly maxLength?: number;
  // What the next Enter will do — set when a question card is open.
  readonly answering: string | null;
  // A quiet line above the box when the session has stopped. NOT a
  // replacement for the box: typing reopens the session.
  readonly note: string | null;
  // What the note says can be done about it; "Type to start it again." unless the host says
  // otherwise (null says nothing more).
  readonly noteAction?: string | null;
  // ⌥/Alt+Enter hands the message to `onSend(text, 'next')` at once instead of holding a chip
  // here: the server queues it (a base conversation).
  readonly queueOnServer?: boolean;
  readonly roleName: string;
  readonly starters?: boolean;
  // The files the next message carries. The host keeps them: it adds each stored file, removes
  // one on Remove, and empties them once the message is sent.
  readonly attachments?: ComposerAttachments | undefined;
}

export interface ComposerAttachments {
  // The customer files are stored under; null takes none.
  readonly customerId: string | null;
  readonly files: readonly AttachmentWire[];
  readonly onAdded: (stored: AttachmentWire) => void;
  readonly onRemove: (id: string) => void;
}

const DEFAULT_NOTE_ACTION = 'Type to start it again.';

export function Composer({
  ticketId,
  draftKey,
  onSend,
  label,
  sendLabel = 'Send',
  sendingLabel = 'Sending…',
  maxLength,
  answering,
  note,
  noteAction = DEFAULT_NOTE_ACTION,
  queueOnServer = false,
  roleName,
  starters = false,
  attachments,
}: ComposerProps) {
  const key = composerDraftKey(draftKey ?? ticketId ?? 'composer');
  const [draft, setDraft] = useStoredString(key, 'local');
  const text = draft ?? '';
  const [queued, setQueued] = useState<readonly string[]>([]);
  // An async send on its way, and why the last one was not taken.
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  const pickerRef = useRef<HTMLInputElement | null>(null);
  const pickerId = useId();
  const boxId = useId();
  // Called always, as hooks are; off without the prop, and its handlers bound only with it.
  const drop = usePasteDrop({
    customerId: attachments?.customerId ?? null,
    onAdded: (stored) => {
      attachments?.onAdded(stored);
    },
    disabled: attachments === undefined,
  });

  const send = useCallback(
    (priority?: 'now' | 'next'): void => {
      const trimmed = starters ? expandAskStarter(text.trim()) : text.trim();
      if (trimmed === '') return;
      // Queued: held here as a visible chip until the turn ends or the owner
      // sends it. Nothing reaches the session yet — unless the server keeps the
      // queue, in which case it goes now, marked 'next', like any message.
      if (priority === 'next' && !queueOnServer) {
        setQueued((current) => [...current, trimmed]);
        setDraft(null);
        return;
      }
      // `onSend` returns false when the session will not take it (it ended
      // between render and keypress). The draft is KEPT in that case — losing
      // what someone typed because the server changed its mind is exactly the
      // failure this plan exists to stop.
      if (sending) return;
      const sent = onSend(trimmed, priority);
      if (typeof sent === 'boolean') {
        if (sent) setDraft(null);
        return;
      }
      setSending(true);
      setError(null);
      sent
        .then(
          (taken) => {
            if (taken) setDraft(null);
          },
          (sendError: unknown) => {
            setError(errorMessage(sendError, '') || 'It was not sent.');
          },
        )
        .finally(() => {
          setSending(false);
        });
    },
    [text, onSend, setDraft, queueOnServer, sending, starters],
  );

  const dropQueued = useCallback((index: number): void => {
    setQueued((current) => current.filter((_, position) => position !== index));
  }, []);

  const sendQueued = useCallback(
    (index: number): void => {
      const entry = queued.at(index);
      if (entry === undefined) return;
      const sent = onSend(entry, 'now');
      if (typeof sent === 'boolean') {
        if (sent) dropQueued(index);
        return;
      }
      void sent.then((taken) => {
        if (taken) dropQueued(index);
      });
    },
    [queued, onSend, dropQueued],
  );

  const editQueued = useCallback(
    (index: number): void => {
      const entry = queued.at(index);
      if (entry === undefined) return;
      setDraft(entry);
      dropQueued(index);
    },
    [queued, dropQueued, setDraft],
  );

  return (
    <div
      // Sticky so it rides above the on-screen keyboard on a phone; the one
      // raised element in the session, because it is the actionable one.
      className="sticky bottom-0 flex flex-col gap-2 border-border border-t bg-card p-2 shadow-sm"
      data-testid="composer"
    >
      {note !== null && (
        <p className="text-muted-foreground text-xs" data-testid="composer-note">
          {noteAction === null ? note : `${note} ${noteAction}`}
        </p>
      )}
      {queued.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" data-testid="composer-queue">
          {queued.map((entry, index) => (
            <QueuedChip
              key={entry}
              text={entry}
              onSendNow={() => {
                sendQueued(index);
              }}
              onEdit={() => {
                editQueued(index);
              }}
              onRemove={() => {
                dropQueued(index);
              }}
            />
          ))}
        </ul>
      )}

      {attachments === undefined ? null : (
        <AttachmentTray
          files={attachments.files}
          uploads={drop.uploads}
          onRemove={attachments.onRemove}
          onDismiss={drop.dismiss}
        />
      )}

      <div
        className={cn(
          // The box takes the full width on its own row and the buttons sit beneath it: beside
          // them, in a narrow side panel, the box was left a sliver a few words wide.
          'flex flex-col gap-2',
          // A dashed outline only while a drag of files is over the box.
          drop.dragging && 'rounded-md outline-2 outline-dashed outline-accent outline-offset-2',
        )}
        {...(attachments !== undefined && drop.bind)}
      >
        {label === undefined ? null : <Label htmlFor={boxId}>{label}</Label>}
        <Textarea
          ref={areaRef}
          id={boxId}
          rows={3}
          {...(maxLength !== undefined && { maxLength })}
          // Grows with what is typed, up to a cap, then scrolls.
          className="field-sizing-content max-h-72 min-h-20 resize-none"
          placeholder={answering ?? `Message the ${roleName}…`}
          value={text}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey) return;
            event.preventDefault();
            // ⌥/Alt+Enter queues for after the turn; plain Enter steers now.
            send(event.altKey ? 'next' : 'now');
          }}
          data-testid="composer-input"
        />
        {starters && text.startsWith('/') && !text.includes(' ') && !text.includes('\n') ? (
          <div
            role="listbox"
            aria-label="Ask starter prompts"
            className="flex max-h-48 flex-col gap-1 overflow-y-auto rounded-md border bg-card p-1"
          >
            {ASK_STARTER_PROMPTS.filter((starter) => `/${starter.id}`.startsWith(text)).map(
              (starter) => (
                <Button
                  key={starter.id}
                  type="button"
                  role="option"
                  aria-selected="false"
                  variant="ghost"
                  className="h-auto justify-start gap-2 text-left"
                  onClick={() => {
                    setDraft(starter.prompt);
                    areaRef.current?.focus();
                  }}
                >
                  <span className="font-mono text-xs">/{starter.id}</span>
                  {starter.label}
                </Button>
              ),
            )}
          </div>
        ) : null}
        {error === null ? null : (
          <FieldHint tone="error" role="alert" data-testid="composer-error">
            {error}
          </FieldHint>
        )}
        <div className="flex justify-end gap-2">
          {attachments === undefined ? null : (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={attachments.customerId === null}
                onClick={() => pickerRef.current?.click()}
                data-testid="composer-attach"
              >
                Attach
              </Button>
              <input
                ref={pickerRef}
                id={pickerId}
                type="file"
                multiple
                className="sr-only"
                tabIndex={-1}
                aria-label="Attach a file"
                onChange={(event) => {
                  drop.take(event.target.files);
                  event.target.value = '';
                }}
              />
            </>
          )}
          <Button
            type="button"
            disabled={sending || text.trim() === ''}
            onClick={() => {
              send('now');
            }}
            data-testid="composer-send"
          >
            {sending ? sendingLabel : sendLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

// One queued message. Its own component so the three handlers sit at the call
// site rather than four closures deep inside a map inside a render.
function QueuedChip({
  text,
  onSendNow,
  onEdit,
  onRemove,
}: {
  readonly text: string;
  readonly onSendNow: () => void;
  readonly onEdit: () => void;
  readonly onRemove: () => void;
}) {
  return (
    <li
      className="flex items-center gap-1 rounded border border-border bg-muted px-2 py-1 text-xs"
      data-testid="queued-message"
    >
      <span className="max-w-60 truncate">{text}</span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-auto p-0 text-xs hover:bg-transparent"
        title="Send now"
        onClick={onSendNow}
        data-testid="queued-send-now"
      >
        now
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-auto p-0 text-xs hover:bg-transparent"
        title="Put it back in the box"
        onClick={onEdit}
        data-testid="queued-edit"
      >
        edit
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-auto p-0 text-xs hover:bg-transparent"
        title="Remove"
        onClick={onRemove}
        data-testid="queued-remove"
      >
        ✕
      </Button>
    </li>
  );
}
