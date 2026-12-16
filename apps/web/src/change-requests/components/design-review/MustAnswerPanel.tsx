'use client';

// The blocking questions (req §21): at most three, chosen deterministically by
// the server, and approval is blocked until every one of them is answered.
//
// They gate APPROVAL only. A reviewer may send the design back without doing
// the author's homework first — that is the whole point of a revise verdict —
// so `canRevise` never consults this panel.
//
// Each question shows the assumption it resolves, because "answer this" with
// no context is how a reviewer guesses. An answered question collapses to one
// line with an Edit affordance: the same visual grammar as the intake
// question card, without its socket.

import { useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Field } from '@/shared/components/ui/field';
import { Label } from '@/shared/components/ui/label';
import { Textarea } from '@/shared/components/ui/textarea';

import type { MustAnswerQuestion } from './reviewTypes';

export interface MustAnswerPanelProps {
  readonly questions: readonly MustAnswerQuestion[];
  // Local-first answers, keyed by question id (the reducer's `answers`).
  readonly answers: Readonly<Record<string, string>>;
  readonly onAnswer: (questionId: string, text: string) => void;
}

export function MustAnswerPanel({ questions, answers, onAnswer }: MustAnswerPanelProps) {
  if (questions.length === 0) return null;
  const outstanding = questions.filter((question) => answerOf(answers, question) === '').length;
  return (
    <section
      aria-label="Questions that block approval"
      data-testid="must-answer"
      className="flex flex-col gap-3 rounded-lg border border-info/30 bg-info/10 p-4"
    >
      <header className="flex flex-wrap items-baseline gap-2">
        <h2 className="text-base font-semibold">Before you can approve</h2>
        <p className="text-xs text-muted-foreground">
          {outstanding === 0
            ? 'All answered — the approve verbs are unlocked.'
            : `${String(outstanding)} unanswered. Approval stays blocked until they are.`}
        </p>
      </header>
      {questions.map((question) => (
        <QuestionRow
          key={question.id}
          question={question}
          answer={answerOf(answers, question)}
          onAnswer={(text) => {
            onAnswer(question.id, text);
          }}
        />
      ))}
    </section>
  );
}

function QuestionRow({
  question,
  answer,
  onAnswer,
}: {
  readonly question: MustAnswerQuestion;
  readonly answer: string;
  readonly onAnswer: (text: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(answer);
  const fieldId = `must-answer-${question.id}`;

  if (answer !== '' && !editing) {
    return (
      <div className="flex flex-wrap items-baseline gap-2 rounded-md border bg-card p-3">
        <p className="min-w-0 flex-1 text-sm">
          <span className="text-muted-foreground">{question.question} </span>
          <span className="font-medium">{answer}</span>
        </p>
        <Button
          type="button"
          variant="ghost"
          className="h-auto p-0 text-xs"
          data-testid={`must-answer-edit-${question.id}`}
          onClick={() => {
            setDraft(answer);
            setEditing(true);
          }}
        >
          Edit
        </Button>
      </div>
    );
  }

  return (
    <Field className="rounded-md border bg-card p-3">
      <Label htmlFor={fieldId}>{question.question}</Label>
      {question.context !== null && (
        <p className="text-xs text-muted-foreground">{question.context}</p>
      )}
      <Textarea
        id={fieldId}
        rows={2}
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
      />
      <div>
        <Button
          type="button"
          size="sm"
          disabled={draft.trim() === ''}
          data-testid={`must-answer-save-${question.id}`}
          onClick={() => {
            onAnswer(draft.trim());
            setEditing(false);
          }}
        >
          Save answer
        </Button>
      </div>
    </Field>
  );
}

// Local answer first, the server's recorded one behind it.
function answerOf(answers: Readonly<Record<string, string>>, question: MustAnswerQuestion): string {
  const local = Object.hasOwn(answers, question.id) ? answers[question.id] : undefined;
  return (local ?? question.answer?.text ?? '').trim();
}
