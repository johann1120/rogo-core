// @vitest-environment jsdom

// A batch of questions, whole and answered together (stage 2, chunk 4f).
// Choosing only stages; the batch goes out in one call; the recommendations
// fill what is left; a skip ends the wait with a message; once sent the set
// folds, each answer with Change; and 1–4 / ⌘↵ work from the keyboard.

import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { QuestionSet, type QuestionSetQuestion } from './QuestionSet';

afterEach(cleanup);

const Q1: QuestionSetQuestion = {
  id: 'Q1',
  question: 'When a change request is reopened, what happens to the step that was running?',
  why: 'A cancelled workflow cannot pick up where it stopped.',
  affects: ['C1.R2'],
  location: 'rogo-mvp › infrastructure/temporal/workflows/cr-workflow.ts:351',
  options: [
    { id: 'b', label: 'Continue from where the step stopped', detail: 'A much larger change.' },
    {
      id: 'a',
      label: 'Start that step again from its beginning',
      detail: 'Resume already works this way.',
      recommended: true,
      reason: 'The code already restarts a step cleanly on Resume.',
    },
    { id: 'c', label: 'Let the operator choose', detail: 'Both paths to build.' },
  ],
};

const Q2: QuestionSetQuestion = {
  id: 'Q2',
  question: 'How long after a cancel can it still be reopened?',
  why: 'The worktree is removed when it closes.',
  affects: ['C1.scope', 'C1.requirements'],
  location: null,
  options: [
    {
      id: 'a',
      label: '7 days',
      detail: 'A small change to the cleanup.',
      recommended: true,
      reason: 'Covers the case in RQ-22.',
    },
    { id: 'b', label: 'Always', detail: 'Adds a rebuild step.' },
  ],
};

const Q3: QuestionSetQuestion = {
  id: 'Q3',
  question: 'Who may reopen a change request?',
  options: [
    { id: 'a', label: 'Anyone who can cancel it', detail: 'The same rule as Cancel.' },
    { id: 'b', label: 'Only whoever cancelled it', detail: 'Needs the canceller recorded.' },
  ],
};

function progress(): string {
  return screen.getByTestId('question-set-progress').textContent;
}

function question(id: string): HTMLElement {
  const node = screen
    .getAllByTestId('question-set-question')
    .find((element) => element.dataset['questionId'] === id);
  if (node === undefined) throw new Error(`no question ${id}`);
  return node;
}

function sendButton(): HTMLButtonElement {
  return screen.getByTestId<HTMLButtonElement>('question-set-send');
}

function radio(questionId: string, name: RegExp): HTMLInputElement {
  return within(question(questionId)).getByRole<HTMLInputElement>('radio', { name });
}

describe('QuestionSet — the batch, whole', () => {
  it('shows every question with why, what it changes, where, and the recommendation first', () => {
    render(<QuestionSet questions={[Q1, Q2, Q3]} sent={false} onSend={vi.fn()} />);

    expect(progress()).toBe('3 questions · 0 answered');
    expect(screen.getAllByTestId('question-set-question')).toHaveLength(3);

    const first = question('Q1');
    expect(within(first).getByText(Q1.why ?? '')).toBeTruthy();
    expect(within(first).getByText('Read in', { exact: false })).toBeTruthy();
    expect(within(first).getByText(Q1.location ?? '')).toBeTruthy();
    // The recommended option comes first, with its reason.
    const options = within(first).getAllByTestId('question-set-option');
    expect(options[0]?.textContent).toContain('Start that step again');
    expect(options[0]?.textContent).toContain('Recommended');
    expect(options[0]?.textContent).toContain('restarts a step cleanly');
    expect(options[1]?.textContent).toContain('Continue from where');
  });

  it('a Changes chip hands its path to the host', async () => {
    const onChangesClick = vi.fn();
    render(
      <QuestionSet
        questions={[Q1, Q2]}
        sent={false}
        onSend={vi.fn()}
        onChangesClick={onChangesClick}
      />,
    );
    await userEvent.click(within(question('Q2')).getByRole('button', { name: 'C1 › scope' }));
    expect(onChangesClick).toHaveBeenCalledWith('C1.scope');
  });
});

