'use client';

// A batch of the model's questions, shown whole and answered together
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4f; the
// principles for the intake screen, 2 and 3). It replaces `QuestionCard`,
// which stepped through a batch one question at a time and sent each answer
// the moment it was clicked.
//
// What every question carries is its case: why it matters, the parts it
// changes (chips the host can light up and scroll to), where in the code it
// comes from, the options with the recommended one first and its reason, and a
// free answer. Nothing commits on a click: choosing only stages, **Use the
// recommendations** fills the ones still open, and **Send N answers** sends the
// batch in one call. **Skip these questions** ends the wait with a message
// instead. Once the record holds every answer (`sent`), the set folds to
// question and answer, each with **Change**.
//
// Keyboard: 1–4 pick an option on the question that has focus (not while
// typing in its own answer box); ⌘↵ (Ctrl+Enter) sends from anywhere inside
// the set. Both are scoped to the set, so a host's own ⌘↵ elsewhere on the
// page is untouched.
//
// The component knows nothing of intake or of a ticket: the host maps its
// questions in and its answers out.
//
// A task (_plans/mvp-rework/05-asking-the-person.md): something only the person
// can do. It shows what it is for and its exact steps as code blocks; its two
// options are the host's (Done / Couldn't do it), and its free box is a note
// kept beside the option rather than an answer in place of one. Any item may
// carry the judge's marks: a warning when no judge checked it, and — when the
// run asked it over the judge's objection — the judge's reason and the reply.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { type KeyboardEvent, type ReactNode, useId, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Input } from '@/shared/components/ui/input';
import { Kbd } from '@/shared/components/ui/kbd';
import { Label } from '@/shared/components/ui/label';
import { Pill } from '@/shared/components/ui/pill';
import { Textarea } from '@/shared/components/ui/textarea';
import { useModKeyLabel } from '@/shared/hooks/useShortcuts';
import { PERSON_ASK_MARK_CHIP } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

export interface QuestionSetOption {
  id: string;
  label: string;
  detail: string;
  recommended?: boolean;
  reason?: string;
}

export interface QuestionSetQuestion {
  id: string;
  question: string;
  why?: string;
  affects?: readonly string[];
  location?: string | null;
  options: readonly QuestionSetOption[];
  answer?: { optionId?: string; text?: string; useRecommendation?: true } | null;
  // `task`: something only the person can do — its steps and what to tell back; an option and a
  // note together. Absent: a question.
  kind?: 'question' | 'task';
  steps?: readonly string[];
  expect?: string;
  marks?: QuestionSetMarks;
}

// What the judge said of an item (05-asking-the-person).
export interface QuestionSetMarks {
  // No judge checked it.
  notChecked?: boolean;
  // Asked over the judge's objection: the judge's reason and the run's reply.
  overruled?: { judge: string; reply: string };
}

export interface QuestionSetAnswer {
  questionId: string;
  optionId?: string;
  text?: string;
  useRecommendation?: true;
}

export interface QuestionSetProps {
  questions: readonly QuestionSetQuestion[];
  // true once every question has an answer on the record: folded, each with Change
  sent: boolean;
  disabled?: boolean;
  onSend: (answers: QuestionSetAnswer[]) => void | Promise<void>;
  onSkip?: (message: string) => void | Promise<void>;
  onChangeAnswer?: (questionId: string, answer: QuestionSetAnswer) => void | Promise<void>;
  onChangesClick?: (path: string) => void;
}

// One staged answer: an option, the person's words, or the recommendation.
type Draft = Omit<QuestionSetAnswer, 'questionId'>;

const NO_DRAFTS: ReadonlyMap<string, Draft> = new Map();

// The keys that pick an option: the first four, in the order they are shown.
const PICK_KEYS = ['1', '2', '3', '4'] as const;

