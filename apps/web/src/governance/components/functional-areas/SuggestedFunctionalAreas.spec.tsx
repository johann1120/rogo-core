// @vitest-environment jsdom

// "Suggested" under the functional area picker: each suggestion a chip with
// its reason on hover; a click takes one, "Take all" takes every one shown;
// what the draft already has is not shown; nothing at all when none is left.

import type { SuggestedFunctionalArea, WorkItemFunctionalArea } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SuggestedFunctionalAreas } from './SuggestedFunctionalAreas';

afterEach(cleanup);

const REPO = '0a000000-0000-4000-8000-00000000000a';

const SUGGESTIONS: SuggestedFunctionalArea[] = [
  {
    repositoryId: REPO,
    functionalAreaId: 'change-requests',
    reason: 'The request is about the change request record and its page.',
  },
  { repositoryId: REPO, functionalAreaId: 'intake', reason: 'Reopening means re-entering intake.' },
];

const NAMES = new Map([
  ['change-requests', 'Change requests'],
  ['intake', 'Intake'],
]);

function names(_repositoryId: string, functionalAreaId: string): string {
  return NAMES.get(functionalAreaId) ?? functionalAreaId;
}

function renderAid({
  suggestions = SUGGESTIONS,
  taken,
  onTake = vi.fn(),
  onDismiss = vi.fn(),
}: {
  readonly suggestions?: SuggestedFunctionalArea[];
  readonly taken?: WorkItemFunctionalArea[];
  readonly onTake?: (areas: WorkItemFunctionalArea[]) => void;
  readonly onDismiss?: () => void;
} = {}) {
  return render(
    <SuggestedFunctionalAreas
      state="ready"
      suggestions={suggestions}
      taken={taken}
      names={names}
      onTake={onTake}
      onDismiss={onDismiss}
    />,
  );
}

describe('SuggestedFunctionalAreas', () => {
  it('shows each suggestion by name, with its reason on hover', () => {
    renderAid();
    expect(screen.getByText('Suggested')).toBeTruthy();
    const chip = screen.getByRole('button', { name: 'Add Change requests' });
    expect(chip.textContent).toBe('Change requests');
    expect(chip.getAttribute('title')).toBe(
      'The request is about the change request record and its page.',
    );
  });

  it('takes one on a click, without its reason', async () => {
    const user = userEvent.setup();
    const onTake = vi.fn();
    renderAid({ onTake });
    await user.click(screen.getByRole('button', { name: 'Add Intake' }));
    expect(onTake).toHaveBeenCalledExactlyOnceWith([
      { repositoryId: REPO, functionalAreaId: 'intake' },
    ]);
  });

  it('takes one from the keyboard', async () => {
    const user = userEvent.setup();
    const onTake = vi.fn();
    renderAid({ onTake });
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Add Change requests' }),
    );
    await user.keyboard('{Enter}');
    expect(onTake).toHaveBeenCalledExactlyOnceWith([
      { repositoryId: REPO, functionalAreaId: 'change-requests' },
    ]);
  });

  it('takes all of them in one go, the primary first', async () => {
    const user = userEvent.setup();
    const onTake = vi.fn();
    renderAid({ onTake });
    await user.click(screen.getByRole('button', { name: 'Take all' }));
    expect(onTake).toHaveBeenCalledExactlyOnceWith([
      { repositoryId: REPO, functionalAreaId: 'change-requests' },
      { repositoryId: REPO, functionalAreaId: 'intake' },
    ]);
  });

  it('leaves out what the draft already has, and offers Take all only for several', () => {
    renderAid({ taken: [{ repositoryId: REPO, functionalAreaId: 'change-requests' }] });
    expect(screen.queryByRole('button', { name: 'Add Change requests' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add Intake' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Take all' })).toBeNull();
  });

  it('shows nothing when every suggestion is taken, or there are none', () => {
    const { container, unmount } = renderAid({
      taken: SUGGESTIONS.map(({ repositoryId, functionalAreaId }) => ({
        repositoryId,
        functionalAreaId,
      })),
    });
    expect(container.firstChild).toBeNull();
    unmount();

    const empty = renderAid({ suggestions: [] });
    expect(empty.container.firstChild).toBeNull();
  });

  it('dismisses', async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    renderAid({ onDismiss });
    await user.click(
      screen.getByRole('button', { name: 'Dismiss the suggested functional areas' }),
    );
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});
