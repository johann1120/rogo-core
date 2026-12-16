'use client';

// A retrospective's follow-up questions (_plans/cr-retro/run-retrospective-service.md, 7.3): every
// question asked in it, a person's and a bot's, with its answer, in order; and a composer. A
// person's question is told in the retrospective's conversation, and its answer streams in from
// that session (`run-analysis:<conversationId>`) until it is stored. A conversation answer is not
// checked for citations; a bot's is.
//
// On the base conversation (_plans/mvp-rework/03-move-chats-onto-base.md, 4.2): the records stay
// what is shown — this is the run conversation's own view, not a thread. A streaming answer is the
// text of the turns the server said were its question's (`turn.owner`, `turn-owners.ts`), so it
// shows under its own follow-up only, after a reload too; each live answer follows its
// conversation (the tab's counted subscription: one room per conversation). The question box is
// the shared `Composer`, queued on the server: a question asked while one is answered waits its
// turn there.

import type { RetrospectiveFollowUpWire } from '@rogo/api-schemas';
import { useMemo } from 'react';

import { Composer } from '@/agent-execution/components/agent-session/Composer';
import { useConversation } from '@/agent-execution/components/conversation/useConversation';
import { AGENT_VOICE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { answersByOwner } from './turn-owners';

const QUESTION_MAX = 4000;

// The answer of a question being answered now, as its session writes it.
function LiveAnswer({
  conversationId,
  analysisId,
}: {
  readonly conversationId: string;
  readonly analysisId: string;
}) {
  const { session } = useConversation({
    id: conversationId,
    sessionKey: `run-analysis:${conversationId}`,
    roleName: 'analyst',
  });
  const { events } = session;
  const text = useMemo(() => answersByOwner(events).get(analysisId) ?? '', [events, analysisId]);
  return (
    <p
      className={cn('whitespace-pre-wrap text-sm', text !== '' && AGENT_VOICE)}
      aria-live="polite"
      data-testid="live-answer"
    >
      {text === '' ? <span className="text-muted-foreground">Answering…</span> : text}
    </p>
  );
}

function Answer({ followUp }: { readonly followUp: RetrospectiveFollowUpWire }) {
  if (followUp.state === 'answered') {
    return <p className={cn('whitespace-pre-wrap text-sm', AGENT_VOICE)}>{followUp.answer}</p>;
  }
  if (followUp.state === 'queued' || followUp.state === 'running') {
    return followUp.conversationId === null ? (
      <p className="text-sm text-muted-foreground">Answering…</p>
    ) : (
      <LiveAnswer conversationId={followUp.conversationId} analysisId={followUp.analysisId} />
    );
  }
  return (
    <p className="text-sm text-destructive">
      No answer{followUp.error === null ? '.' : `: ${followUp.error}`}
    </p>
  );
}

export function FollowUpThread({
  retrospectiveId,
  followUps,
  ask,
}: {
  // Where the unsent question is kept: there may be no conversation yet.
  readonly retrospectiveId: string;
  readonly followUps: readonly RetrospectiveFollowUpWire[];
  // Asks the question; resolves once the api has taken it.
  readonly ask: (question: string) => Promise<void>;
}) {
  return (
    <section aria-label="Follow-up questions" className="flex flex-col gap-3">
      <h3 className="text-sm font-semibold">Follow-up questions</h3>
      {followUps.length > 0 && (
        <ol className="flex flex-col gap-3">
          {followUps.map((f) => (
            <li
              key={f.seq}
              className="flex flex-col gap-1 rounded-md border p-3"
              data-testid="follow-up"
            >
              <div className="text-xs text-muted-foreground">
                {f.askedBy.kind === 'system' ? 'A bot' : f.askedBy.id} asked
                {f.citationsChecked ? '' : ' · answered in conversation, citations not checked'}
              </div>
              <p className="text-sm font-medium">{f.question}</p>
              <Answer followUp={f} />
            </li>
          ))}
        </ol>
      )}
      <Composer
        draftKey={`retro:${retrospectiveId}`}
        label="Ask about this retrospective"
        sendLabel="Ask"
        sendingLabel="Asking…"
        maxLength={QUESTION_MAX}
        roleName="analyst"
        answering={null}
        note={null}
        queueOnServer
        onSend={(question) => ask(question).then(() => true)}
      />
    </section>
  );
}