export function QuestionSet({
  questions,
  sent,
  disabled = false,
  onSend,
  onSkip,
  onChangeAnswer,
  onChangesClick,
}: Readonly<QuestionSetProps>) {
  const setId = useId();
  const mod = useModKeyLabel();
  // Staged answers, by question id. Seeded from the record, so a batch half
  // answered before a reload comes back half answered.
  const [staged, setStaged] = useState<ReadonlyMap<string, Draft>>(() => seedDrafts(questions));
  // Sent from this screen, before the record says so: fold at once rather
  // than show the batch open again while the host catches up.
  const [sentHere, setSentHere] = useState(false);
  // The message the person skipped the batch with, from this screen.
  const [skippedWith, setSkippedWith] = useState<string | null>(null);
  // Answers changed from this screen, shown until the record carries them.
  const [changedHere, setChangedHere] = useState<ReadonlyMap<string, Draft>>(new Map());
  const [changing, setChanging] = useState<string | null>(null);
  const [changeDraft, setChangeDraft] = useState<Draft | null>(null);
  const [skipping, setSkipping] = useState(false);
  const [skipText, setSkipText] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const locked = disabled || pending;
  const folded = sent || sentHere || skippedWith !== null;
  const total = questions.length;
  const answered = questions.filter((q) => staged.has(q.id)).length;
  const left = total - answered;
  const fillable = questions.filter((q) => !staged.has(q.id) && recommendedOf(q) !== undefined);
  // What this screen sent, for a folded row the record has not caught up
  // with. A skipped batch sent nothing, whatever was staged.
  const sentDrafts = sentHere ? staged : NO_DRAFTS;

  // Runs one of the host's callbacks, holding the controls while it is in
  // flight and saying so when it fails. True when it went through.
  const run = async (action: () => void | Promise<void>): Promise<boolean> => {
    setPending(true);
    setError(null);
    let ok = true;
    try {
      await action();
    } catch (error_) {
      ok = false;
      setError(errorMessage(error_, 'It did not go through.'));
    }
    setPending(false);
    return ok;
  };

  const stage = (questionId: string, draft: Draft | null): void => {
    setStaged((current) => {
      const next = new Map(current);
      if (draft === null) next.delete(questionId);
      else next.set(questionId, draft);
      return next;
    });
  };

  const fillRecommendations = (): void => {
    setStaged((current) => {
      const next = new Map(current);
      for (const question of fillable) next.set(question.id, { useRecommendation: true });
      return next;
    });
  };

  const send = async (): Promise<void> => {
    if (locked || left > 0) return;
    const answers = questions.flatMap((question) => {
      const draft = staged.get(question.id);
      return draft === undefined ? [] : [{ questionId: question.id, ...cleanDraft(draft) }];
    });
    if (await run(() => onSend(answers))) setSentHere(true);
  };

  const skip = async (): Promise<void> => {
    const message = skipText.trim();
    if (locked || onSkip === undefined || message === '') return;
    if (await run(() => onSkip(message))) {
      setSkipping(false);
      setSkipText('');
      setSkippedWith(message);
    }
  };

  const startChange = (question: QuestionSetQuestion): void => {
    setChanging(question.id);
    setChangeDraft(shownAnswer(question, changedHere, sentDrafts) ?? null);
    setError(null);
  };

  const sendChange = async (): Promise<void> => {
    if (locked || changing === null || changeDraft === null || onChangeAnswer === undefined) return;
    const questionId = changing;
    const draft = cleanDraft(changeDraft);
    if (await run(() => onChangeAnswer(questionId, { questionId, ...draft }))) {
      setChangedHere((current) => new Map(current).set(questionId, draft));
      setChanging(null);
      setChangeDraft(null);
    }
  };

  // ⌘↵ anywhere inside the set: the skip message while skipping, the change
  // while changing an answer, otherwise the batch.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    if (skipping) void skip();
    else if (changing !== null) void sendChange();
    else if (!folded) void send();
  };

  const noun = total === 1 ? '1 question' : `${String(total)} questions`;
  const headingId = `${setId}-heading`;

  if (folded) {
    return (
      // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the keys bubble up from the controls inside (1–4 on a radio, ⌘↵ anywhere); the wrapper takes no focus of its own
      <fieldset
        aria-labelledby={headingId}
        className="m-0 flex min-w-0 max-w-3xl flex-col rounded-lg border bg-card p-0"
        onKeyDown={onKeyDown}
        data-testid="question-set"
        data-state="sent"
      >
        <div className="flex flex-col gap-0.5 px-3.5 py-2.5 text-[13px]">
          <span id={headingId} data-testid="question-set-progress">
            <span className="font-semibold">{noun}</span>
            <span className="text-muted-foreground">
              {' '}
              {foldedSummary(questions, changedHere, sentDrafts)}
            </span>
          </span>
          {skippedWith !== null && (
            <span className="text-muted-foreground text-xs" data-testid="question-set-skipped">
              Skipped: {skippedWith}
            </span>
          )}
        </div>
        {questions.map((question, index) =>
          changing === question.id ? (
            <div key={question.id} className="border-t">
              <QuestionEditor
                question={question}
                label={labelOf(question, index)}
                numbered={total > 1}
                radioName={`${setId}-change-${question.id}`}
                draft={changeDraft}
                disabled={locked}
                onDraft={setChangeDraft}
                onChangesClick={onChangesClick}
              />
              <div className="flex flex-wrap items-center gap-2 border-t px-3.5 py-2.5">
                <span className="mr-auto text-muted-foreground text-xs">
                  Sending a change updates what this answer changed.
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={() => {
                    setChanging(null);
                    setChangeDraft(null);
                  }}
                >
                  Keep my answer
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={locked || changeDraft === null}
                  aria-keyshortcuts={mod === '⌘' ? 'Meta+Enter' : 'Control+Enter'}
                  onClick={() => void sendChange()}
                  data-testid="question-set-send-change"
                >
                  Send the change
                </Button>
              </div>
            </div>
          ) : (
            <div
              key={question.id}
              className="grid grid-cols-[1.75rem_minmax(0,1fr)_auto] items-baseline gap-2 border-t px-3.5 py-2 text-[13px]"
              data-testid="question-set-answer"
            >
              <span className="font-mono font-semibold text-muted-foreground text-xs">
                {labelOf(question, index)}
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-muted-foreground">{question.question}</span>
                <span className="font-medium">
                  {answerText(question, shownAnswer(question, changedHere, sentDrafts))}
                </span>
              </span>
              {onChangeAnswer !== undefined && !disabled ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2"
                  disabled={locked || changing !== null}
                  aria-label={`Change your answer to ${labelOf(question, index)}`}
                  onClick={() => {
                    startChange(question);
                  }}
                >
                  Change
                </Button>
              ) : (
                <span />
              )}
            </div>
          ),
        )}
        {error !== null && <ErrorLine text={error} />}
      </fieldset>
    );
  }

  const skipId = `${setId}-skip`;

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the keys bubble up from the controls inside (1–4 on a radio, ⌘↵ anywhere); the wrapper takes no focus of its own
    <fieldset
      aria-labelledby={headingId}
      // Open, it waits on the person: framed and tagged so in every thread, the same way.
      className={cn(
        'm-0 flex min-w-0 max-w-3xl flex-col rounded-lg border bg-card p-0',
        !disabled && 'border-info/50 shadow-sm',
      )}
      onKeyDown={onKeyDown}
      data-testid="question-set"
      data-state="open"
    >
      <OpenHeading
        headingId={headingId}
        waiting={!disabled}
        noun={noun}
        answered={answered}
        staged={questions.map((question) => ({ id: question.id, on: staged.has(question.id) }))}
      />

      {questions.map((question, index) => (
        <div key={question.id} className="border-t">
          <QuestionEditor
            question={question}
            label={labelOf(question, index)}
            numbered={total > 1}
            radioName={`${setId}-${question.id}`}
            draft={staged.get(question.id) ?? null}
            disabled={locked}
            onDraft={(draft) => {
              stage(question.id, draft);
            }}
            onChangesClick={onChangesClick}
          />
        </div>
      ))}

      {skipping ? (
        <div className="flex flex-col gap-2 border-t px-3.5 py-2.5">
          <Label htmlFor={skipId}>Instead of answering</Label>
          <Textarea
            id={skipId}
            rows={2}
            className="text-[13px]"
            placeholder="Say what to assume, or why these do not matter"
            value={skipText}
            disabled={locked}
            onChange={(event) => {
              setSkipText(event.target.value);
            }}
            data-testid="question-set-skip-text"
          />
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-auto text-muted-foreground text-xs">
              The questions stay unanswered; your message goes instead.
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={pending}
              onClick={() => {
                setSkipping(false);
              }}
            >
              Keep answering
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={locked || skipText.trim() === ''}
              aria-keyshortcuts={mod === '⌘' ? 'Meta+Enter' : 'Control+Enter'}
              onClick={() => void skip()}
              data-testid="question-set-skip-send"
            >
              Skip and send
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 border-t px-3.5 py-2.5">
          <span className="mr-auto text-muted-foreground text-xs" data-testid="question-set-hint">
            {left > 0
              ? `Nothing is sent until you send. ${String(left)} left to answer.`
              : 'All answered. Change any before you send.'}
          </span>
          {onSkip !== undefined && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={locked}
              onClick={() => {
                setSkipping(true);
              }}
            >
              Skip these questions
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={locked || fillable.length === 0}
            onClick={fillRecommendations}
          >
            Use the recommendations
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={locked || left > 0}
            aria-keyshortcuts={mod === '⌘' ? 'Meta+Enter' : 'Control+Enter'}
            onClick={() => void send()}
            data-testid="question-set-send"
          >
            {total === 1 ? 'Send the answer' : `Send ${String(total)} answers`}
            <Kbd
              aria-hidden="true"
              className="border-current/35 bg-transparent text-current opacity-70"
            >
              {mod === '⌘' ? '⌘↵' : `${mod} ↵`}
            </Kbd>
          </Button>
        </div>
      )}
      {error !== null && <ErrorLine text={error} />}
    </fieldset>
  );
}