describe('QuestionSet — staging and sending', () => {
  it('choosing only stages: nothing is sent, and Send waits for every answer', async () => {
    const onSend = vi.fn();
    render(<QuestionSet questions={[Q1, Q2]} sent={false} onSend={onSend} />);

    await userEvent.click(within(question('Q1')).getByRole('radio', { name: /Continue from/ }));
    expect(onSend).not.toHaveBeenCalled();
    expect(progress()).toBe('2 questions · 1 answered');
    expect(screen.getByTestId('question-set-hint').textContent).toContain('1 left to answer');
    expect(sendButton().disabled).toBe(true);

    // A staged answer can still change before sending.
    await userEvent.click(within(question('Q1')).getByRole('radio', { name: /Let the operator/ }));
    await userEvent.type(within(question('Q2')).getByTestId('question-set-own'), '  Two weeks ');
    expect(progress()).toBe('2 questions · 2 answered');
    expect(sendButton().disabled).toBe(false);
    expect(sendButton().textContent).toContain('Send 2 answers');
  });

  it('sends the whole batch in one call', async () => {
    const onSend = vi.fn();
    render(<QuestionSet questions={[Q1, Q2]} sent={false} onSend={onSend} />);

    await userEvent.click(within(question('Q1')).getByRole('radio', { name: /Continue from/ }));
    await userEvent.type(within(question('Q2')).getByTestId('question-set-own'), '  Two weeks ');
    await userEvent.click(sendButton());

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith([
      { questionId: 'Q1', optionId: 'b' },
      { questionId: 'Q2', text: 'Two weeks' },
    ]);
    // Sent: folded to question and answer at once.
    expect(screen.getByTestId('question-set').dataset['state']).toBe('sent');
    const rows = screen.getAllByTestId('question-set-answer');
    expect(rows[0]?.textContent).toContain('Continue from where the step stopped');
    expect(rows[1]?.textContent).toContain('Two weeks');
  });

  it('a single question says "Send the answer"', () => {
    render(<QuestionSet questions={[Q3]} sent={false} onSend={vi.fn()} />);
    expect(sendButton().textContent).toContain('Send the answer');
    expect(progress()).toBe('1 question');
  });

  it('a failed send says so and stays open with what was staged', async () => {
    const onSend = vi.fn(() => Promise.reject(new Error('The session did not take it.')));
    render(<QuestionSet questions={[Q3]} sent={false} onSend={onSend} />);
    await userEvent.click(within(question('Q3')).getByRole('radio', { name: /Anyone who/ }));
    await userEvent.click(sendButton());
    expect(screen.getByRole('alert').textContent).toContain('did not take it');
    expect(screen.getByTestId('question-set').dataset['state']).toBe('open');
    expect(progress()).toBe('1 question');
  });
});

