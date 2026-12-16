// @vitest-environment jsdom

// req §21 — the questions that block approval. The behaviour worth pinning:
// an answered question collapses to one line, an unanswered one says approval
// is blocked, and a blank answer cannot be saved.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MustAnswerPanel } from './MustAnswerPanel';
import type { MustAnswerQuestion } from './reviewTypes';

afterEach(cleanup);

const QUESTION: MustAnswerQuestion = {
  id: 'dq-1',
  question: 'Is a one-hour staleness window acceptable?',
  context: 'R1',
  answer: null,
};

const noop = (): void => {
  // not exercised in this case
};

describe('MustAnswerPanel', () => {
  it('renders nothing when the server picked no questions', () => {
    const { container } = render(<MustAnswerPanel questions={[]} answers={{}} onAnswer={noop} />);
    expect(container.firstChild).toBeNull();
  });

  it('says approval is blocked while a question is unanswered', () => {
    render(<MustAnswerPanel questions={[QUESTION]} answers={{}} onAnswer={noop} />);
    expect(screen.getByTestId('must-answer').textContent).toContain('1 unanswered');
    expect(screen.getByText('R1')).toBeDefined();
  });

  it('will not save a blank answer', () => {
    render(<MustAnswerPanel questions={[QUESTION]} answers={{}} onAnswer={noop} />);
    expect(screen.getByTestId('must-answer-save-dq-1')).toHaveProperty('disabled', true);
  });

  it('reports the trimmed answer', () => {
    const onAnswer = vi.fn();
    render(<MustAnswerPanel questions={[QUESTION]} answers={{}} onAnswer={onAnswer} />);
    fireEvent.change(screen.getByLabelText(QUESTION.question), { target: { value: '  yes  ' } });
    fireEvent.click(screen.getByTestId('must-answer-save-dq-1'));
    expect(onAnswer).toHaveBeenCalledWith('dq-1', 'yes');
  });

  it('collapses an answered question to one line, editable again', () => {
    render(<MustAnswerPanel questions={[QUESTION]} answers={{ 'dq-1': 'yes' }} onAnswer={noop} />);
    expect(screen.getByTestId('must-answer').textContent).toContain('All answered');
    expect(screen.queryByTestId('must-answer-save-dq-1')).toBeNull();
    fireEvent.click(screen.getByTestId('must-answer-edit-dq-1'));
    expect(screen.getByTestId('must-answer-save-dq-1')).toBeDefined();
  });

  it('falls back to the recorded answer on the server when there is no local edit', () => {
    render(
      <MustAnswerPanel
        questions={[{ ...QUESTION, answer: { text: 'from the record', answeredAt: null } }]}
        answers={{}}
        onAnswer={noop}
      />,
    );
    expect(screen.getByText('from the record')).toBeDefined();
  });
});