// One question, open: its case, its options and a free answer.
function QuestionEditor({
  question,
  label,
  radioName,
  draft,
  disabled,
  onDraft,
  onChangesClick,
  numbered = true,
}: {
  readonly question: QuestionSetQuestion;
  readonly label: string;
  // Q1, Q2… beside each question; a set of one shows none, and nothing is indented for it.
  readonly numbered?: boolean;
  readonly radioName: string;
  readonly draft: Draft | null;
  readonly disabled: boolean;
  readonly onDraft: (draft: Draft | null) => void;
  readonly onChangesClick: ((path: string) => void) | undefined;
}) {
  const options = orderedOptions(question.options);
  const recommended = recommendedOf(question);
  const selected = draft?.useRecommendation === true ? recommended?.id : draft?.optionId;
  // The box keeps what was typed, spaces and all; the draft holds it only
  // while it says something.
  const [own, setOwn] = useState(draft?.text ?? '');
  const textId = `${radioName}-own`;
  const questionTextId = `${radioName}-text`;
  const affects = question.affects ?? [];
  const location = question.location ?? null;

  const task = question.kind === 'task';
  const indent = numbered ? 'pl-8' : '';
  const steps = task ? (question.steps ?? []) : [];
  const expect =
    task && question.expect !== undefined && question.expect !== '' ? question.expect : null;
  const pick = (optionId: string): void => {
    // A task's note stays beside the option it is about.
    if (task) {
      onDraft(own.trim() === '' ? { optionId } : { optionId, text: own });
      return;
    }
    setOwn('');
    onDraft({ optionId });
  };

  // 1–4 pick on the question that has focus — never while its answer box
  // (or any other text field) is taking the keystrokes.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (disabled || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isTextEntry(event.target)) return;
    const index = PICK_KEYS.indexOf(event.key as (typeof PICK_KEYS)[number]);
    const option = index === -1 ? undefined : options.at(index);
    if (option === undefined) return;
    event.preventDefault();
    pick(option.id);
  };

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- 1–4 bubble up from the radios inside; the question takes no focus of its own
    <fieldset
      aria-labelledby={questionTextId}
      className="group/q m-0 flex min-w-0 flex-col gap-2 border-0 p-3.5 transition-colors focus-within:bg-accent/5 hover:bg-accent/5"
      onKeyDown={onKeyDown}
      data-testid="question-set-question"
      data-question-id={question.id}
    >
      <div className="flex items-baseline gap-2">
        {numbered && (
          <span className="min-w-6 shrink-0 font-mono font-semibold text-muted-foreground text-xs">
            {label}
          </span>
        )}
        <span id={questionTextId} className="font-semibold text-sm leading-[1.35rem]">
          {question.question}
        </span>
      </div>

      {question.why !== undefined && question.why !== '' && (
        <p className={cn(indent, 'text-[13px] text-muted-foreground leading-5')}>{question.why}</p>
      )}

      {/* The judge's word and a task's steps fold, so the question and its answer lead; a mark's
          chip stays on the fold's line. */}
      {question.marks !== undefined && hasMarks(question.marks) && (
        <ItemMarks marks={question.marks} className={indent} />
      )}

      {(steps.length > 0 || expect !== null) && (
        <Fold className={indent} summary={stepsSummary(steps.length)}>
          {steps.length > 0 && (
            <ol className="flex flex-col gap-1" data-testid="question-set-steps">
              {steps.map((step, index) => (
                <li key={`${String(index)}-${step}`}>
                  <pre className="overflow-x-auto whitespace-pre-wrap rounded-md bg-muted px-2 py-1 font-mono text-xs text-foreground">
                    {step}
                  </pre>
                </li>
              ))}
            </ol>
          )}
          {expect !== null && <p className="text-muted-foreground text-xs">Tell back: {expect}</p>}
        </Fold>
      )}

      {(affects.length > 0 || location !== null) && (
        <div
          className={cn(
            indent,
            'flex flex-wrap items-center gap-x-3 gap-y-1.5 text-muted-foreground text-xs',
          )}
        >
          {affects.length > 0 && (
            <span className="inline-flex flex-wrap items-center gap-1">
              Changes
              {affects.map((path) =>
                onChangesClick === undefined ? (
                  <span
                    key={path}
                    className="rounded-sm border border-accent/40 bg-accent/10 px-1.5 text-[11px] text-foreground"
                  >
                    {pathLabel(path)}
                  </span>
                ) : (
                  <Button
                    key={path}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-5 rounded-sm px-1.5 text-[11px]"
                    title="Show it in the proposal"
                    onClick={() => {
                      onChangesClick(path);
                    }}
                    data-testid="question-set-changes"
                  >
                    {pathLabel(path)}
                  </Button>
                ),
              )}
            </span>
          )}
          {location !== null && location !== '' && (
            <span>
              Read in{' '}
              <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">
                {location}
              </code>
            </span>
          )}
        </div>
      )}

      {options.length > 0 && (
        <div
          role="radiogroup"
          aria-labelledby={questionTextId}
          className={cn(indent, 'flex flex-col gap-1')}
        >
          {options.map((option, index) => {
            const on = selected === option.id;
            const key = PICK_KEYS.at(index);
            return (
              <label
                key={option.id}
                className={cn(
                  'relative grid cursor-pointer grid-cols-[1rem_minmax(0,1fr)_auto] items-start gap-2 rounded-md border bg-card px-2 py-1.5 text-[13px] leading-5 transition-colors hover:border-foreground/25',
                  on && 'border-ring ring-1 ring-ring',
                  disabled && 'cursor-not-allowed opacity-60',
                )}
                data-testid="question-set-option"
                data-selected={on ? 'true' : undefined}
              >
                <input
                  type="radio"
                  className="peer sr-only"
                  name={radioName}
                  value={option.id}
                  checked={on}
                  disabled={disabled}
                  aria-keyshortcuts={key}
                  onChange={() => {
                    pick(option.id);
                  }}
                />
                <span
                  aria-hidden
                  className={cn(
                    'mt-0.5 inline-grid size-3.5 place-items-center rounded-full border-[1.5px] border-muted-foreground/70 peer-focus-visible:ring-2 peer-focus-visible:ring-ring/50',
                    on && 'border-primary',
                  )}
                >
                  {on && <span className="size-1.5 rounded-full bg-primary" />}
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-medium">
                    {option.label}
                    {option.recommended === true && (
                      <span className="ml-1.5 font-semibold text-[11px] text-info">
                        Recommended
                      </span>
                    )}
                  </span>
                  {option.detail !== '' && (
                    <span className="text-muted-foreground text-xs">{option.detail}</span>
                  )}
                  {option.recommended === true &&
                    option.reason !== undefined &&
                    option.reason !== '' && (
                      <span className="text-info text-xs">{option.reason}</span>
                    )}
                </span>
                {key !== undefined && (
                  <Kbd
                    aria-hidden="true"
                    className="opacity-0 transition-opacity group-focus-within/q:opacity-100"
                  >
                    {key}
                  </Kbd>
                )}
              </label>
            );
          })}
        </div>
      )}

      <div className={indent}>
        <Input
          id={textId}
          className="h-8 text-[13px]"
          placeholder={ownPlaceholder(task, options.length > 0)}
          aria-label={task ? `A note on ${label}` : `Your own answer to ${label}`}
          value={own}
          disabled={disabled}
          onChange={(event) => {
            const value = event.target.value;
            setOwn(value);
            if (task) {
              // A note alone is no answer: it rides on the option picked.
              if (draft?.optionId !== undefined) {
                onDraft(
                  value.trim() === ''
                    ? { optionId: draft.optionId }
                    : { optionId: draft.optionId, text: value },
                );
              }
              return;
            }
            onDraft(value.trim() === '' ? null : { text: value });
          }}
          data-testid="question-set-own"
        />
      </div>
    </fieldset>
  );
}