describe('QuestionSet — Use the recommendations', () => {
  it('fills only the unanswered questions that have one, then sends them', async () => {
    const onSend = vi.fn();
    render(<QuestionSet questions={[Q1, Q2, Q3]} sent={false} onSend={onSend} />);

    await userEvent.click(within(question('Q1')).getByRole('radio', { name: /Continue from/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Use the recommendations' }));

    // Q1 keeps the person's choice; Q2 takes its recommendation; Q3 has none.
    expect(progress()).toBe('3 questions · 2 answered');
    expect(radio('Q2', /7 days/).checked).toBe(true);
    expect(radio('Q1', /Continue from/).checked).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Use the recommendations' }).disabled,
    ).toBe(true);

    await userEvent.click(within(question('Q3')).getByRole('radio', { name: /Only whoever/ }));
    await userEvent.click(sendButton());
    expect(onSend).toHaveBeenCalledWith([
      { questionId: 'Q1', optionId: 'b' },
      { questionId: 'Q2', useRecommendation: true },
      { questionId: 'Q3', optionId: 'b' },
    ]);
  });
});

describe('QuestionSet — Skip these questions', () => {
  it('ends the wait with a message instead of answers', async () => {
    const onSkip = vi.fn();
    const onSend = vi.fn();
    render(<QuestionSet questions={[Q1, Q2]} sent={false} onSend={onSend} onSkip={onSkip} />);

    await userEvent.click(screen.getByRole('button', { name: 'Skip these questions' }));
    const send = screen.getByTestId<HTMLButtonElement>('question-set-skip-send');
    expect(send.disabled).toBe(true);
    await userEvent.type(screen.getByTestId('question-set-skip-text'), ' Assume the defaults ');
    await userEvent.click(send);

    expect(onSkip).toHaveBeenCalledWith('Assume the defaults');
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByTestId('question-set').dataset['state']).toBe('sent');
    expect(screen.getByTestId('question-set-skipped').textContent).toContain('Assume the defaults');
    expect(progress()).toBe('2 questions not answered');
  });

  it('is not offered without a host to take it', () => {
    render(<QuestionSet questions={[Q1]} sent={false} onSend={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Skip these questions' })).toBeNull();
  });
});

describe('QuestionSet — sent, and Change', () => {
  const answered: QuestionSetQuestion[] = [
    { ...Q1, answer: { optionId: 'a' } },
    { ...Q2, answer: { useRecommendation: true } },
    { ...Q3, answer: { text: 'Only admins' } },
  ];

  it('folds to question and answer', () => {
    render(<QuestionSet questions={answered} sent onSend={vi.fn()} onChangeAnswer={vi.fn()} />);
    expect(progress()).toBe('3 questions answered');
    const rows = screen.getAllByTestId('question-set-answer');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('Start that step again from its beginning'),
      expect.stringContaining('7 days'),
      expect.stringContaining('Only admins'),
    ]);
    expect(screen.getAllByRole('button', { name: /^Change your answer/ })).toHaveLength(3);
  });

  it('Change reopens one question and sends the new answer alone', async () => {
    const onChangeAnswer = vi.fn();
    render(
      <QuestionSet questions={answered} sent onSend={vi.fn()} onChangeAnswer={onChangeAnswer} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Change your answer to Q2' }));
    // The question is open again, its current answer chosen.
    expect(radio('Q2', /7 days/).checked).toBe(true);
    await userEvent.click(within(question('Q2')).getByRole('radio', { name: /Always/ }));
    await userEvent.click(screen.getByTestId('question-set-send-change'));

    expect(onChangeAnswer).toHaveBeenCalledWith('Q2', { questionId: 'Q2', optionId: 'b' });
    // Folded again, showing the change until the record catches up.
    expect(screen.queryByTestId('question-set-question')).toBeNull();
    expect(screen.getAllByTestId('question-set-answer')[1]?.textContent).toContain('Always');
  });

  it('Keep my answer leaves it as it was', async () => {
    const onChangeAnswer = vi.fn();
    render(
      <QuestionSet questions={answered} sent onSend={vi.fn()} onChangeAnswer={onChangeAnswer} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Change your answer to Q1' }));
    await userEvent.click(screen.getByRole('button', { name: 'Keep my answer' }));
    expect(onChangeAnswer).not.toHaveBeenCalled();
    expect(screen.getAllByTestId('question-set-answer')).toHaveLength(3);
  });

  it('offers no Change when the host takes none', () => {
    render(<QuestionSet questions={answered} sent onSend={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /^Change your answer/ })).toBeNull();
  });
});

describe('QuestionSet — keyboard', () => {
  it('1–4 pick an option on the focused question, in the order shown', async () => {
    render(<QuestionSet questions={[Q1, Q2]} sent={false} onSend={vi.fn()} />);
    radio('Q1', /Continue from/).focus();
    // Shown order: the recommended "Start that step again" first.
    await userEvent.keyboard('1');
    expect(radio('Q1', /Start that step/).checked).toBe(true);
    await userEvent.keyboard('3');
    expect(radio('Q1', /Let the operator/).checked).toBe(true);
    // Only the focused question moved.
    expect(progress()).toBe('2 questions · 1 answered');
  });

  it('digits typed into the answer box are words, not picks', async () => {
    render(<QuestionSet questions={[Q2]} sent={false} onSend={vi.fn()} />);
    await userEvent.type(within(question('Q2')).getByTestId('question-set-own'), '14 days');
    const own = within(question('Q2')).getByTestId<HTMLInputElement>('question-set-own');
    expect(own.value).toBe('14 days');
    expect(
      within(question('Q2'))
        .getAllByRole<HTMLInputElement>('radio')
        .some((r) => r.checked),
    ).toBe(false);
  });

  it('⌘↵ sends once every question is answered, and not before', async () => {
    const onSend = vi.fn();
    render(<QuestionSet questions={[Q1, Q2]} sent={false} onSend={onSend} />);
    within(question('Q1'))
      .getByRole('radio', { name: /Continue from/ })
      .focus();
    await userEvent.keyboard('2');
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    expect(onSend).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Use the recommendations' }));
    within(question('Q2'))
      .getByRole('radio', { name: /Always/ })
      .focus();
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(onSend).toHaveBeenCalledWith([
      { questionId: 'Q1', optionId: 'b' },
      { questionId: 'Q2', useRecommendation: true },
    ]);
  });
});

// 05-asking-the-person: a task item — its steps as code blocks and what to tell back; its option and
// its note go out together; a note alone is no answer; the judge's marks.
describe('QuestionSet — a task item', () => {
  const TASK: QuestionSetQuestion = {
    id: 't1',
    kind: 'task',
    question: 'Rotate the staging key',
    why: 'The integration test needs a live key.',
    steps: ['op item get staging-key', 'export STAGING_KEY=…'],
    expect: 'Say done once it is exported.',
    options: [
      { id: 'done', label: 'Done', detail: 'Say done once it is exported.' },
      { id: 'not_done', label: 'Couldn’t do it', detail: 'Say why in the note.' },
    ],
    marks: { notChecked: true },
  };

  it('shows the steps as code, what to tell back, and the judge’s mark', () => {
    render(<QuestionSet questions={[TASK]} sent={false} onSend={vi.fn()} />);
    const steps = screen.getByTestId('question-set-steps');
    expect(within(steps).getAllByRole('listitem')).toHaveLength(2);
    expect(steps.querySelector('pre')?.textContent).toBe('op item get staging-key');
    expect(screen.getByText('Tell back: Say done once it is exported.')).toBeTruthy();
    expect(screen.getByText('Not checked by the judge')).toBeTruthy();
  });

  it('sends the option with its note; a note alone answers nothing', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(<QuestionSet questions={[TASK]} sent={false} onSend={onSend} />);
    await user.type(screen.getByTestId('question-set-own'), 'No vault access.');
    expect(screen.getByTestId('question-set-hint').textContent).toContain('1 left to answer');
    await user.click(screen.getByText('Couldn’t do it'));
    await user.click(screen.getByTestId('question-set-send'));
    expect(onSend).toHaveBeenCalledWith([
      { questionId: 't1', optionId: 'not_done', text: 'No vault access.' },
    ]);
  });

  it('an item asked over the judge shows the judge’s reason and the reply', () => {
    render(
      <QuestionSet
        questions={[
          { ...Q1, marks: { overruled: { judge: 'Yours to decide.', reply: 'Shared.' } } },
        ]}
        sent={false}
        onSend={vi.fn()}
      />,
    );
    expect(screen.getByText('Asked over the judge')).toBeTruthy();
    expect(screen.getByText('Judge: Yours to decide.')).toBeTruthy();
    expect(screen.getByText('Agent: Shared.')).toBeTruthy();
  });
});
