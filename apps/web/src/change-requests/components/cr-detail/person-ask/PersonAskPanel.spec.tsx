// @vitest-environment jsdom

// A run's ask of the person on the CR page (_plans/mvp-rework/05-asking-the-person.md, "Web"): a
// question with its recommendation and a task with its steps; the judge's marks ("Not checked",
// asked over the judge); the answers as the api takes them (the recommendation, a task done or not
// done with its note); "Talk about it" only where the asking session can be talked to, and why not
// otherwise; and, once answered, folded.

import type { PersonAskAnswerItem, PersonAskView } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PersonAskPanel } from './PersonAskPanel';

afterEach(cleanup);

function ask(over: Partial<PersonAskView> = {}): PersonAskView {
  return {
    id: '00000000-0000-4000-8000-0000000000a1',
    changeRequestId: '00000000-0000-4000-8000-0000000000c1',
    activityType: 'solution_architect',
    stepKey: 'design--solution_architect/cycle-1',
    activityRecordId: '00000000-0000-4000-8000-0000000000r1',
    state: 'asked',
    ticketId: '00000000-0000-4000-8000-0000000000t1',
    ticketStatus: 'pending',
    items: [
      {
        item: {
          kind: 'question',
          id: 'q1',
          question: 'Which retry policy should the write path use?',
          why: 'The brief names none.',
          affects: ['design.retries'],
          context: 'The brief says "add a retry".',
          options: [
            {
              id: 'a',
              label: 'Exponential',
              detail: 'Back off',
              recommended: true,
              reason: 'Safer',
            },
            { id: 'b', label: 'Fixed', detail: 'Every second' },
          ],
        },
        mark: 'ask',
      },
      {
        item: {
          kind: 'task',
          id: 't1',
          task: 'Rotate the staging key',
          purpose: 'The integration test needs a live key.',
          steps: ['op item get staging-key', 'export STAGING_KEY=…'],
          expect: 'Say done once it is exported.',
        },
        mark: 'not_checked',
      },
    ],
    judge: { status: 'judged', tries: 1, verdicts: [] },
    answers: null,
    answeredBy: null,
    answeredAt: null,
    createdAt: '2026-10-19T09:00:00.000Z',
    chat: { available: true, conversationId: 'conv-1' },
    ...over,
  };
}

function setup(view: PersonAskView = ask(), talk = true) {
  const sent: (readonly PersonAskAnswerItem[])[] = [];
  const onSend = vi.fn((answers: readonly PersonAskAnswerItem[]) => {
    sent.push(answers);
    return Promise.resolve();
  });
  const onTalk = vi.fn();
  render(<PersonAskPanel ask={view} onSend={onSend} {...(talk && { onTalk })} />);
  return { sent, onSend, onTalk };
}

function item(text: string): HTMLElement {
  const found = screen
    .getAllByTestId('question-set-question')
    .find((q) => q.textContent.includes(text));
  if (found === undefined) throw new Error(`no item ${text}`);
  return found;
}

describe('PersonAskPanel', () => {
  it('shows the question with its recommendation, the task with its steps, and the marks', () => {
    setup();
    const question = item('Which retry policy');
    expect(within(question).getByText('Recommended')).toBeTruthy();
    expect(within(question).getByText('Safer')).toBeTruthy();
    const task = item('Rotate the staging key');
    expect(within(task).getByText('The integration test needs a live key.')).toBeTruthy();
    expect(within(task).getByTestId('question-set-steps').textContent).toContain(
      'op item get staging-key',
    );
    expect(within(task).getByText('Not checked by the judge')).toBeTruthy();
    expect(within(task).getByText(/Tell back: Say done/)).toBeTruthy();
  });

  it('an item asked over the judge shows the judge’s reason and the run’s reply', () => {
    const view = ask();
    const [first, second] = view.items;
    if (first === undefined || second === undefined) throw new Error('fixture');
    setup({
      ...view,
      items: [
        { ...first, mark: 'overruled', judgeReason: 'Yours to decide.', reply: 'Shared table.' },
        second,
      ],
    });
    const question = item('Which retry policy');
    expect(within(question).getByText('Asked over the judge')).toBeTruthy();
    expect(within(question).getByText('Judge: Yours to decide.')).toBeTruthy();
    expect(within(question).getByText('Agent: Shared table.')).toBeTruthy();
  });

  it('sends the recommendation and a task done, as the api takes them', async () => {
    const user = userEvent.setup();
    const { sent } = setup();
    await user.click(screen.getByRole('button', { name: 'Use the recommendations' }));
    await user.click(within(item('Rotate the staging key')).getByText('Done'));
    await user.click(screen.getByTestId('question-set-send'));
    expect(sent).toEqual([
      [
        { itemId: 'q1', answer: { useRecommendation: true } },
        { itemId: 't1', answer: { done: true } },
      ],
    ]);
  });

  it('a task not done needs its note; with one it goes out', async () => {
    const user = userEvent.setup();
    const { sent } = setup();
    await user.click(within(item('Which retry policy')).getByText('Fixed'));
    const task = item('Rotate the staging key');
    await user.click(within(task).getByText('Couldn’t do it'));
    await user.click(screen.getByTestId('question-set-send'));
    expect(sent).toEqual([]);
    expect(screen.getByRole('alert').textContent).toContain('Say why you couldn’t do');

    // The note rides on the option picked.
    await user.type(within(task).getByTestId('question-set-own'), 'No vault access.');
    await user.click(screen.getByTestId('question-set-send'));
    expect(sent).toEqual([
      [
        { itemId: 'q1', answer: { optionId: 'b' } },
        { itemId: 't1', answer: { done: false, note: 'No vault access.' } },
      ],
    ]);
  });

  it('“Talk about it” only where the session can be talked to; otherwise it says why', async () => {
    const user = userEvent.setup();
    const { onTalk } = setup();
    await user.click(screen.getByTestId('person-ask-talk-button'));
    // It opens the step's chat on the asking session's conversation.
    expect(onTalk).toHaveBeenCalledWith('conv-1');
    cleanup();
    // Inside the chat itself (no `onTalk`) there is nothing to open.
    setup(ask(), false);
    expect(screen.queryByTestId('person-ask-talk')).toBeNull();
    cleanup();
    setup(ask({ chat: { available: false, reason: 'look_only' } }));
    expect(screen.queryByTestId('person-ask-talk-button')).toBeNull();
    expect(screen.getByTestId('person-ask-no-chat').textContent).toContain('copy of the worktree');
  });

  it('once answered it folds to the answers, with no Talk about it', () => {
    setup(
      ask({
        ticketStatus: 'resolved',
        answers: [
          { itemId: 'q1', answer: { optionId: 'b' } },
          { itemId: 't1', answer: { done: false, note: 'No vault access.' } },
        ],
      }),
    );
    expect(screen.getByTestId('question-set').dataset['state']).toBe('sent');
    expect(screen.getByText('Fixed')).toBeTruthy();
    expect(screen.getByText('Couldn’t do it: No vault access.')).toBeTruthy();
    expect(screen.queryByTestId('person-ask-talk')).toBeNull();
  });
});