// An open set's line: "Waiting for you" while the person can answer, how many questions and — for
// more than one — how many are answered, a dot for each.
function OpenHeading({
  headingId,
  waiting,
  noun,
  answered,
  staged,
}: {
  readonly headingId: string;
  readonly waiting: boolean;
  readonly noun: string;
  readonly answered: number;
  readonly staged: readonly { readonly id: string; readonly on: boolean }[];
}) {
  const many = staged.length > 1;
  return (
    <div className="flex items-center gap-2 px-3.5 py-2.5 text-[13px]">
      {waiting && (
        <Pill className="bg-info/15 text-info" data-testid="question-set-waiting">
          Waiting for you
        </Pill>
      )}
      <span id={headingId} data-testid="question-set-progress">
        <span className="font-semibold">{noun}</span>
        {many && <span className="text-muted-foreground"> · {answered} answered</span>}
      </span>
      {many && (
        <span className="ml-auto inline-flex gap-1" aria-hidden>
          {staged.map((question) => (
            <span
              key={question.id}
              className={cn(
                'size-1.5 rounded-full',
                question.on ? 'bg-accent' : 'bg-muted-foreground/30',
              )}
            />
          ))}
        </span>
      )}
    </div>
  );
}

function stepsSummary(count: number): string {
  if (count === 0) return 'What to tell back';
  return count === 1 ? 'What to do · 1 step' : `What to do · ${String(count)} steps`;
}

