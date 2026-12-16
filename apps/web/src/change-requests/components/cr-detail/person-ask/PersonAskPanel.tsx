'use client';

// A run's ask of the person, on the CR page and in the step-in chat
// (_plans/mvp-rework/05-asking-the-person.md, "Web"): each item with the run's reason — a
// question's options with the recommended one marked, a task's steps as code blocks and what it
// is for — answered together with the shared question set (a task's Done / Couldn't do it, with a
// note). An item the judge did not check carries a warning; one the run asked over the judge's
// objection shows the judge's reason and the run's reply. "Talk about it" docks the run's view on
// the asking session (`PersonAskStep`), which shows this panel as a row of the run's thread — docked
// and in the run's own window (`RunView`) — only where that session can be resumed; otherwise the
// panel says why. In the thread the set's own "Waiting for you" says it waits, so the line saying
// the agent stopped shows only on its own.

import type {
  PersonAskAnswerItem,
  PersonAskChatRefusal,
  PersonAskShownItem,
  PersonAskView,
} from '@rogo/api-schemas';

import {
  QuestionSet,
  type QuestionSetAnswer,
  type QuestionSetQuestion,
} from '@/agent-execution/components/interactive-session/QuestionSet';
import { Button } from '@/shared/components/ui/button';

// A task's two fixed options (the api's `done` / `not_done`).
const DONE = 'done';
const NOT_DONE = 'not_done';

const CHAT_REFUSAL: Record<PersonAskChatRefusal, string> = {
  look_only:
    'The run looked at a copy of the worktree, so there is no session to talk to: answer here, and the step goes on fresh with your answers.',
  no_session:
    'The run left no session to talk to: answer here, and the step goes on fresh with your answers.',
  not_headless: 'This run cannot be talked to: answer here.',
};

export function PersonAskPanel({
  ask,
  onSend,
  disabled = false,
  onTalk,
}: {
  readonly ask: PersonAskView;
  readonly onSend: (answers: readonly PersonAskAnswerItem[]) => Promise<void>;
  readonly disabled?: boolean;
  // Opens the run's view on the asking session; absent inside that view, where the person is
  // already talking about it.
  readonly onTalk?: (conversationId: string) => void;
}) {
  const open = ask.ticketStatus === 'pending' && ask.answers === null;
  const conversationId = ask.chat.available ? ask.chat.conversationId : null;
  return (
    <div className="flex flex-col gap-2" data-testid="person-ask-panel" data-ask-id={ask.id}>
      {open && onTalk === undefined ? null : (
        <p className="text-xs text-muted-foreground">
          {open
            ? 'The agent stopped to ask you. The step goes on once you answer.'
            : 'The agent asked you; your answers went back to it.'}
        </p>
      )}
      <QuestionSet
        questions={ask.items.map((shown) => questionOf(shown, ask))}
        sent={!open}
        disabled={disabled || !open}
        onSend={async (answers) => {
          await onSend(answersOf(ask.items, answers));
        }}
      />
      {open && onTalk !== undefined && (
        <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="person-ask-talk">
          {conversationId === null ? (
            <span className="text-muted-foreground" data-testid="person-ask-no-chat">
              {CHAT_REFUSAL[ask.chat.available ? 'no_session' : ask.chat.reason]}
            </span>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  onTalk(conversationId);
                }}
                data-testid="person-ask-talk-button"
              >
                Talk about it
              </Button>
              <span className="text-muted-foreground">
                Ask the agent for more detail or a simpler form; it answers in the same session.
              </span>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// One item as the shared question set shows it.
function questionOf(shown: PersonAskShownItem, ask: PersonAskView): QuestionSetQuestion {
  const marks = {
    ...(shown.mark === 'not_checked' && { notChecked: true }),
    ...(shown.mark === 'overruled' && {
      overruled: { judge: shown.judgeReason ?? '', reply: shown.reply ?? '' },
    }),
  };
  const answer = ask.answers?.find((a) => a.itemId === shown.item.id)?.answer ?? null;
  const { item } = shown;
  if (item.kind === 'task') {
    return {
      id: item.id,
      kind: 'task',
      question: item.task,
      why: item.purpose,
      steps: item.steps,
      expect: item.expect,
      location: item.location ?? null,
      options: [
        { id: DONE, label: 'Done', detail: item.expect },
        { id: NOT_DONE, label: 'Couldn’t do it', detail: 'Say why in the note.' },
      ],
      marks,
      answer:
        answer === null || !('done' in answer)
          ? null
          : {
              optionId: answer.done ? DONE : NOT_DONE,
              ...(answer.note !== undefined && { text: answer.note }),
            },
    };
  }
  return {
    id: item.id,
    kind: 'question',
    question: item.question,
    why: item.why,
    affects: item.affects,
    location: item.location ?? null,
    ...(item.context !== undefined && { context: item.context }),
    options: item.options.map((o) => ({
      id: o.id,
      label: o.label,
      detail: o.detail,
      ...(o.recommended === true && { recommended: true }),
      ...(o.reason !== undefined && { reason: o.reason }),
    })),
    marks,
    answer: answer === null || 'done' in answer ? null : answer,
  };
}

// The question set's answers, as the api takes them. A task needs Done or Couldn't do it; not
// done needs a note.
function answersOf(
  items: readonly PersonAskShownItem[],
  answers: readonly QuestionSetAnswer[],
): PersonAskAnswerItem[] {
  return items.map(({ item }) => {
    const said = answers.find((a) => a.questionId === item.id);
    if (said === undefined)
      throw new Error(`Answer “${item.kind === 'task' ? item.task : item.question}” first.`);
    if (item.kind === 'task') return { itemId: item.id, answer: taskAnswer(item.task, said) };
    if (said.optionId !== undefined)
      return { itemId: item.id, answer: { optionId: said.optionId } };
    if (said.text !== undefined) return { itemId: item.id, answer: { text: said.text } };
    return { itemId: item.id, answer: { useRecommendation: true } };
  });
}

function taskAnswer(task: string, said: QuestionSetAnswer): PersonAskAnswerItem['answer'] {
  const note = said.text?.trim() ?? '';
  if (said.optionId === DONE) return { done: true, ...(note !== '' && { note }) };
  if (said.optionId === NOT_DONE) {
    if (note === '') throw new Error(`Say why you couldn’t do “${task}” in its note.`);
    return { done: false, note };
  }
  throw new Error(`Pick Done or Couldn’t do it for “${task}”.`);
}
