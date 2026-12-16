// @vitest-environment jsdom

// The frame of every model aid: nothing when there is nothing to say, a quiet
// pulse that takes no room while it thinks, the suggestions with a dismiss
// when it has an answer — and SimilarWork, the first aid, inside it.

import type { SimilarWorkSuggestion } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ModelAid } from './ModelAid';
import { SimilarWork } from './SimilarWork';

afterEach(cleanup);

describe('ModelAid', () => {
  it('renders nothing at all when idle', () => {
    const { container } = render(
      <ModelAid state="idle" title="Already in the list?" onDismiss={vi.fn()}>
        <p>a suggestion</p>
      </ModelAid>,
    );
    expect(container.firstChild).toBeNull();
  });

  it('while thinking shows a pulse that takes no height and holds still for reduced motion', () => {
    const { container } = render(
      <ModelAid
        state="thinking"
        title="Already in the list?"
        thinkingLabel="Looking for similar work"
        onDismiss={vi.fn()}
      >
        <p>a suggestion</p>
      </ModelAid>,
    );
    const frame = container.querySelector<HTMLElement>('[data-slot="model-aid"]');
    expect(frame?.className).toContain('h-0');
    const pulse = container.querySelector<HTMLElement>('[data-slot="model-aid-pulse"]');
    expect(pulse?.className).toContain('animate-pulse');
    expect(pulse?.className).toContain('motion-reduce:animate-none');
    expect(screen.getByRole('status').textContent).toBe('Looking for similar work');
    // No suggestions and no dismiss yet.
    expect(screen.queryByText('a suggestion')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('when ready shows the title, the suggestions and a dismiss', async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    render(
      <ModelAid state="ready" title="Already in the list?" onDismiss={onDismiss}>
        <p>a suggestion</p>
      </ModelAid>,
    );
    const frame = screen.getByRole('status');
    expect(within(frame).getByText('Already in the list?')).toBeTruthy();
    expect(within(frame).getByText('a suggestion')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Dismiss the suggestions' }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it('dismisses from the keyboard, under the name it is given', async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    render(
      <ModelAid
        state="ready"
        layout="inline"
        title="Suggested"
        dismissLabel="Dismiss the suggested functional areas"
        onDismiss={onDismiss}
      >
        <span>a chip</span>
      </ModelAid>,
    );
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Dismiss the suggested functional areas' }),
    );
    await user.keyboard('{Enter}');
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});

const SUGGESTIONS: SimilarWorkSuggestion[] = [
  {
    workItem: {
      id: '17000000-0000-4000-8000-000000000017',
      kind: 'bug',
      displayNumber: 'B-17',
      title: 'Facts are lost when the worker restarts',
      status: 'in_progress',
    },
    reason: 'Same symptom on a worker restart; B-25 was already closed as its duplicate.',
  },
  {
    workItem: {
      id: '22000000-0000-4000-8000-000000000022',
      kind: 'request',
      displayNumber: 'RQ-22',
      title: 'Let an operator reopen a closed change request',
      status: 'todo',
    },
    reason: 'Asks for the same thing.',
  },
];

describe('SimilarWork', () => {
  it('lists each suggestion as a reference with its status and its reason', () => {
    render(<SimilarWork state="ready" suggestions={SUGGESTIONS} onDismiss={vi.fn()} />);
    expect(screen.getByText('Already in the list?')).toBeTruthy();
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    const first = rows[0];
    if (first === undefined) throw new Error('no first row');
    expect(within(first).getByRole('link', { name: /B-17/ }).getAttribute('href')).toBe(
      '/work-items?item=B-17',
    );
    expect(first.textContent).toContain('In Progress');
    expect(first.textContent).toContain('Same symptom on a worker restart');
  });

  it('opens a suggestion in place when clicked', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(
      <SimilarWork state="ready" suggestions={SUGGESTIONS} onDismiss={vi.fn()} onOpen={onOpen} />,
    );
    await user.click(screen.getByRole('link', { name: /RQ-22/ }));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('22000000-0000-4000-8000-000000000022');
  });

  it('renders nothing for an empty answer', () => {
    const { container } = render(
      <SimilarWork state="ready" suggestions={[]} onDismiss={vi.fn()} />,
    );
    expect(container.firstChild).toBeNull();
  });
});