function hasMarks(marks: QuestionSetMarks): boolean {
  return marks.notChecked === true || marks.overruled !== undefined;
}

// The judge's marks on an item (05-asking-the-person): their chips on one line, and — asked over
// the judge — its reason and the run's reply folded under "Why it's asking you".
function ItemMarks({
  marks,
  className,
}: {
  readonly marks: QuestionSetMarks;
  readonly className?: string;
}) {
  const chips = (
    <>
      {marks.notChecked === true && (
        <Pill className={PERSON_ASK_MARK_CHIP.not_checked}>Not checked by the judge</Pill>
      )}
      {marks.overruled !== undefined && (
        <Pill className={PERSON_ASK_MARK_CHIP.overruled}>Asked over the judge</Pill>
      )}
    </>
  );
  return (
    <div className={cn(className, 'text-xs')} data-testid="question-set-marks">
      {marks.overruled === undefined ? (
        <div className="flex flex-wrap gap-1">{chips}</div>
      ) : (
        <Fold summary="Why it’s asking you" chips={chips}>
          <span className="text-muted-foreground">Judge: {marks.overruled.judge}</span>
          <span className="text-muted-foreground">Agent: {marks.overruled.reply}</span>
        </Fold>
      )}
    </div>
  );
}

// A fold under a question: its line, and what opens beneath it.
function Fold({
  summary,
  chips,
  className,
  children,
}: {
  readonly summary: string;
  readonly chips?: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <Disclosure
      className={cn(className, 'group/fold border-t pt-1.5')}
      summaryClassName="flex list-none items-center gap-2 text-muted-foreground text-xs hover:text-foreground [&::-webkit-details-marker]:hidden"
      summary={
        <>
          <span aria-hidden className="transition-transform group-open/fold:rotate-90">
            ▸
          </span>
          {summary}
          {chips}
        </>
      }
    >
      <div className="flex flex-col gap-1.5 pt-1.5 text-xs">{children}</div>
    </Disclosure>
  );
}

function ownPlaceholder(task: boolean, hasOptions: boolean): string {
  if (task) return 'A note (say why, if you couldn’t do it)';
  return hasOptions ? 'Or your own answer' : 'Your answer';
}

function ErrorLine({ text }: { readonly text: string }) {
  return (
    <p className="border-t px-3.5 py-2 text-destructive text-xs" role="alert">
      {text}
    </p>
  );
}

// ── Pure helpers ──────────────────────────────────────────────────────────

function seedDrafts(questions: readonly QuestionSetQuestion[]): ReadonlyMap<string, Draft> {
  const drafts = new Map<string, Draft>();
  for (const question of questions) {
    const draft = draftOf(question.answer);
    if (draft !== undefined) drafts.set(question.id, draft);
  }
  return drafts;
}

// An answer on the record as a draft: exactly one of its three shapes.
function draftOf(answer: QuestionSetQuestion['answer']): Draft | undefined {
  if (answer === null || answer === undefined) return undefined;
  if (answer.optionId !== undefined) {
    return answer.text === undefined
      ? { optionId: answer.optionId }
      : { optionId: answer.optionId, text: answer.text };
  }
  if (answer.text !== undefined && answer.text.trim() !== '') return { text: answer.text };
  if (answer.useRecommendation === true) return { useRecommendation: true };
  return undefined;
}

// What goes out: one shape, and the person's words without the edges. A task's option keeps its
// note beside it.
function cleanDraft(draft: Draft): Draft {
  if (draft.optionId !== undefined) {
    const note = draft.text?.trim() ?? '';
    return note === '' ? { optionId: draft.optionId } : { optionId: draft.optionId, text: note };
  }
  if (draft.text !== undefined) return { text: draft.text.trim() };
  return { useRecommendation: true };
}

// The answer a folded row shows: a change made here, then the record, then
// what this screen sent.
function shownAnswer(
  question: QuestionSetQuestion,
  changedHere: ReadonlyMap<string, Draft>,
  sentDrafts: ReadonlyMap<string, Draft>,
): Draft | undefined {
  return changedHere.get(question.id) ?? draftOf(question.answer) ?? sentDrafts.get(question.id);
}

// "answered", "not answered", or "2 of 3 answered".
function foldedSummary(
  questions: readonly QuestionSetQuestion[],
  changedHere: ReadonlyMap<string, Draft>,
  sentDrafts: ReadonlyMap<string, Draft>,
): string {
  const count = questions.filter(
    (question) => shownAnswer(question, changedHere, sentDrafts) !== undefined,
  ).length;
  if (count === questions.length) return 'answered';
  if (count === 0) return 'not answered';
  return `· ${String(count)} of ${String(questions.length)} answered`;
}

function answerText(question: QuestionSetQuestion, answer: Draft | undefined): string {
  if (answer === undefined) return 'Not answered';
  if (answer.optionId !== undefined) {
    const label =
      question.options.find((option) => option.id === answer.optionId)?.label ?? answer.optionId;
    return answer.text === undefined ? label : `${label}: ${answer.text}`;
  }
  if (answer.text !== undefined) return answer.text;
  return recommendedOf(question)?.label ?? 'The recommendation';
}

function recommendedOf(question: QuestionSetQuestion): QuestionSetOption | undefined {
  return question.options.find((option) => option.recommended === true);
}

// The recommended option first, the rest in the order they were asked.
function orderedOptions(options: readonly QuestionSetOption[]): readonly QuestionSetOption[] {
  return [
    ...options.filter((option) => option.recommended === true),
    ...options.filter((option) => option.recommended !== true),
  ];
}

// "Q2" when the question's own id says so (intake numbers its questions), its
// place in the batch otherwise.
function labelOf(question: QuestionSetQuestion, index: number): string {
  return /^Q\d+$/.test(question.id) ? question.id : `Q${String(index + 1)}`;
}

// 'C1.R2' reads as "C1 › R2".
function pathLabel(path: string): string {
  return path.split('.').join(' › ');
}

function isTextEntry(target: EventTarget): boolean {
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement)
    return target.type !== 'radio' && target.type !== 'checkbox';
  return target instanceof HTMLElement && target.isContentEditable;
}
